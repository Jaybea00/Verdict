// Turns Flagsmith's results payload into a plain-language verdict and a Markdown report.
// Pure functions: no I/O. Payload shape recorded in docs/API_NOTES.md.

export const MIN_IDENTITIES = 50;
export const MIN_CONVERSIONS = 5;
export const WIN = 0.95;
export const LOSE = 0.05;
export const SRM_ALPHA = 0.01;

export interface ArmStats {
  n: number;
  sum: number;
  sum_squares?: number;
}
export interface Inference {
  lift: number;
  ci_low: number;
  ci_high: number;
  chance_to_win: number;
}
export interface MetricResult {
  metric_id: number;
  variants: Record<string, ArmStats>;
  inference?: Record<string, Inference>;
}
export interface ResultsEnvelope {
  as_of: string;
  last_error_at: string | null;
  refresh_requested_at: string | null;
  is_final: boolean;
  payload: { metrics: MetricResult[]; srm_p_value: number | null; [k: string]: unknown };
}

export type VerdictState = "winning" | "losing" | "inconclusive" | "collecting";

export interface MetricInfo {
  id: number;
  name: string;
  event?: string;
  aggregation: string;
  expected_direction: string;
}

export interface ArmRow {
  arm: string;
  value?: string;
  n: number;
  sum: number;
  rate: number;
  inference?: Inference;
}

export interface MetricVerdict {
  metric: MetricInfo;
  rows: ArmRow[];
  state: VerdictState;
  best?: ArmRow;
  missing: string[];
  sentence: string;
}

const pct = (x: number, d = 1) => `${(Math.round(x * 100 * 10 ** d) / 10 ** d).toFixed(d)}%`;
const signed = (x: number) => `${x >= 0 ? "+" : ""}${pct(x)}`;

export function rateLabel(aggregation: string) {
  return aggregation === "occurrence" ? "Conversion rate" : aggregation === "count" ? "Events / user" : "Mean / user";
}

function formatRate(aggregation: string, r: number) {
  return aggregation === "occurrence" ? pct(r) : (Math.round(r * 100) / 100).toString();
}

export function judgeMetric(m: MetricResult, info: MetricInfo, values: Record<string, string> = {}): MetricVerdict {
  const arms = Object.keys(m.variants).sort((a, b) => (a === "control" ? -1 : b === "control" ? 1 : a.localeCompare(b)));
  const rows: ArmRow[] = arms.map((arm) => {
    const s = m.variants[arm];
    return { arm, value: values[arm], n: s.n, sum: s.sum, rate: s.n ? s.sum / s.n : 0, inference: m.inference?.[arm] };
  });

  const missing: string[] = [];
  for (const r of rows) {
    if (r.n < MIN_IDENTITIES) missing.push(`\`${r.arm}\` needs ${MIN_IDENTITIES - r.n} more identities (${r.n}/${MIN_IDENTITIES})`);
    if (info.aggregation === "occurrence" && r.sum < MIN_CONVERSIONS)
      missing.push(`\`${r.arm}\` needs ${MIN_CONVERSIONS - r.sum} more conversions (${r.sum}/${MIN_CONVERSIONS})`);
  }
  if (!rows.some((r) => r.arm === "control")) missing.push("no control arm data yet");

  const variants = rows.filter((r) => r.arm !== "control" && r.inference);
  const best = variants.sort((a, b) => b.inference!.chance_to_win - a.inference!.chance_to_win)[0];

  let state: VerdictState;
  let sentence: string;
  if (missing.length || !best) {
    state = "collecting";
    sentence = `Collecting data: ${missing.length ? missing.join("; ") : "no inference yet"}. Don't read anything into the numbers yet.`;
  } else {
    const inf = best.inference!;
    const ci = `95% interval ${signed(inf.ci_low)} to ${signed(inf.ci_high)}`;
    if (inf.chance_to_win > WIN) {
      state = "winning";
      sentence = `\`${best.arm}\` is WINNING on ${info.name}: ${signed(inf.lift)} lift (${ci}), ${pct(inf.chance_to_win)} chance to beat control.`;
    } else if (variants.every((v) => v.inference!.chance_to_win < LOSE)) {
      state = "losing";
      sentence = `Every variant is LOSING to control on ${info.name} (best: \`${best.arm}\` ${signed(inf.lift)}, ${pct(inf.chance_to_win)} chance to win).`;
    } else {
      state = "inconclusive";
      sentence = `INCONCLUSIVE on ${info.name}: \`${best.arm}\` is ${signed(inf.lift)} (${ci}) with ${pct(inf.chance_to_win)} chance to win — below the ${pct(WIN, 0)} bar.`;
    }
  }
  return { metric: info, rows, state, best, missing, sentence };
}

export function nextStep(v: MetricVerdict, srmBad: boolean): string {
  if (srmBad) return "Investigate the sample ratio mismatch before trusting any result (run diagnose_experiment).";
  switch (v.state) {
    case "winning":
      return `Ship \`${v.best!.arm}\`: run end_and_ship to end the experiment and roll it out to everyone (needs approval).`;
    case "losing":
      return "Keep control: run end_and_ship with control as the decision (needs approval).";
    case "inconclusive":
      return "Keep it running for more data, or accept there's no detectable difference and end it keeping control.";
    case "collecting":
      return "Keep it running. Check again after more users arrive (results refresh at most every 5 minutes).";
  }
}

export interface ReportInput {
  experiment: { id: number; name: string; hypothesis: string; status: string; started_at?: string | null; flag: string };
  environment: string;
  traffic: "simulated" | "real" | "mixed" | "ai_agents";
  rollout?: string;
  results: ResultsEnvelope;
  verdicts: MetricVerdict[];
  excludedIdentities?: number | null;
  dashboardUrl: string;
  /** e.g. "variant `b` rolled out to everyone" — only for completed experiments */
  rolloutDecision?: string;
}

export function trafficBanner(t: ReportInput["traffic"]) {
  return t === "simulated"
    ? "> 🧪 **SIMULATED USERS.** These results come from simulated traffic sent by Verdict's simulate_traffic. They test the pipeline; they say nothing about real user behaviour."
    : t === "mixed"
      ? "> ⚠️ **MIXED TRAFFIC.** This environment received both simulated and real users. Treat the numbers as a pipeline check, not evidence."
      : t === "ai_agents"
        ? "> 🤖 **AI-AGENT USERS, not humans.** Each user is an AI agent playing a hackathon participant: it fills in the form Flagsmith assigned, gets a real output, and counts a success only if that output is accurate and saves it real work. Evidence about agent behaviour, not proof of what humans will do."
        : "> ✅ Real users.";
}

export function renderReport(r: ReportInput): string {
  const srm = r.results.payload.srm_p_value;
  const srmBad = srm != null && srm < SRM_ALPHA;
  const primary = r.verdicts[0];
  const L: string[] = [];

  L.push(`# Verdict: ${r.experiment.name}`, "");
  L.push(trafficBanner(r.traffic), "");
  L.push(`**${primary ? primary.sentence : "No metric results yet."}**`, "");
  if (r.experiment.status === "completed")
    L.push(`**Ended.** These results are final${r.rolloutDecision ? `; decision: ${r.rolloutDecision}` : ""}.`, "");
  else if (primary) L.push(`**Next:** ${nextStep(primary, srmBad)}`, "");

  L.push("## Setup", "");
  L.push(`- **Hypothesis:** ${r.experiment.hypothesis}`);
  L.push(`- **Flag:** \`${r.experiment.flag}\` · **Environment:** ${r.environment} · **Status:** ${r.experiment.status}`);
  if (r.rollout) L.push(`- **Rollout:** ${r.rollout}`);
  L.push(`- **Started:** ${r.experiment.started_at ?? "not started"} · **Results as of:** ${r.results.as_of}${r.results.is_final ? " (final)" : ""}`);
  L.push(`- **Dashboard:** ${r.dashboardUrl}`, "");

  L.push("## Health", "");
  const totals = primary ? primary.rows.map((x) => `${x.arm} ${x.n}`).join(" · ") : "none";
  L.push(`- Enrolled identities: ${totals}`);
  L.push(
    `- Sample ratio check: ${srm == null ? "not computed by Flagsmith yet (it needs 100+ identities; may lag behind)" : srmBad ? `❌ MISMATCH (p = ${srm.toPrecision(2)}): arms aren't getting the traffic split you set` : `✅ ok (p = ${srm.toPrecision(2)})`}`,
  );
  if (r.excludedIdentities != null) L.push(`- Excluded (quarantined) identities: ${r.excludedIdentities}`);
  if (r.results.last_error_at) L.push(`- ⚠️ Flagsmith reported a results error at ${r.results.last_error_at}`);
  L.push("");

  for (const [i, v] of r.verdicts.entries()) {
    L.push(`## ${i === 0 ? "Primary" : "Secondary"} metric: ${v.metric.name}${v.metric.event ? ` (\`${v.metric.event}\`)` : ""}`, "");
    L.push(`| Arm | Identities | ${v.metric.aggregation === "occurrence" ? "Converted" : "Total"} | ${rateLabel(v.metric.aggregation)} | Lift vs control | 95% interval | Chance to win |`);
    L.push("| --- | ---: | ---: | ---: | ---: | --- | ---: |");
    for (const row of v.rows) {
      const inf = row.inference;
      L.push(
        `| ${row.arm}${row.value && row.value !== row.arm ? ` ("${row.value}")` : ""} | ${row.n} | ${row.sum} | ${formatRate(v.metric.aggregation, row.rate)} | ${inf ? signed(inf.lift) : "—"} | ${inf ? `${signed(inf.ci_low)} to ${signed(inf.ci_high)}` : "—"} | ${inf ? pct(inf.chance_to_win) : "—"} |`,
      );
    }
    L.push("", `${v.state === "collecting" ? "⏳" : v.state === "winning" ? "🏆" : v.state === "losing" ? "📉" : "🤷"} ${v.sentence}`, "");
  }

  L.push("---", "");
  L.push(
    `Thresholds: winning > ${pct(WIN, 0)} chance to beat control, losing < ${pct(LOSE, 0)}, else inconclusive; ` +
      `results shown only once every arm has ${MIN_IDENTITIES}+ identities and ${MIN_CONVERSIONS}+ conversions. Statistics computed by Flagsmith (Bayesian). Report generated by Verdict.`,
  );
  return L.join("\n");
}
