// POST /api/generate — builds the submission kit. Rate-limited per anonymous id (best-effort, in memory).
import { NextResponse, type NextRequest } from "next/server";
import { generateKit } from "@/lib/generate";
import { MAX_INPUT, type ProjectInput } from "@/lib/kit";

const LIMIT = 10; // generations
const WINDOW_MS = 60 * 60 * 1000; // per hour
const hits = new Map<string, number[]>();

function limited(id: string): boolean {
  const now = Date.now();
  const recent = (hits.get(id) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    hits.set(id, recent);
    return true;
  }
  recent.push(now);
  hits.set(id, recent);
  return false;
}

const clean = (v: unknown) => (typeof v === "string" ? v.slice(0, MAX_INPUT).trim() : undefined);

export async function POST(req: NextRequest) {
  const id = req.cookies.get("hp_uid")?.value || req.headers.get("x-forwarded-for")?.split(",")[0] || "anon";
  if (limited(id)) return NextResponse.json({ error: "You've generated 10 kits this hour. Try again later." }, { status: 429 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const input: ProjectInput = {
    flow: body.flow === "guided" ? "guided" : "control",
    description: clean(body.description),
    what: clean(body.what),
    who: clean(body.who),
    tech: clean(body.tech),
  };
  const text = input.flow === "guided" ? `${input.what ?? ""}${input.who ?? ""}${input.tech ?? ""}` : (input.description ?? "");
  if (text.length < 10) return NextResponse.json({ error: "Tell us a bit more about your project (at least a sentence)." }, { status: 400 });

  const kit = await generateKit(input);
  return NextResponse.json(kit);
}
