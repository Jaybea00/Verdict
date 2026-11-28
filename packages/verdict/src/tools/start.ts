// start_experiment: two-phase. Without a token → read-only preview + approval token.
// With the token → starts the experiment and verifies it is running.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { issueApproval, consumeApproval } from "../approval.js";
import { FlagsmithClient, featureIdOf, mvValue, warehouseHealth, type Experiment, type MvOption } from "../flagsmith.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

interface StartCheck {
  experiment: Experiment;
  envName: string;
  options: MvOption[];
  blockers: string[];
  warnings: string[];
  payload: unknown;
}

async function checkStart(client: FlagsmithClient, id: number): Promise<StartCheck> {
  const [experiment, env, all, warehouses] = await Promise.all([
    client.getExperiment(id),
    client.getEnvironment(),
    client.listExperiments(),
    client.listWarehouseConnections(),
  ]);
  const blockers: string[] = [];
  const warnings: string[] = [];
  const fid = featureIdOf(experiment);
  const feature = typeof experiment.feature === "object" ? experiment.feature : undefined;
  const options = feature?.multivariate_options ?? [];
  const rollout = experiment.experiment_rollout;

  if (experiment.status === "running") blockers.push("It is already running.");
  if (experiment.status === "completed") blockers.push("It is completed. Ended experiments can't be restarted; create a new one.");

  const other = all.find((e) => e.id !== id && featureIdOf(e) === fid && e.status === "running");
  if (other) blockers.push(`Experiment "${other.name}" (id ${other.id}) is already running on this flag.`);

  if (!experiment.metrics?.length) blockers.push("No metrics attached. Nothing would be measured.");

  if (!rollout) blockers.push("No rollout configured.");
  else {
    if (!rollout.enabled) warnings.push("Rollout is disabled: nobody will be enrolled until it is enabled.");
    for (const v of rollout.multivariate_feature_state_values) {
      const o = options.find((x) => x.id === v.multivariate_feature_option);
      if (o && !o.key)
        blockers.push(`Variation "${mvValue(o)}" (id ${o.id}) has no key. Its exposures would not be counted. Add a key first.`);
    }
  }

  if (!warehouses.length) blockers.push("No warehouse connection in this environment. Exposures and events would go nowhere.");
  for (const w of warehouses)
    if (!warehouseHealth(w).ok) warnings.push(`Warehouse ${warehouseHealth(w).detail}`);

  const payload = {
    environment: env.api_key,
    experiment_id: experiment.id,
    status: experiment.status,
    feature: fid,
    rollout,
    metrics: (experiment.metrics ?? []).map((m) => m.metric),
    options: options.map((o) => ({ id: o.id, key: o.key ?? null, value: mvValue(o) })),
  };
  return { experiment, envName: env.name, options, blockers, warnings, payload };
}

function armsLine(c: StartCheck): string {
  const r = c.experiment.experiment_rollout;
  if (!r) return "(none)";
  const variants = r.multivariate_feature_state_values.map((v) => {
    const o = c.options.find((x) => x.id === v.multivariate_feature_option);
    return `\`${o?.key ?? "?"}\` ("${o ? mvValue(o) : "?"}") ${v.percentage_allocation}%`;
  });
  const control = 100 - r.multivariate_feature_state_values.reduce((a, v) => a + v.percentage_allocation, 0);
  return [`control ("${r.feature_state_value.value}") ${control}%`, ...variants].join(" / ");
}

export function registerStart(server: McpServer) {
  server.registerTool(
    "start_experiment",
    {
      title: "Start an experiment (approval required)",
      description:
        "Starts a created experiment so identified users are enrolled and exposures are recorded. Call WITHOUT approval_token first: " +
        "returns a preview of exactly what starts and its consequences (the flag is locked while running) plus a token. Show it to the user; " +
        "only after an explicit yes, call again with the same experiment_id and the approval_token.",
      inputSchema: {
        environment_key: environmentKeyArg,
        experiment_id: z.number().int().positive().describe("Experiment id (from create_experiment)"),
        approval_token: z.string().optional().describe("Token from this tool's preview, after the user approved. Omit to get the preview."),
      },
    },
    async ({ experiment_id, approval_token, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const client = c.client;

      let chk: StartCheck;
      try {
        chk = await checkStart(client, experiment_id);
      } catch (e) {
        return text(`Couldn't read experiment ${experiment_id}: ${explain(e)}`, true);
      }
      const e = chk.experiment;
      const flagName = typeof e.feature === "object" ? e.feature.name : `id ${e.feature}`;

      if (!approval_token) {
        const lines = [
          `## Start experiment "${e.name}" (id ${e.id}) — environment: ${chk.envName}`,
          "",
          `**Flag:** \`${flagName}\` · **status now:** ${e.status}`,
          `**Hypothesis:** ${e.hypothesis}`,
          `**Enrolment:** ${e.experiment_rollout?.rollout_percentage ?? "?"}% of identities · ${armsLine(chk)}`,
          `**Metrics:** ${(e.metrics ?? []).map((m) => ("metric_name" in m ? `${m.metric_name} (${m.expected_direction})` : String(m.metric))).join(", ") || "none"}`,
          "",
          "### What starting does",
          `- Identified users who evaluate \`${flagName}\` are assigned an arm and an exposure is recorded.`,
          `- \`${flagName}\` is **locked** while the experiment runs: its value and variations can't be edited.`,
          "- Results need 50+ identities and 5+ conversions per arm; they refresh at most every 5 minutes.",
          "- You can pause later. Ending is permanent: results freeze and it can't be restarted.",
        ];
        if (chk.warnings.length) lines.push("", "### Warnings", ...chk.warnings.map((w) => `- ⚠️ ${w}`));
        if (chk.blockers.length) {
          lines.push("", "### ❌ Can't start", ...chk.blockers.map((b) => `- ${b}`), "", "No approval token issued.");
          return text(lines.join("\n"), true);
        }
        const a = issueApproval("start", chk.payload);
        lines.push(
          "",
          "### Approval",
          `approval_token: \`${a.token}\` (single use, expires ${a.expiresAt})`,
          "",
          `Agent: show this to the user. Only after an explicit yes, call start_experiment with experiment_id ${e.id}${environment_key ? `, environment_key "${environment_key}"` : ""} and this approval_token.`,
        );
        return text(lines.join("\n"));
      }

      const gate = consumeApproval("start", approval_token, chk.payload);
      if (!gate.ok) return text(`🛑 Refused: ${gate.reason}\nNothing was changed.`, true);
      if (chk.blockers.length) return text(`🛑 Refused: ${chk.blockers.join(" ")}\nNothing was changed.`, true);

      try {
        await client.startExperiment(e.id);
      } catch (err) {
        return text(`❌ Flagsmith refused to start it: ${explain(err)}`, true);
      }
      let after: Experiment;
      try {
        after = await client.getExperiment(e.id);
      } catch (err) {
        return text(`Start was sent, but re-reading the experiment failed: ${explain(err)}. Check the dashboard: ${client.experimentUrl(e.id)}`, true);
      }
      if (after.status !== "running")
        return text(`⚠️ Start was accepted but status is "${after.status}", not "running". Check ${client.experimentUrl(e.id)}`, true);

      return text(
        [
          `## ✅ "${after.name}" is running in ${chk.envName}`,
          `Started at ${after.started_at ?? "(unknown)"}. \`${flagName}\` is now locked.`,
          `Dashboard: ${client.experimentUrl(e.id)}`,
          "",
          "Next: send traffic (real users, or simulate_traffic in a non-production environment), then get_results.",
        ].join("\n"),
      );
    },
  );
}
