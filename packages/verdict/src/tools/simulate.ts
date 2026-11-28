// simulate_traffic: sends simulated identities through a running experiment, exactly the way the
// Flagsmith JS SDK does: identify (remote evaluation) → $flag_exposure for enrolled identities →
// metric events at a chosen rate per arm. Everything is tagged as simulated. Refuses production
// environments unless explicitly allowed.
import { z } from "zod";
import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { featureIdOf, type ExperimentMetricLink } from "../flagsmith.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

const SIM_VERSION = "verdict-sim/0.1.0";
const FLAG_EXPOSURE_EVENT = "$flag_exposure";
const BATCH = 250;
const CONCURRENCY = 8;

interface SdkFlag {
  enabled: boolean;
  feature_state_value: unknown;
  variant?: string;
  feature: { id: number; name: string };
  metadata?: { experiment?: { id: number; name: string; in_experiment: boolean } };
}

interface SdkEvent {
  event: string;
  feature_name: string | null;
  identifier: string;
  value: string | null;
  traits: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  timestamp: number;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

export function registerSimulate(server: McpServer) {
  server.registerTool(
    "simulate_traffic",
    {
      title: "Simulate users through a running experiment",
      description:
        "Smoke-tests a RUNNING experiment with simulated users, sent the same way the Flagsmith JS SDK would: each simulated identity is " +
        "evaluated remotely, gets a $flag_exposure event if enrolled, and converts on the experiment's metric events at the rate you set per arm. " +
        "All events are tagged simulated (trait verdict_simulated, metadata simulated:true). Refuses production-looking environments unless " +
        "allow_production is true. Results must always be reported as SIMULATED.",
      inputSchema: {
        environment_key: environmentKeyArg,
        experiment_id: z.number().int().positive(),
        users: z.number().int().min(1).max(2000).default(300).describe("Simulated identities to send (results need 50+ per arm)"),
        conversion_rates: z
          .record(z.string(), z.number().min(0).max(1))
          .optional()
          .describe('Primary-metric conversion rate per arm, keyed "control" and variant keys, e.g. {"control":0.2,"guided":0.3}. Default 0.2 for every arm.'),
        event_rates: z
          .record(z.string(), z.record(z.string(), z.number().min(0).max(1)))
          .optional()
          .describe("Per-event, per-arm rates for other metric events, e.g. {\"generate_clicked\":{\"control\":0.6,\"guided\":0.6}}. Default: same as primary."),
        allow_production: z.boolean().default(false).describe("Only true if the user explicitly asked to send simulated users to production"),
      },
    },
    async ({ experiment_id, users, conversion_rates, event_rates, allow_production, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const client = c.client;
      const config = c.config;

      let env, exp, metrics;
      try {
        [env, exp, metrics] = await Promise.all([client.getEnvironment(), client.getExperiment(experiment_id), client.listMetrics()]);
      } catch (e) {
        return text(`Couldn't read the experiment: ${explain(e)}`, true);
      }
      if (/prod/i.test(env.name) && !allow_production)
        return text(
          `🛑 Refused: environment "${env.name}" looks like production. Simulated users would mix with real ones. ` +
            "Point Verdict at a development environment, or pass allow_production: true only if the user explicitly asked.",
          true,
        );
      if (exp.status !== "running")
        return text(`🛑 Experiment "${exp.name}" is ${exp.status}, not running. Nobody is enrolled until it starts (start_experiment).`, true);

      const flagName = typeof exp.feature === "object" ? exp.feature.name : undefined;
      if (!flagName) return text(`Couldn't find the flag name for experiment ${exp.id} (feature ${featureIdOf(exp)}).`, true);

      const links = (exp.metrics ?? []) as ExperimentMetricLink[];
      const events = links
        .map((l) => metrics.find((m) => m.id === l.metric)?.definition?.event)
        .filter((e): e is string => typeof e === "string");
      if (!events.length) return text("The experiment's metrics have no event names; nothing to convert on.", true);
      const primary = events[0];

      const rateFor = (event: string, arm: string) =>
        (event === primary ? conversion_rates?.[arm] : event_rates?.[event]?.[arm] ?? conversion_rates?.[arm]) ?? 0.2;

      const run = randomBytes(3).toString("hex");
      const ids = Array.from({ length: users }, (_, i) => `sim-${run}-${String(i + 1).padStart(4, "0")}`);
      const traits = { verdict_simulated: true, verdict_sim_run: run };

      type Outcome = { arm: string | null; conversions: string[]; error?: string };
      const evs: SdkEvent[] = [];

      const outcomes = await pool(ids, CONCURRENCY, async (identifier): Promise<Outcome> => {
        try {
          const res = await fetch(`${config.sdkUrl}identities/?identifier=${encodeURIComponent(identifier)}&transient=true`, {
            headers: { "X-Environment-Key": config.environmentKey, Accept: "application/json" },
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) return { arm: null, conversions: [], error: `identify ${res.status}: ${(await res.text()).slice(0, 200)}` };
          const body = (await res.json()) as { flags?: SdkFlag[] };
          const flag = body.flags?.find((f) => f.feature.name === flagName);
          if (!flag || !flag.enabled || !flag.metadata?.experiment?.in_experiment) return { arm: null, conversions: [] };

          const arm = flag.variant ?? "control";
          const t = Date.now();
          evs.push({
            event: FLAG_EXPOSURE_EVENT,
            feature_name: flagName,
            identifier,
            value: flag.variant != null ? String(flag.variant) : null,
            traits,
            metadata: { experiment_id: flag.metadata.experiment.id, simulated: true, sdk_version: SIM_VERSION },
            timestamp: t,
          });
          const conversions: string[] = [];
          for (const ev of events) {
            if (Math.random() < rateFor(ev, arm)) {
              conversions.push(ev);
              evs.push({
                event: ev,
                feature_name: null,
                identifier,
                value: null,
                traits,
                metadata: { simulated: true, sdk_version: SIM_VERSION },
                timestamp: t + 1000 + Math.floor(Math.random() * 4000),
              });
            }
          }
          return { arm, conversions };
        } catch (e) {
          return { arm: null, conversions: [], error: String(e) };
        }
      });

      // Send in small batches, like the SDK does.
      const batchResults: string[] = [];
      let accepted = 0;
      for (let i = 0; i < evs.length; i += BATCH) {
        const batch = evs.slice(i, i + BATCH);
        try {
          const res = await fetch(`${config.eventsUrl}v1/events`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "X-Environment-Key": config.environmentKey,
              "Flagsmith-SDK-User-Agent": SIM_VERSION,
            },
            body: JSON.stringify({ events: batch }),
            signal: AbortSignal.timeout(20_000),
          });
          const body = await res.text();
          if (res.ok) accepted += batch.length;
          else batchResults.push(`batch ${i / BATCH + 1}: HTTP ${res.status} ${body.slice(0, 300)}`);
          if (i === 0) batchResults.unshift(`first batch response: HTTP ${res.status} ${body.slice(0, 300)}`);
        } catch (e) {
          batchResults.push(`batch ${i / BATCH + 1}: ${String(e)}`);
        }
      }

      // Summarise per arm.
      const arms = new Map<string, { n: number; conv: Record<string, number> }>();
      let notEnrolled = 0;
      const errors = outcomes.filter((o) => o.error).map((o) => o.error!);
      for (const o of outcomes) {
        if (o.error) continue;
        if (!o.arm) {
          notEnrolled++;
          continue;
        }
        const a = arms.get(o.arm) ?? { n: 0, conv: {} };
        a.n++;
        for (const ev of o.conversions) a.conv[ev] = (a.conv[ev] ?? 0) + 1;
        arms.set(o.arm, a);
      }

      const lines = [
        `## 🧪 SIMULATED traffic — run \`${run}\` — "${exp.name}" in ${env.name}`,
        "",
        `${users} simulated identities · ${users - notEnrolled - errors.length} enrolled · ${notEnrolled} not enrolled · ${errors.length} errors`,
        `${evs.length} events built · ${accepted} accepted by the events API (${config.eventsUrl}v1/events)`,
        "",
        `| Arm | Exposed | ${events.map((e) => `\`${e}\``).join(" | ")} |`,
        `| --- | --- | ${events.map(() => "---").join(" | ")} |`,
        ...[...arms.entries()].map(
          ([arm, a]) =>
            `| ${arm} | ${a.n} | ${events
              .map((e) => `${a.conv[e] ?? 0} (${a.n ? Math.round(((a.conv[e] ?? 0) / a.n) * 1000) / 10 : 0}%) · target ${Math.round(rateFor(e, arm) * 100)}%`)
              .join(" | ")} |`,
        ),
        "",
        ...batchResults.map((b) => `- ${b}`),
        ...(errors.length ? ["", "First errors:", ...errors.slice(0, 3).map((e) => `- ${e}`)] : []),
        "",
        "These users are SIMULATED (trait `verdict_simulated: true`). Label any results from them as simulated.",
        "Events go through the warehouse before results update; refresh with get_results in a few minutes.",
      ];
      const failed = accepted === 0 || errors.length === users;
      return text(lines.join("\n"), failed);
    },
  );
}
