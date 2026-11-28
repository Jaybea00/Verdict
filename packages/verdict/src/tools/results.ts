// get_results: refreshes (at most every 5 minutes), reads Flagsmith's results, gives a plain-language
// verdict, and writes a Markdown report. Read-only on Flagsmith (refresh only recomputes).
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mvValue, type ExperimentMetricLink } from "../flagsmith.js";
import { judgeMetric, renderReport, SRM_ALPHA, type MetricInfo, type ResultsEnvelope } from "../verdict.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

const REFRESH_EVERY_MS = 5 * 60 * 1000;
const WAIT_MS = 30_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "experiment";

export function registerResults(server: McpServer) {
  server.registerTool(
    "get_results",
    {
      title: "Get experiment results and verdict",
      description:
        "Refreshes the experiment's results (Flagsmith allows one refresh per 5 minutes; otherwise shows the latest), then returns enrolment " +
        "per arm, sample-ratio health, per-variant rate, lift, 95% interval and chance to win, and a one-sentence verdict (winning / losing / " +
        "inconclusive / collecting data) with the next step. Writes a Markdown report to experiments/<name>-<id>.md. Doesn't change flags.",
      inputSchema: {
        environment_key: environmentKeyArg,
        experiment_id: z.number().int().positive(),
        refresh: z.boolean().default(true).describe("Ask Flagsmith to recompute if the last refresh is older than 5 minutes"),
        traffic: z
          .enum(["simulated", "real", "mixed", "ai_agents"])
          .optional()
          .describe("How to label the users. Default: 'real' in production-named environments, otherwise 'simulated'."),
        write_report: z.boolean().default(true),
        report_dir: z.string().optional().describe("Directory for the report. Default: $VERDICT_REPORT_DIR or ./experiments"),
      },
    },
    async ({ experiment_id, refresh, traffic, write_report, report_dir, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const client = c.client;
      const notes: string[] = [];

      let env, exp, metrics, res;
      try {
        [env, exp, metrics, res] = await Promise.all([
          client.getEnvironment(),
          client.getExperiment(experiment_id),
          client.listMetrics(),
          client.getResults<ResultsEnvelope>(experiment_id),
        ]);
      } catch (e) {
        return text(`Couldn't read experiment ${experiment_id}: ${explain(e)}`, true);
      }

      let results = res.results;
      if (exp.status === "created")
        return text(`"${exp.name}" hasn't started yet, so there are no results. Start it with start_experiment.`, true);

      // Refresh, respecting Flagsmith's 5-minute limit.
      const last = results?.refresh_requested_at ? Date.parse(results.refresh_requested_at) : 0;
      const nextAllowed = last + REFRESH_EVERY_MS;
      if (refresh && exp.status !== "completed") {
        if (Date.now() < nextAllowed) {
          notes.push(
            `Last refresh was ${Math.round((Date.now() - last) / 1000)}s ago; Flagsmith allows one every 5 minutes. Showing the latest results; next refresh after ${new Date(nextAllowed).toISOString()}.`,
          );
        } else {
          try {
            const before = Date.now();
            await Promise.all([client.refreshResults(experiment_id), client.refreshExposures(experiment_id).catch(() => undefined)]);
            let fresh = false;
            while (Date.now() - before < WAIT_MS) {
              await sleep(2000);
              const r = (await client.getResults<ResultsEnvelope>(experiment_id)).results;
              if (r && r.refresh_requested_at && Date.parse(r.refresh_requested_at) > last && Date.parse(r.as_of) >= Date.parse(r.refresh_requested_at)) {
                results = r;
                fresh = true;
                break;
              }
            }
            notes.push(fresh ? "Refreshed just now." : `Refresh requested but not finished within ${WAIT_MS / 1000}s; showing the previous results. Try again shortly.`);
          } catch (e) {
            notes.push(`Refresh failed: ${explain(e)}. Showing the previous results.`);
          }
        }
      }

      if (!results)
        return text(
          [`No results computed yet for "${exp.name}".`, ...notes, "If users have arrived, try again in a minute. Otherwise send traffic first."].join("\n"),
          true,
        );

      let excluded: number | null = null;
      try {
        excluded = (await client.getExposures(experiment_id)).exposures?.payload?.excluded_identities ?? null;
      } catch {
        /* optional */
      }

      // Map metrics and variant values.
      const links = (exp.metrics ?? []) as ExperimentMetricLink[];
      const feature = typeof exp.feature === "object" ? exp.feature : undefined;
      const values: Record<string, string> = { control: exp.experiment_rollout?.feature_state_value?.value ?? "control" };
      for (const o of feature?.multivariate_options ?? []) if (o.key) values[o.key] = mvValue(o);

      const verdicts = links
        .map((l) => {
          const mr = results!.payload.metrics.find((m) => m.metric_id === l.metric);
          if (!mr) return undefined;
          const info: MetricInfo = {
            id: l.metric,
            name: l.metric_name,
            event: metrics.find((m) => m.id === l.metric)?.definition?.event,
            aggregation: l.aggregation,
            expected_direction: l.expected_direction,
          };
          return judgeMetric(mr, info, values);
        })
        .filter((v) => v !== undefined);

      const r = exp.experiment_rollout;
      const rollout = r
        ? `${r.rollout_percentage}% of identities · control ${100 - r.multivariate_feature_state_values.reduce((a, v) => a + v.percentage_allocation, 0)}% / ` +
          r.multivariate_feature_state_values
            .map((v) => `${feature?.multivariate_options?.find((o) => o.id === v.multivariate_feature_option)?.key ?? v.multivariate_feature_option} ${v.percentage_allocation}%`)
            .join(" / ")
        : undefined;

      const label = traffic ?? (/prod/i.test(env.name) ? "real" : "simulated");
      const report = renderReport({
        experiment: { id: exp.id, name: exp.name, hypothesis: exp.hypothesis, status: exp.status, started_at: exp.started_at, flag: feature?.name ?? String(exp.feature) },
        environment: env.name,
        traffic: label,
        rollout,
        results,
        verdicts,
        excludedIdentities: excluded,
        dashboardUrl: client.experimentUrl(exp.id),
        rolloutDecision:
          exp.status !== "completed" || !exp.rollout_decision
            ? undefined
            : exp.rollout_decision === "variant"
              ? `variant \`${feature?.multivariate_options?.find((o) => o.id === exp.rollout_variant)?.key ?? exp.rollout_variant}\` rolled out to everyone`
              : exp.rollout_decision === "control"
                ? "kept control for everyone"
                : "flag disabled",
      });

      let saved = "";
      if (write_report) {
        try {
          const dir = resolve(report_dir ?? process.env.VERDICT_REPORT_DIR ?? join(process.cwd(), "experiments"));
          await mkdir(dir, { recursive: true });
          const file = join(dir, `${slug(exp.name)}-${exp.id}.md`);
          await writeFile(file, report + "\n", "utf8");
          saved = `Report saved: ${file}`;
        } catch (e) {
          saved = `Couldn't write the report: ${e instanceof Error ? e.message : String(e)}`;
        }
      }

      const srm = results.payload.srm_p_value;
      return text(
        [
          report,
          "",
          ...notes.map((n) => `_${n}_`),
          saved ? `_${saved}_` : "",
          "",
          `Agent: present the verdict sentence first.${label !== "real" ? " Say clearly that these are " + (label === "ai_agents" ? "AI-AGENT" : label.toUpperCase()) + " users, not real humans." : ""}${srm != null && srm < SRM_ALPHA ? " Flag the sample ratio mismatch." : ""}`,
        ].join("\n"),
      );
    },
  );
}
