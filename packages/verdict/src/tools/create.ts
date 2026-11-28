// create_experiment: applies an approved plan. Requires the approval token from plan_experiment.
// Creates flag, variations (always with keys), metrics and the experiment. Does NOT start it.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { consumeApproval } from "../approval.js";
import { resolvePlan, approvalPayload, describeAction, type Plan } from "../plan.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

const planSchema = z.object({
  question: z.string(),
  hypothesis: z.string(),
  experiment_name: z.string(),
  flag: z.object({ name: z.string(), description: z.string().optional(), control_value: z.string() }),
  variants: z.array(z.object({ key: z.string(), value: z.string() })).min(1),
  metrics: z
    .array(
      z.object({
        event: z.string(),
        name: z.string(),
        aggregation: z.enum(["occurrence", "count", "sum", "mean"]),
        direction: z.enum(["up", "down"]),
        description: z.string().optional(),
      }),
    )
    .min(1),
  rollout_percentage: z.number(),
  split: z.record(z.string(), z.number()),
});

export function registerCreate(server: McpServer) {
  server.registerTool(
    "create_experiment",
    {
      title: "Create the approved experiment",
      description:
        "Step 2. Creates the flag, keyed variations, metrics and experiment from a plan the user approved. Requires the approval_token " +
        "from plan_experiment and the plan JSON exactly as returned. The server refuses missing, expired, reused or mismatched tokens. " +
        "Does not start the experiment.",
      inputSchema: {
        environment_key: environmentKeyArg,
        approval_token: z.string().describe("Token returned by plan_experiment, after the user approved"),
        plan: planSchema.describe("The plan JSON returned by plan_experiment, unchanged"),
      },
    },
    async ({ approval_token, plan, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const client = c.client;
      const p = plan as Plan;

      // Recompute exactly what would happen now, and check it is what the human approved.
      let r;
      try {
        r = await resolvePlan(client, p);
      } catch (e) {
        return text(`Couldn't check Flagsmith before applying: ${explain(e)}. Nothing was changed.`, true);
      }
      const gate = consumeApproval("create", approval_token, approvalPayload(p, r));
      if (!gate.ok) return text(`🛑 Refused: ${gate.reason}\nNothing was changed.`, true);
      if (r.blockers.length) return text(`🛑 Refused: ${r.blockers.join(" ")}\nNothing was changed.`, true);

      const done: string[] = [];
      let featureId: number | undefined;
      const variationIds = new Map<string, number>();
      const metricIds: number[] = [];

      try {
        for (const a of r.actions) {
          switch (a.op) {
            case "create_flag": {
              const f = await client.createFeature({
                name: a.name,
                type: "MULTIVARIATE",
                initial_value: a.control_value,
                default_enabled: true,
                description: p.flag.description,
              });
              featureId = f.id;
              done.push(`✅ Created flag \`${f.name}\` (id ${f.id})`);
              break;
            }
            case "reuse_flag":
              featureId = a.id;
              done.push(`✅ Using flag \`${a.name}\` (id ${a.id})`);
              break;
            case "create_variation": {
              const o = await client.createMvOption(featureId!, {
                type: "unicode",
                string_value: a.value,
                key: a.key,
                default_percentage_allocation: 0,
              });
              if (o.key !== a.key) throw new Error(`Variation was created but Flagsmith returned key ${JSON.stringify(o.key)} instead of "${a.key}".`);
              variationIds.set(a.key, o.id);
              done.push(`✅ Created variation \`${a.key}\` (id ${o.id})`);
              break;
            }
            case "reuse_variation":
              variationIds.set(a.key, a.id);
              done.push(`✅ Using variation \`${a.key}\` (id ${a.id})`);
              break;
            case "create_metric": {
              const src = p.metrics.find((m) => m.name === a.name)!;
              const m = await client.createMetric({
                name: a.name,
                description: src.description,
                aggregation: src.aggregation,
                direction: src.direction,
                definition: { version: 1, event: a.event },
              });
              metricIds.push(m.id);
              done.push(`✅ Created metric "${m.name}" for event \`${a.event}\` (id ${m.id})`);
              break;
            }
            case "reuse_metric":
              metricIds.push(a.id);
              done.push(`✅ Using metric "${a.name}" (id ${a.id})`);
              break;
            case "create_experiment": {
              const body = {
                feature: featureId,
                name: a.name,
                hypothesis: p.hypothesis,
                metrics: metricIds.map((id, i) => ({
                  metric: id,
                  expected_direction: p.metrics[i].direction === "up" ? "increase" : "decrease",
                })),
                experiment_rollout: {
                  enabled: true,
                  rollout_percentage: a.rollout_percentage,
                  feature_state_value: { type: "string", value: p.flag.control_value },
                  multivariate_feature_state_values: p.variants.map((v) => ({
                    multivariate_feature_option: variationIds.get(v.key),
                    percentage_allocation: a.split[v.key],
                  })),
                },
              };
              const e = await client.createExperiment(body);
              done.push(`✅ Created experiment "${e.name}" (id ${e.id}), status **${e.status}**`);
              done.push(
                "",
                `Dashboard: ${client.experimentUrl(e.id)}`,
                "",
                "### Next",
                `1. Instrument the app: identify every user, read \`${p.flag.name}\` where the variant is displayed (that records the exposure), ` +
                  `and send ${p.metrics.map((m) => `\`${m.event}\``).join(", ")} exactly as spelled.`,
                `2. start_experiment (needs its own approval). Starting locks the flag while it runs.`,
                "",
                `experiment_id: ${e.id}`,
              );
              break;
            }
          }
        }
      } catch (e) {
        const pending = r.actions.slice(done.length).map((a) => `- ${describeAction(a)}`);
        return text(
          [
            "❌ Stopped part-way. Flagsmith said:",
            explain(e),
            "",
            "Done before the error:",
            ...(done.length ? done : ["(nothing)"]),
            "",
            "Not done:",
            ...pending,
            "",
            "Run plan_experiment again: it will reuse what was already created.",
          ].join("\n"),
          true,
        );
      }

      return text([`## Experiment created in ${r.environment.name}`, "", ...done].join("\n"));
    },
  );
}
