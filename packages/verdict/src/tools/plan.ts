// plan_experiment: turns a structured test description into an exact, reviewable change list
// plus an approval token for create_experiment. Read-only.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { issueApproval } from "../approval.js";
import { planInputShape, planInput, normalizePlan, resolvePlan, approvalPayload, describeAction } from "../plan.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

export function registerPlan(server: McpServer) {
  server.registerTool(
    "plan_experiment",
    {
      title: "Plan an A/B experiment",
      description:
        "Step 1 of setting up a Flagsmith experiment. Turn the user's plain-English test into a plan: flag, variants (each with a key), " +
        "metric(s) with exact event names, hypothesis, rollout and split. Checks the plan against what already exists in Flagsmith and returns " +
        "the exact changes plus an approval token. Changes nothing. Show the preview to the user VERBATIM and wait for an explicit yes " +
        "before calling create_experiment with the returned plan and token.",
      inputSchema: { ...planInputShape, environment_key: environmentKeyArg },
    },
    async (args) => {
      const c = await clientOrError(args.environment_key);
      if ("error" in c) return c.error;

      let plan;
      try {
        plan = normalizePlan(planInput.parse(args));
      } catch (e) {
        return text(`Plan is invalid:\n${e instanceof Error ? e.message : String(e)}`, true);
      }

      let r;
      try {
        r = await resolvePlan(c.client, plan);
      } catch (e) {
        return text(`Couldn't check the plan against Flagsmith: ${explain(e)}`, true);
      }

      const lines: string[] = [];
      lines.push(`## Experiment plan — environment: ${r.environment.name}`);
      lines.push("");
      lines.push(`**Question:** ${plan.question}`);
      lines.push(`**Hypothesis:** ${plan.hypothesis}`);
      lines.push(`**Flag:** \`${plan.flag.name}\` — control serves "${plan.flag.control_value}"`);
      lines.push(`**Variants:** ${plan.variants.map((v) => `\`${v.key}\` → "${v.value}"`).join(", ")}`);
      lines.push(
        `**Metrics:** ${plan.metrics
          .map((m, i) => `${i === 0 ? "primary" : "secondary"} \`${m.event}\` (${m.aggregation}, ${m.direction === "up" ? "higher is better" : "lower is better"})`)
          .join("; ")}`,
      );
      lines.push(`**Rollout:** ${plan.rollout_percentage}% · split ${Object.entries(plan.split).map(([k, v]) => `${k} ${v}%`).join(" / ")}`);
      lines.push("");
      lines.push("### Changes create_experiment will make");
      r.actions.forEach((a, i) => lines.push(`${i + 1}. ${describeAction(a)}`));

      if (r.warnings.length) {
        lines.push("", "### Warnings");
        for (const w of r.warnings) lines.push(`- ⚠️ ${w}`);
      }

      if (r.blockers.length) {
        lines.push("", "### ❌ Can't create this yet");
        for (const b of r.blockers) lines.push(`- ${b}`);
        lines.push("", "Fix these and run plan_experiment again. No approval token issued.");
        return text(lines.join("\n"), true);
      }

      const approval = issueApproval("create", approvalPayload(plan, r));
      lines.push("", "### Approval");
      lines.push(`approval_token: \`${approval.token}\` (single use, expires ${approval.expiresAt})`);
      lines.push("");
      lines.push(
        "Agent: show this plan to the user and ask them to approve it. Only after an explicit yes, call create_experiment with " +
          "`approval_token` and `plan` set to the JSON below, unchanged" +
          (args.environment_key ? `, and environment_key "${args.environment_key}"` : "") +
          ". Any edit invalidates the token.",
      );
      lines.push("", "```json", JSON.stringify(plan, null, 2), "```");
      return text(lines.join("\n"));
    },
  );
}
