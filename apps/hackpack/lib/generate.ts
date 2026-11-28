// Server-only: turns a project description into a submission kit.
// Uses Gemini when GEMINI_API_KEY is set; otherwise (or on any Gemini error) a deterministic template,
// so the app — and the experiment — keep working without an API key.
import { describeInput, type Kit, type ProjectInput } from "./kit";

const PROMPT = `You help hackathon participants submit their project. From the project notes below, write:
1. "readme": a concise GitHub README in Markdown: title, one-line pitch, the problem, what it does (bullets), how it works, tech stack, how to run it locally (placeholder commands are fine), and a "What's next" section. No invented metrics or claims.
2. "demo_script": a 90-second demo video script with timestamps (0:00-0:15 hook/problem, then demo beats, then close). Spoken lines plus [on screen] cues.
3. "blurb": a 2-3 sentence submission blurb for the hackathon form, plain text.
Be specific to the notes; if something is missing, keep it generic rather than inventing facts.

Project notes:
`;

export async function generateKit(input: ProjectInput): Promise<Kit> {
  const key = process.env.GEMINI_API_KEY;
  if (key) {
    try {
      return await gemini(input, key);
    } catch (e) {
      console.error("Gemini failed, using template:", e instanceof Error ? e.message : e);
    }
  }
  return template(input);
}

async function gemini(input: ProjectInput, key: string): Promise<Kit> {
  const model = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    signal: AbortSignal.timeout(25_000), // slow model → fall back to the template quickly
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: PROMPT + describeInput(input) }] }],
      generationConfig: {
        temperature: 0.6,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { readme: { type: "STRING" }, demo_script: { type: "STRING" }, blurb: { type: "STRING" } },
          required: ["readme", "demo_script", "blurb"],
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  const parsed = JSON.parse(raw) as Partial<Kit>;
  if (!parsed.readme || !parsed.demo_script || !parsed.blurb) throw new Error("Gemini returned an incomplete kit");
  return { readme: parsed.readme, demo_script: parsed.demo_script, blurb: parsed.blurb, source: "gemini" };
}

function firstSentence(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  const m = t.match(/^(.{10,160}?[.!?])(\s|$)/);
  return (m ? m[1] : t.slice(0, 160)).trim();
}

function guessTitle(s: string): string {
  const named = s.match(/\b(?:called|named)\s+["“]?([A-Z][\w-]{1,30})/);
  if (named) return named[1];
  const cap = s.match(/\b([A-Z][a-z]+[A-Z]\w+|[A-Z][a-z]{2,})\b/);
  return cap ? cap[1] : "My Hackathon Project";
}

export function template(input: ProjectInput): Kit {
  const what = (input.flow === "guided" ? input.what : input.description)?.trim() || "A project built during the hackathon.";
  const who = input.flow === "guided" ? input.who?.trim() : undefined;
  const tech = input.flow === "guided" ? input.tech?.trim() : undefined;
  const title = guessTitle(what);
  const pitch = firstSentence(what);

  const readme = [
    `# ${title}`,
    "",
    `> ${pitch}`,
    "",
    "## The problem",
    who ? `${who} struggle with this today. ${title} makes it simpler.` : `${title} tackles a real, everyday problem in a simpler way.`,
    "",
    "## What it does",
    ...what
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean)
      .slice(0, 5)
      .map((s) => `- ${s.trim()}`),
    "",
    "## Built with",
    tech ? tech.split(/,|\band\b/).map((t) => `- ${t.trim()}`).filter((l) => l !== "- ").join("\n") : "- (add your stack)",
    "",
    "## Run it locally",
    "```bash",
    "git clone <repo-url>",
    "cd <repo>",
    "npm install",
    "npm run dev",
    "```",
    "",
    "## What's next",
    "- Gather feedback from real users",
    "- Polish the core flow",
    "",
  ].join("\n");

  const demo_script = [
    `0:00–0:15  Hook: "${pitch}" [on screen: title card — ${title}]`,
    `0:15–0:30  Problem: ${who ? `"${who} ..."` : "\"Here's the problem we kept running into ...\""} [on screen: the old, painful way]`,
    `0:30–1:10  Demo: walk through the main flow end to end, narrating each step. [on screen: live app]`,
    `1:10–1:25  How it works: ${tech ? `built with ${tech}` : "the key technical idea"}. [on screen: architecture sketch]`,
    `1:25–1:30  Close: "${title} — try it today." [on screen: repo link + live URL]`,
  ].join("\n");

  const blurb = `${title}: ${pitch}${who ? ` Built for ${who}.` : ""}${tech ? ` Made with ${tech}.` : ""}`;

  return { readme, demo_script, blurb, source: "template" };
}
