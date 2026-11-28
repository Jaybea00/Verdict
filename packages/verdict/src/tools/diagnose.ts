// diagnose_experiment: the experiment doctor. Read-only checks for the ways A/B tests fail silently,
// each with pass / warn / fail and a one-line fix.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isCloud } from "../config.js";
import { featureIdOf, mvValue, warehouseHealth, type ExperimentMetricLink } from "../flagsmith.js";
import { matchEvent, srmPValue } from "../doctor.js";
import { MIN_IDENTITIES, SRM_ALPHA, type ResultsEnvelope } from "../verdict.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

type Level = "pass" | "warn" | "fail";
interface Check {
  name: string;
  level: Level;
  detail: string;
  fix?: string;
}

const icon = { pass: "✅", warn: "⚠️", fail: "❌" } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function registerDiagnose(server: McpServer) {
  server.registerTool(
    "diagnose_experiment",
    {
      title: "Diagnose an experiment (the experiment doctor)",
      description:
        "Read-only health check for an experiment: warehouse receiving events, experiment status, every variation keyed, no competing " +
        "experiment on the flag, metric event names matching what the app actually sends (case-sensitive), exposures arriving in every arm, " +
        "sample ratio mismatch, excluded identities and results errors. Each check is pass / warn / fail with a one-line fix.",
      inputSchema: {
        experiment_id: z.number().int().positive(),
        environment_key: environmentKeyArg,
      },
    },
    async ({ experiment_id, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const { client, config } = c;
      const checks: Check[] = [];
      const add = (name: string, level: Level, detail: string, fix?: string) => checks.push({ name, level, detail, fix });

      let env, exp, metrics, all, warehouses, res;
      try {
        [env, exp, metrics, all, warehouses, res] = await Promise.all([
          client.getEnvironment(),
          client.getExperiment(experiment_id),
          client.listMetrics(),
          client.listExperiments(),
          client.listWarehouseConnections(),
          client.getResults<ResultsEnvelope>(experiment_id).catch(() => ({ results: null })),
        ]);
      } catch (e) {
        return text(`Couldn't read experiment ${experiment_id}: ${explain(e)}`, true);
      }

      const feature = typeof exp.feature === "object" ? exp.feature : undefined;
      const flag = feature?.name ?? `feature ${exp.feature}`;
      const rollout = exp.experiment_rollout;
      const options = feature?.multivariate_options ?? [];

      // 1. Warehouse
      if (!warehouses.length) add("Warehouse", "fail", "No warehouse connection in this environment.", "Enable one in Environment Settings > Warehouse.");
      for (const w of warehouses) {
        const h = warehouseHealth(w);
        add("Warehouse", h.ok ? "pass" : "warn", h.detail, h.ok ? undefined : "Send one event (open the app, or simulate_traffic outside production) and check again.");
      }

      // 2. Status
      if (exp.status === "running") add("Status", "pass", `Running since ${exp.started_at}.`);
      else if (exp.status === "created") add("Status", "fail", "Created but never started: nobody is enrolled, so no exposures are recorded.", "Run start_experiment.");
      else if (exp.status === "paused") add("Status", "warn", "Paused: no new identities are being enrolled.", "Resume it in Flagsmith when ready.");
      else add("Status", "pass", `Completed at ${exp.ended_at} (decision: ${exp.rollout_decision}). Results are final.`);

      // 3. Variation keys
      const inRollout = new Set((rollout?.multivariate_feature_state_values ?? []).map((v) => v.multivariate_feature_option));
      const used = rollout ? options.filter((o) => inRollout.has(o.id)) : options;
      const unkeyed = used.filter((o) => !o.key);
      if (unkeyed.length)
        add("Variation keys", "fail", `${unkeyed.map((o) => `"${mvValue(o)}"`).join(", ")} has no key: its exposures are not counted.`, "Add a key to that variation in Flagsmith (Verdict's plan_experiment always sets one).");
      else add("Variation keys", "pass", `Every variation in the experiment has a key (${used.map((o) => `\`${o.key}\``).join(", ") || "none"}).`);

      // 4. Competing experiment
      const other = all.find((e) => e.id !== exp.id && featureIdOf(e) === featureIdOf(exp) && (e.status === "running" || e.status === "paused"));
      if (other) add("Flag conflicts", "fail", `Experiment "${other.name}" (id ${other.id}) is also ${other.status} on \`${flag}\`.`, "End one of them; a flag can only be in one active experiment.");
      else add("Flag conflicts", "pass", `No other active experiment on \`${flag}\`.`);

      // 5. Metric events vs what the warehouse actually received
      let received: string[] = [];
      let truncated = false;
      if (warehouses.length) {
        try {
          const ev = await client.listWarehouseEvents(warehouses[0].id);
          received = ev.events;
          truncated = ev.is_truncated;
        } catch (e) {
          add("Event names", "warn", `Couldn't list received event names: ${explain(e)}`);
        }
      }
      const links = (exp.metrics ?? []) as ExperimentMetricLink[];
      if (!links.length) add("Metrics", "fail", "No metrics attached: nothing is measured.", "Attach a metric (plan a new experiment with plan_experiment).");
      for (const l of links) {
        const event = metrics.find((m) => m.id === l.metric)?.definition?.event;
        if (!event) {
          add(`Metric "${l.metric_name}"`, "warn", "Couldn't find its event definition.");
          continue;
        }
        const m = matchEvent(event, received);
        if (m.kind === "exact")
          add(
            `Event \`${event}\``,
            m.nearMisses.length ? "warn" : "pass",
            m.nearMisses.length
              ? `Received, but similar names also arrive: ${m.nearMisses.map((n) => `\`${n}\``).join(", ")}. Those don't count.`
              : "The app sends exactly this name.",
            m.nearMisses.length ? `Find the code sending ${m.nearMisses.map((n) => `"${n}"`).join(", ")} and change it to "${event}".` : undefined,
          );
        else if (m.kind === "near-miss")
          add(
            `Event \`${event}\``,
            "fail",
            `Never received under this exact name, but ${m.candidates.map((n) => `\`${n}\``).join(", ")} arrives. Names are case-sensitive, so none of it counts.`,
            `Change the app to send "${event}" exactly (e.g. trackEvent("${event}")), or recreate the metric with the name the app sends.`,
          );
        else
          add(
            `Event \`${event}\``,
            exp.status === "running" ? "warn" : "pass",
            `Not received in this environment yet${truncated ? " (event list truncated)" : ""}.`,
            `Check the app calls trackEvent("${event}") with enableEvents: true, and flushes before the page closes.`,
          );
      }

      // 6. Exposures per arm
      let perArm: Record<string, number> = {};
      let excluded: number | null = null;
      try {
        let x = (await client.getExposures(experiment_id)).exposures;
        if (exp.status === "running" && (!x || Date.now() - Date.parse(x.as_of) > 5 * 60 * 1000)) {
          await client.refreshExposures(experiment_id).catch(() => undefined);
          for (let i = 0; i < 6; i++) {
            await sleep(2000);
            const y = (await client.getExposures(experiment_id)).exposures;
            if (y && (!x || y.as_of !== x.as_of)) {
              x = y;
              break;
            }
          }
        }
        for (const p of x?.payload?.timeseries?.points ?? []) for (const [arm, n] of Object.entries(p.new_identities)) perArm[arm] = (perArm[arm] ?? 0) + n;
        excluded = x?.payload?.excluded_identities ?? null;
      } catch (e) {
        add("Exposures", "warn", `Couldn't read exposures: ${explain(e)}`);
      }
      const arms = [...new Set(["control", ...used.map((o) => o.key ?? ""), ...Object.keys(perArm)])].filter(Boolean);
      const total = Object.values(perArm).reduce((a, b) => a + b, 0);
      const sinceStart = exp.started_at ? Date.now() - Date.parse(exp.started_at) : Infinity;
      const justStarted = sinceStart < 60 * 60 * 1000;
      if (exp.status !== "created") {
        if (total === 0)
          add(
            "Exposures",
            exp.status === "running" && justStarted === false ? "fail" : "warn",
            justStarted ? `No exposures yet, but it only started ${Math.round(sinceStart / 60000)} minutes ago. Visit the app once to confirm one arrives.` : "No exposures recorded for any arm.",
            `Identify each visitor before reading the flag, read \`${flag}\` with getExperimentFlag / useExperiment where the variant is shown, and set enableEvents: true.`,
          );
        else {
          const zero = arms.filter((a) => !perArm[a]);
          if (zero.length)
            add("Exposures", "fail", `Arm(s) ${zero.map((a) => `\`${a}\``).join(", ")} got no exposures while others did (${arms.map((a) => `${a} ${perArm[a] ?? 0}`).join(", ")}).`, "Check that arm's variation has a key and that the app actually renders it.");
          else {
            const low = arms.filter((a) => perArm[a] < MIN_IDENTITIES);
            add(
              "Exposures",
              low.length ? "warn" : "pass",
              `${arms.map((a) => `${a} ${perArm[a]}`).join(" · ")}${low.length ? ` — below ${MIN_IDENTITIES} per arm, so results stay "collecting data"` : ""}.`,
              low.length ? "Keep it running and send more traffic." : undefined,
            );
          }
        }
      }

      // 7. Sample ratio mismatch
      const srmFlagsmith = res.results?.payload?.srm_p_value ?? null;
      const intended: Record<string, number> = {};
      if (rollout) {
        for (const v of rollout.multivariate_feature_state_values) {
          const k = options.find((o) => o.id === v.multivariate_feature_option)?.key;
          if (k) intended[k] = v.percentage_allocation;
        }
        intended.control = 100 - Object.values(intended).reduce((a, b) => a + b, 0);
      }
      const srmOurs = srmPValue(perArm, intended);
      const srm = srmFlagsmith ?? srmOurs;
      if (srm == null) add("Sample ratio", "pass", total < 100 ? "Not checked yet: needs 100+ exposed identities." : "Not computed.");
      else if (srm < SRM_ALPHA)
        add(
          "Sample ratio",
          "fail",
          `Arms aren't getting the split you set (p = ${srm.toPrecision(2)}${srmFlagsmith == null ? ", Verdict's chi-square" : ", Flagsmith"}): ${arms.map((a) => `${a} ${perArm[a] ?? 0} (target ${intended[a] ?? "?"}%)`).join(", ")}.`,
          "Usually one version is exposed differently (e.g. the flag is read on one path only). Don't trust results until fixed.",
        );
      else add("Sample ratio", "pass", `Split looks as intended (p = ${srm.toPrecision(2)}).`);

      // 8. Excluded identities, results errors
      if (excluded) add("Excluded identities", "warn", `${excluded} identities were excluded (e.g. saw more than one arm).`, "Make sure a visitor keeps the same identifier across visits.");
      if (res.results?.last_error_at) add("Results", "warn", `Flagsmith reported a results error at ${res.results.last_error_at}.`, "Refresh results again later; if it persists, check the dashboard.");

      // 9. Self-hosted events URL
      if (!isCloud(config)) add("Events URL", "pass", `Self-hosted: SDKs must send events to ${config.eventsUrl}v1/events (eventsApiUrl = "${config.eventsUrl}").`);

      const fails = checks.filter((x) => x.level === "fail").length;
      const warns = checks.filter((x) => x.level === "warn").length;
      const lines = [
        `## 🩺 Diagnosis: "${exp.name}" (id ${exp.id}) — ${env.name}`,
        "",
        fails ? `**${fails} problem(s)** that stop results from counting${warns ? `, ${warns} warning(s)` : ""}.` : warns ? `**No blocking problems**, ${warns} warning(s).` : "**Healthy.** Nothing found.",
        "",
        ...checks.flatMap((x) => [`${icon[x.level]} **${x.name}:** ${x.detail}`, ...(x.fix && x.level !== "pass" ? [`   ↳ Fix: ${x.fix}`] : [])]),
      ];
      return text(lines.join("\n"), fails > 0);
    },
  );
}
