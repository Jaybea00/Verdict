// AI-agent users for Hackpack's A/B test — DEVELOPMENT ONLY, always labelled as AI agents.
//
// Each run is one visitor:
//   1. its own identity; Flagsmith assigns the variant (real assignment, not chosen here)
//   2. a generated persona: a hackathon participant with their own project and writing style
//   3. the agent fills in the form it was SHOWN (control: one free-text box; guided: three questions)
//   4. it submits through Hackpack's real /api/generate and gets the real kit back
//   5. it judges, in character, whether it would actually copy/download any of it; only a genuine
//      "yes" sends output_used. Nothing is randomly generated.
// Every run is written to runs/<run>.jsonl (persona, variant, inputs, verdict, reason) for transparency.
//
// usage (from the repo root, with Hackpack running locally against Development):
//   node --env-file=.env --env-file=apps/hackpack/.env.local experiments/agent-users/run.mjs <agents> [concurrency]
import { randomBytes } from "node:crypto";
import { mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AGENTS = Number(process.argv[2] ?? 6);
const CONCURRENCY = Number(process.argv[3] ?? 2);
const ENV_KEY = process.env.FLAGSMITH_ENVIRONMENT_KEY; // Development, from the root .env
const API = (process.env.FLAGSMITH_API_URL ?? "https://api.flagsmith.com/api/v1").replace(/\/+$/, "");
const HACKPACK = process.env.HACKPACK_URL ?? "http://localhost:3000";
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL ?? "gemini-3.1-flash-lite";
const FLAG = "input_flow";
const EXPERIMENT_ID = 788;
const RUN = `agents-${new Date().toISOString().slice(0, 10)}-${randomBytes(2).toString("hex")}`;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "runs", `${RUN}.jsonl`);

const THEMES = [
  "climate", "healthcare", "education", "fintech", "developer tools", "accessibility", "agriculture",
  "music", "local government", "mental health", "logistics", "gaming", "open source maintainers",
  "small shops", "students", "travel", "food waste", "security", "data visualisation", "community events",
];
const STYLES = ["terse", "rambling", "detailed", "casual", "non-native English, short sentences"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gemini(prompt, schema, attempt = 0) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
    signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 1.0, responseMimeType: "application/json", responseSchema: schema },
    }),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500 || res.status === 0) && attempt < 6) {
      await sleep(Math.min(60_000, 4000 * 2 ** attempt));
      return gemini(prompt, schema, attempt + 1);
    }
    throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = await res.json();
  return JSON.parse(data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "{}");
}

const S = (props, required = Object.keys(props)) => ({ type: "OBJECT", properties: props, required });
const STR = { type: "STRING" }, BOOL = { type: "BOOLEAN" };

async function agent(i) {
  const identifier = `${RUN}-${String(i).padStart(3, "0")}`;
  const theme = THEMES[i % THEMES.length], style = STYLES[(i * 7) % STYLES.length];

  // 1. Flagsmith assigns the variant (transient: no identity stored).
  const r = await fetch(`https://edge.api.flagsmith.com/api/v1/identities/?identifier=${identifier}&transient=true`, {
    headers: { "X-Environment-Key": ENV_KEY },
  });
  const flag = (await r.json()).flags?.find((f) => f.feature.name === FLAG);
  if (!flag?.metadata?.experiment?.in_experiment) return { identifier, skipped: "not enrolled" };
  const variant = flag.variant ?? "control";
  const t0 = Date.now();

  // 2. Persona.
  const persona = await gemini(
    `Invent one realistic person who just built a project at a weekend hackathon (theme: ${theme}). ` +
      `Vary names, skill level and countries. Their writing style is: ${style}. Return the facts about the project.`,
    S({ person: STR, project_name: STR, what_it_does: STR, who_its_for: STR, built_with: STR, writing_style: STR }),
  );

  // 3. Fill in the form this visitor was actually shown, in character.
  const form =
    variant === "guided"
      ? await gemini(
          `You are ${persona.person}. Your hackathon project: ${JSON.stringify(persona)}. A website that writes hackathon submission ` +
            `kits shows you three short questions: "1. What does it do?", "2. Who is it for?", "3. What did you build it with?". ` +
            `You are in a hurry near the submission deadline: type what comes to mind first, as you naturally would, in your writing style (${persona.writing_style}). ` +
            `Set submit=false only if you genuinely would not bother.`,
          S({ what: STR, who: STR, tech: STR, submit: BOOL }),
        )
      : await gemini(
          `You are ${persona.person}. Your hackathon project: ${JSON.stringify(persona)}. A website that writes hackathon submission ` +
            `kits shows one big empty box: "Describe your project. What it does, who it's for, what you built it with: anything that helps." ` +
            `You are in a hurry near the submission deadline: type what comes to mind first, as you naturally would, in your writing style (${persona.writing_style}). ` +
            `Set submit=false only if you genuinely would not bother.`,
          S({ description: STR, submit: BOOL }),
        );
  const record = { identifier, variant, persona, form, simulated: "ai_agent" };
  const events = [
    { event: "$flag_exposure", feature_name: FLAG, identifier, value: variant, timestamp: t0, metadata: { experiment_id: EXPERIMENT_ID, agent: true } },
  ];
  if (!form.submit) return { ...record, generated: false, used: false, events };

  // 4. Submit through Hackpack's real generation endpoint.
  events.push({ event: "generate_clicked", feature_name: null, identifier, value: null, timestamp: t0 + 20_000, metadata: { agent: true } });
  const body = variant === "guided" ? { flow: "guided", what: form.what, who: form.who, tech: form.tech } : { flow: "control", description: form.description };
  const g = await fetch(`${HACKPACK}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `hp_uid=${identifier}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const kit = await g.json();
  if (!g.ok) return { ...record, generated: false, generate_error: kit.error, used: false, events };

  // 5. Honest judgement, in character: would I actually take any of this away?
  const verdict = await gemini(
    `You are ${persona.person}, about to submit this hackathon project: ${JSON.stringify(persona)}. A tool generated this kit for you:\n\n` +
      `README:\n${kit.readme}\n\nDEMO SCRIPT:\n${kit.demo_script}\n\nBLURB:\n${kit.blurb}\n\n` +
      `Judge it as a demanding user, against YOUR project facts above. Score honestly:
` +
      `- inaccuracies: list anything wrong or invented (features, metrics, tech, audience you did not state); empty list if none
` +
      `- specificity 1-5: 5 = clearly about your project, 1 = generic text that fits any project
` +
      `- time_saved 1-5: 5 = saves you a lot of real work, 1 = you would rewrite it all
` +
      `- which: the part you would take, or "none"
`,
    S({ inaccuracies: { type: "ARRAY", items: STR }, specificity: { type: "INTEGER" }, time_saved: { type: "INTEGER" }, which: STR, reason: STR }),
  );
  // Pre-registered rule (same for both arms): used = no inaccuracies AND specificity >= 4 AND time_saved >= 4.
  verdict.would_use = verdict.inaccuracies.length === 0 && verdict.specificity >= 4 && verdict.time_saved >= 4;
  if (verdict.would_use)
    events.push({ event: "output_used", feature_name: null, identifier, value: null, timestamp: t0 + 60_000, metadata: { agent: true, which: verdict.which } });
  return { ...record, generated: true, kit_source: kit.source, used: !!verdict.would_use, verdict, events };
}

async function main() {
  if (!ENV_KEY || !GEMINI_KEY || !process.env.FLAGSMITH_API_TOKEN) throw new Error("missing FLAGSMITH_ENVIRONMENT_KEY / FLAGSMITH_API_TOKEN / GEMINI_API_KEY");
  const env = await (await fetch(`${API}/environments/${ENV_KEY}/`, { headers: { Authorization: `Api-Key ${process.env.FLAGSMITH_API_TOKEN}` } })).json();
  if (!env.name || /prod/i.test(env.name)) throw new Error(`refusing: environment "${env.name}" — agent users run on Development only`);
  mkdirSync(dirname(OUT), { recursive: true });
  console.error(`run ${RUN}: ${AGENTS} AI-agent users on "${env.name}", experiment ${EXPERIMENT_ID}`);

  let next = 0, done = 0;
  const results = [];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < AGENTS) {
        const i = ++next;
        try {
          const res = await agent(i);
          results.push(res);
          const { events, ...log } = res;
          appendFileSync(OUT, JSON.stringify(log) + "\n");
          console.error(`  ${++done}/${AGENTS} ${res.variant ?? "-"} generated=${res.generated ?? "-"} used=${res.used ?? "-"}${res.skipped ? " " + res.skipped : ""}`);
        } catch (e) {
          console.error(`  agent ${i} failed: ${e.message}`);
        }
      }
    }),
  );

  // Send events like the SDK does, tagged as AI agents.
  const events = results.flatMap((r) => r.events ?? []).map((e) => ({ ...e, traits: { user_type: "ai_agent", agent_run: RUN } }));
  let accepted = 0;
  for (let k = 0; k < events.length; k += 200) {
    const res = await fetch("https://events.api.flagsmith.com/v1/events", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "X-Environment-Key": ENV_KEY },
      body: JSON.stringify({ events: events.slice(k, k + 200) }),
    });
    if (res.ok) accepted += (await res.json()).accepted ?? 0;
    else console.error(`events batch failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }

  const arms = {};
  for (const r of results.filter((x) => x.variant)) {
    const a = (arms[r.variant] ??= { agents: 0, generated: 0, used: 0 });
    a.agents++;
    a.generated += r.generated ? 1 : 0;
    a.used += r.used ? 1 : 0;
  }
  console.log(`AI-AGENT run ${RUN}: ${JSON.stringify(arms)} · events accepted ${accepted}/${events.length} · log ${OUT}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
