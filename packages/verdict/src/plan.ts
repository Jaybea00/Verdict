// Experiment plans: input schema, normalisation, and resolution against live Flagsmith state.
//
// resolvePlan() is pure read: it looks at what already exists (flag, variations, metrics, active
// experiments) and returns the exact list of actions create_experiment would take. Both the preview
// and the apply step call it, and the approval token is bound to its output — so if Flagsmith
// changes between preview and apply, the token no longer matches and the apply is refused.
import { z } from "zod";
import { FlagsmithClient, featureIdOf, mvValue, warehouseHealth, type Feature, type Metric } from "./flagsmith.js";

const slug = /^[a-z0-9][a-z0-9_-]*$/;

export const metricInput = z.object({
  event: z
    .string()
    .min(1)
    .max(200)
    .describe("Exact event name the app will send. Case-sensitive: must match the SDK call character for character."),
  name: z.string().min(1).max(200).optional().describe("Metric display name. Defaults to the event name."),
  aggregation: z
    .enum(["occurrence", "count", "sum", "mean"])
    .default("occurrence")
    .describe("occurrence = share of users who sent the event at least once (conversion rate)"),
  direction: z.enum(["up", "down"]).default("up").describe("Is higher better (up) or lower better (down)?"),
  description: z.string().max(500).optional(),
});

export const planInputShape = {
  question: z.string().min(5).describe("The plain-English question this experiment answers"),
  hypothesis: z.string().min(5).describe("What you expect to happen and by how much, e.g. 'Guided flow increases output_used by ≥15%'"),
  experiment_name: z.string().min(1).max(200).describe("Human-readable experiment name"),
  flag_name: z
    .string()
    .regex(slug, "lower case letters, digits, _ or - only (this project only allows lower-case feature names)")
    .describe("Multivariate flag to experiment on. Created if it doesn't exist."),
  flag_description: z.string().max(500).optional(),
  control_value: z.string().min(1).default("control").describe("The flag's own value, served to the control arm"),
  variants: z
    .array(
      z.object({
        key: z.string().regex(slug, "lower case letters, digits, _ or - only").describe("Variation key. Required: exposures without a key are not counted."),
        value: z.string().min(1).optional().describe("Value served for this variant. Defaults to the key."),
      }),
    )
    .min(1)
    .max(5)
    .describe("Non-control variations"),
  metrics: z.array(metricInput).min(1).max(5).describe("First metric is primary"),
  rollout_percentage: z.number().min(1).max(100).default(100).describe("Share of identities enrolled in the experiment"),
  split: z
    .record(z.string(), z.number().min(0).max(100))
    .optional()
    .describe('Percent per arm, keyed by "control" and variant keys; must sum to 100. Default: even split.'),
};

export const planInput = z.object(planInputShape);
export type PlanInput = z.input<typeof planInput>;

export interface Plan {
  question: string;
  hypothesis: string;
  experiment_name: string;
  flag: { name: string; description?: string; control_value: string };
  variants: Array<{ key: string; value: string }>;
  metrics: Array<{ event: string; name: string; aggregation: Metric["aggregation"]; direction: "up" | "down"; description?: string }>;
  rollout_percentage: number;
  split: Record<string, number>;
}

export type Action =
  | { op: "create_flag"; name: string; control_value: string }
  | { op: "reuse_flag"; id: number; name: string }
  | { op: "create_variation"; key: string; value: string }
  | { op: "reuse_variation"; id: number; key: string; value: string }
  | { op: "create_metric"; event: string; name: string; aggregation: string; direction: string }
  | { op: "reuse_metric"; id: number; event: string; name: string }
  | { op: "create_experiment"; name: string; rollout_percentage: number; split: Record<string, number> };

export interface Resolution {
  environment: { key: string; name: string };
  actions: Action[];
  blockers: string[];
  warnings: string[];
}

/** Validates input and fills defaults. Throws a readable Error on problems the schema can't express. */
export function normalizePlan(raw: z.infer<typeof planInput>): Plan {
  const control = raw.control_value;
  const variants = raw.variants.map((v) => ({ key: v.key, value: v.value ?? v.key }));
  const errors: string[] = [];

  const keys = variants.map((v) => v.key);
  if (keys.includes("control")) errors.push('"control" is reserved for the flag\'s own value; give the variant another key.');
  if (new Set(keys).size !== keys.length) errors.push("Variant keys must be unique.");
  if (variants.some((v) => v.value === control)) errors.push(`A variant value equals the control value "${control}".`);
  if (new Set(variants.map((v) => v.value)).size !== variants.length) errors.push("Variant values must be unique.");

  const metrics = raw.metrics.map((m) => ({
    event: m.event,
    name: m.name ?? m.event,
    aggregation: m.aggregation,
    direction: m.direction,
    description: m.description,
  }));
  if (new Set(metrics.map((m) => m.name)).size !== metrics.length) errors.push("Metric names must be unique.");

  const arms = ["control", ...keys];
  let split: Record<string, number>;
  if (raw.split) {
    const given = Object.keys(raw.split).sort();
    if (given.join() !== [...arms].sort().join())
      errors.push(`split must have exactly these keys: ${arms.join(", ")} (got ${given.join(", ") || "none"}).`);
    const total = Object.values(raw.split).reduce((a, b) => a + b, 0);
    if (Math.abs(total - 100) > 0.001) errors.push(`split must sum to 100 (got ${total}).`);
    split = Object.fromEntries(arms.map((a) => [a, raw.split![a] ?? 0]));
  } else {
    const each = Math.floor((100 / arms.length) * 100) / 100;
    split = Object.fromEntries(keys.map((k) => [k, each]));
    split.control = Math.round((100 - each * keys.length) * 100) / 100;
  }

  if (errors.length) throw new Error(errors.join("\n"));

  return {
    question: raw.question,
    hypothesis: raw.hypothesis,
    experiment_name: raw.experiment_name,
    flag: { name: raw.flag_name, description: raw.flag_description, control_value: control },
    variants,
    metrics,
    rollout_percentage: raw.rollout_percentage,
    split,
  };
}

const ACTIVE = new Set(["created", "running", "paused"]);

export async function resolvePlan(client: FlagsmithClient, plan: Plan): Promise<Resolution> {
  const [env, features, metrics, experiments, warehouses] = await Promise.all([
    client.getEnvironment(),
    client.listFeatures(),
    client.listMetrics(),
    client.listExperiments(),
    client.listWarehouseConnections(),
  ]);

  const actions: Action[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];

  // Flag
  const existing: Feature | undefined = features.find((f) => f.name === plan.flag.name);
  if (!existing) {
    actions.push({ op: "create_flag", name: plan.flag.name, control_value: plan.flag.control_value });
    for (const v of plan.variants) actions.push({ op: "create_variation", key: v.key, value: v.value });
  } else {
    actions.push({ op: "reuse_flag", id: existing.id, name: existing.name });
    if (existing.type !== "MULTIVARIATE")
      blockers.push(`Flag "${existing.name}" exists but is ${existing.type}, not MULTIVARIATE. Pick a new flag name.`);
    if ((existing.initial_value ?? "") !== plan.flag.control_value)
      warnings.push(
        `Flag "${existing.name}" serves "${existing.initial_value}" by default, not "${plan.flag.control_value}". The control arm will get the flag's value.`,
      );

    const active = experiments.find((e) => featureIdOf(e) === existing.id && ACTIVE.has(e.status));
    if (active)
      blockers.push(`Flag "${existing.name}" already has an active experiment ("${active.name}", id ${active.id}, ${active.status}). Only one per flag.`);

    for (const v of plan.variants) {
      const byKey = existing.multivariate_options.find((o) => o.key === v.key);
      const byValue = existing.multivariate_options.find((o) => mvValue(o) === v.value);
      if (byKey) {
        if (mvValue(byKey) !== v.value)
          blockers.push(`Variation key "${v.key}" already exists with value "${mvValue(byKey)}", not "${v.value}".`);
        actions.push({ op: "reuse_variation", id: byKey.id, key: v.key, value: mvValue(byKey) });
      } else if (byValue) {
        blockers.push(
          `A variation with value "${v.value}" already exists ${byValue.key ? `under key "${byValue.key}"` : "WITHOUT a key (its exposures would not be counted)"}. Use that key, or add a key to it in Flagsmith first.`,
        );
      } else {
        actions.push({ op: "create_variation", key: v.key, value: v.value });
      }
    }
    const planned = new Set(plan.variants.map((v) => v.key));
    const others = existing.multivariate_options.filter((o) => !o.key || !planned.has(o.key));
    if (others.length)
      warnings.push(
        `Flag has ${others.length} other variation(s) not in this plan (${others.map((o) => o.key ?? `"${mvValue(o)}" (no key)`).join(", ")}); they get 0% in the experiment.`,
      );
  }

  // Metrics
  for (const m of plan.metrics) {
    const same = metrics.find(
      (x) => x.definition?.event === m.event && x.aggregation === m.aggregation && x.direction === m.direction,
    );
    if (same) {
      actions.push({ op: "reuse_metric", id: same.id, event: m.event, name: same.name });
      continue;
    }
    if (metrics.some((x) => x.name === m.name))
      blockers.push(`A metric named "${m.name}" already exists with a different definition. Give this metric another name.`);
    actions.push({ op: "create_metric", event: m.event, name: m.name, aggregation: m.aggregation, direction: m.direction });
    if (/[A-Z\s]/.test(m.event))
      warnings.push(`Event "${m.event}" has upper case or spaces. That's allowed, but the app must send exactly this string.`);
  }

  actions.push({ op: "create_experiment", name: plan.experiment_name, rollout_percentage: plan.rollout_percentage, split: plan.split });

  // Environment health (warnings only: these don't change what gets created)
  if (!warehouses.length) blockers.push("No warehouse connection in this environment. Enable one in Environment Settings > Warehouse first.");
  for (const w of warehouses)
    if (!warehouseHealth(w).ok) warnings.push(`Warehouse ${warehouseHealth(w).detail}`);

  return { environment: { key: env.api_key, name: env.name }, actions, blockers, warnings };
}

/** What the approval token is bound to: environment + plan + exact actions. */
export function approvalPayload(plan: Plan, r: Resolution) {
  return { environment: r.environment.key, plan, actions: r.actions };
}

export function describeAction(a: Action): string {
  switch (a.op) {
    case "create_flag":
      return `CREATE multivariate flag \`${a.name}\` (control value "${a.control_value}")`;
    case "reuse_flag":
      return `use existing flag \`${a.name}\` (id ${a.id})`;
    case "create_variation":
      return `CREATE variation key \`${a.key}\` → value "${a.value}"`;
    case "reuse_variation":
      return `use existing variation key \`${a.key}\` (id ${a.id})`;
    case "create_metric":
      return `CREATE metric "${a.name}": event \`${a.event}\`, ${a.aggregation}, higher is ${a.direction === "up" ? "better" : "worse"}`;
    case "reuse_metric":
      return `use existing metric "${a.name}" (id ${a.id}) for event \`${a.event}\``;
    case "create_experiment":
      return `CREATE experiment "${a.name}": ${a.rollout_percentage}% of identities, split ${Object.entries(a.split)
        .map(([k, v]) => `${k} ${v}%`)
        .join(" / ")}. NOT started.`;
  }
}
