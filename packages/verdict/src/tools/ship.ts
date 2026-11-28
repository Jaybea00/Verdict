// end_and_ship: two-phase. Without a token → read-only preview: current verdict, what everyone will get,
// and the warning that ending is permanent. With the token → ends the experiment with that rollout
// decision, then checks what the flag actually serves now.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { issueApproval, consumeApproval } from "../approval.js";
import { FlagsmithClient, mvValue, type Experiment, type ExperimentMetricLink, type MvOption } from "../flagsmith.js";
import { judgeMetric, type MetricVerdict, type ResultsEnvelope } from "../verdict.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

type Decision = "variant" | "control" | "disable";

interface ShipCheck {
  experiment: Experiment;
  envName: string;
  flag: string;
  option?: MvOption;
  serves: string;
  verdict?: MetricVerdict;
  blockers: string[];
  warnings: string[];
  payload: unknown;
}

async function checkShip(client: FlagsmithClient, id: number, decision: Decision, variantKey?: string): Promise<ShipCheck> {
  const [experiment, env, results] = await Promise.all([
    client.getExperiment(id),
    client.getEnvironment(),
    client.getResults<ResultsEnvelope>(id).catch(() => ({ results: null })),
  ]);
  const blockers: string[] = [];
  const warnings: string[] = [];
  const feature = typeof experiment.feature === "object" ? experiment.feature : undefined;
  const flag = feature?.name ?? `feature ${experiment.feature}`;
  const control = experiment.experiment_rollout?.feature_state_value?.value ?? feature?.initial_value ?? "control";

  if (experiment.status === "completed") blockers.push("It has already ended. Ended experiments can't be ended again.");
  if (experiment.status === "created") blockers.push("It never started, so there is nothing to conclude. Start it, or delete it in Flagsmith.");

  let option: MvOption | undefined;
  if (decision === "variant") {
    if (!variantKey) blockers.push('decision "variant" needs variant_key (the variation key to roll out).');
    else {
      option = (feature?.multivariate_options ?? []).find((o) => o.key === variantKey);
      if (!option) blockers.push(`No variation with key "${variantKey}" on \`${flag}\`.`);
    }
  } else if (variantKey) warnings.push(`variant_key "${variantKey}" is ignored for decision "${decision}".`);

  // What the data says, so the human approves with the verdict in front of them.
  let verdict: MetricVerdict | undefined;
  const link = ((experiment.metrics ?? []) as ExperimentMetricLink[])[0];
  const mr = results.results?.payload.metrics.find((m) => m.metric_id === link?.metric);
  if (link && mr) {
    const values: Record<string, string> = { control };
    for (const o of feature?.multivariate_options ?? []) if (o.key) values[o.key] = mvValue(o);
    verdict = judgeMetric(mr, { id: link.metric, name: link.metric_name, aggregation: link.aggregation, expected_direction: link.expected_direction }, values);
    if (decision === "variant" && verdict.state !== "winning")
      warnings.push(`The data doesn't say "${variantKey}" wins (verdict: ${verdict.state.toUpperCase()}). Shipping it is your call, not the experiment's conclusion.`);
    if (decision === "variant" && verdict.state === "winning" && verdict.best?.arm !== variantKey)
      warnings.push(`The leading variant is \`${verdict.best?.arm}\`, not \`${variantKey}\`.`);
    if (decision === "control" && verdict.state === "winning")
      warnings.push(`\`${verdict.best?.arm}\` is winning, but you're choosing to keep control.`);
  } else warnings.push("No results computed yet: you'd be ending it without data.");

  const serves =
    decision === "variant" ? `"${option ? mvValue(option) : "?"}" (variant \`${variantKey}\`)` : decision === "control" ? `"${control}" (control)` : "nothing: the flag is disabled";

  const payload = { environment: env.api_key, experiment_id: experiment.id, status: experiment.status, decision, rollout_variant: option?.id ?? null };
  return { experiment, envName: env.name, flag, option, serves, verdict, blockers, warnings, payload };
}

export function registerShip(server: McpServer) {
  server.registerTool(
    "end_and_ship",
    {
      title: "End an experiment and roll out the decision (approval required)",
      description:
        "Ends a running experiment and decides what its flag serves to EVERYONE afterwards: a winning variant, control, or the flag disabled. " +
        "Call WITHOUT approval_token first: returns the current verdict, exactly what everyone will get, and the warning that ending is permanent " +
        "(results freeze; it can't be restarted), plus a token. Show it to the user; only after an explicit yes, call again with the same " +
        "arguments and the approval_token.",
      inputSchema: {
        experiment_id: z.number().int().positive(),
        decision: z.enum(["variant", "control", "disable"]).describe("variant = roll out a variation to everyone; control = keep the flag's own value; disable = turn the flag off"),
        variant_key: z.string().optional().describe('Variation key to roll out, when decision is "variant"'),
        approval_token: z.string().optional().describe("Token from this tool's preview, after the user approved. Omit to get the preview."),
        environment_key: environmentKeyArg,
      },
    },
    async ({ experiment_id, decision, variant_key, approval_token, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      const { client, config } = c;

      let chk: ShipCheck;
      try {
        chk = await checkShip(client, experiment_id, decision, variant_key);
      } catch (e) {
        return text(`Couldn't read experiment ${experiment_id}: ${explain(e)}`, true);
      }
      const e = chk.experiment;

      if (!approval_token) {
        const lines = [
          `## End "${e.name}" (id ${e.id}) and ship — environment: ${chk.envName}`,
          "",
          `**Current verdict:** ${chk.verdict ? chk.verdict.sentence : "no results yet"}`,
          `**Decision:** ${decision}${decision === "variant" ? ` \`${variant_key}\`` : ""}`,
          `**After this, everyone who evaluates \`${chk.flag}\` gets:** ${chk.serves}`,
          "",
          "### What ending does",
          "- The experiment ends **permanently**: results freeze and it **can't be restarted**.",
          "- The experiment's rollout override is removed and the decision above applies to everyone in this environment.",
          `- \`${chk.flag}\` is unlocked again.`,
        ];
        if (chk.warnings.length) lines.push("", "### Warnings", ...chk.warnings.map((w) => `- ⚠️ ${w}`));
        if (chk.blockers.length) {
          lines.push("", "### ❌ Can't end it", ...chk.blockers.map((b) => `- ${b}`), "", "No approval token issued.");
          return text(lines.join("\n"), true);
        }
        const a = issueApproval("ship", chk.payload);
        lines.push(
          "",
          "### Approval",
          `approval_token: \`${a.token}\` (single use, expires ${a.expiresAt})`,
          "",
          `Agent: show this to the user. Only after an explicit yes, call end_and_ship again with the same experiment_id, decision` +
            `${variant_key ? ", variant_key" : ""}${environment_key ? ", environment_key" : ""} and this approval_token.`,
        );
        return text(lines.join("\n"));
      }

      const gate = consumeApproval("ship", approval_token, chk.payload);
      if (!gate.ok) return text(`🛑 Refused: ${gate.reason}\nNothing was changed.`, true);
      if (chk.blockers.length) return text(`🛑 Refused: ${chk.blockers.join(" ")}\nNothing was changed.`, true);

      try {
        await client.completeExperiment(e.id, { rollout_decision: decision, ...(chk.option ? { rollout_variant: chk.option.id } : {}) });
      } catch (err) {
        return text(`❌ Flagsmith refused to end it: ${explain(err)}`, true);
      }

      let after: Experiment;
      try {
        after = await client.getExperiment(e.id);
      } catch (err) {
        return text(`End was sent, but re-reading the experiment failed: ${explain(err)}. Check ${client.experimentUrl(e.id)}`, true);
      }

      // Ask the SDK what a brand-new visitor gets now (transient: leaves no identity behind).
      let served = "(couldn't check)";
      try {
        const res = await fetch(`${config.sdkUrl}identities/?identifier=verdict-ship-check-${Date.now()}&transient=true`, {
          headers: { "X-Environment-Key": config.environmentKey, Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        });
        const body = (await res.json()) as { flags?: Array<{ feature: { name: string }; enabled: boolean; feature_state_value: unknown }> };
        const f = body.flags?.find((x) => x.feature.name === chk.flag);
        served = f ? (f.enabled ? `"${String(f.feature_state_value)}"` : "flag disabled") : "flag not returned";
      } catch {
        /* best effort */
      }

      const ok = after.status === "completed" && after.rollout_decision === decision;
      return text(
        [
          ok ? `## ✅ "${after.name}" ended — ${decision === "variant" ? `\`${variant_key}\` shipped` : decision === "control" ? "control kept" : "flag disabled"}` : `## ⚠️ End was accepted but status is "${after.status}", decision "${after.rollout_decision}"`,
          `Ended at ${after.ended_at ?? "(unknown)"} in ${chk.envName}.`,
          `A new visitor now gets \`${chk.flag}\` = ${served}.`,
          `Dashboard: ${client.experimentUrl(e.id)}`,
          "",
          "Results are now frozen. Run get_results once more to save the final report.",
        ].join("\n"),
        !ok,
      );
    },
  );
}
