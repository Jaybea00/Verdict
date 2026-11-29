# Verdict — project brief for Claude Code

Read this first, then `docs/PLAN.md` for the full design, API notes and schedule.

## What this is

A hackathon entry for **Toggle Wars** (WeMakeDevs x Flagsmith Experimentation hackathon).
Solo builder: Jaybee (Ajibola), Lagos, Nigeria (GMT+1). Windows machine, PowerShell.
Stack strengths: TypeScript, Next.js App Router, Supabase, Node.

One submission, one monorepo, two parts:
- `packages/verdict` — **Verdict**, an MCP server that runs the full Flagsmith Experimentation
  lifecycle from any agent (Claude Code, Cursor), with server-enforced human approval gates.
  This is the product. Main target: **Track 2 (AI Agents and Feature Flags)**. Also entered in Track 3.
- `apps/hackpack` — **Hackpack**, a tiny Next.js app (hackathon submission kit generator) that
  Verdict sets up and runs a real A/B test on. Entered in **Track 1 (Test Something Real)**.

## Hard deadlines (Lagos time, GMT+1)

- Hackathon started: Thu 26 Nov 2026, 03:30
- **Submissions close: Sun 29 Nov 2026, 15:30.** Our own deadline: **Sun 13:00.**
- Feature freeze: **Sat 28 Nov, 19:00.**
- Submission = public repo + README + demo video.

Note: the dev machine's clock may show US Pacific time. Always reason in Lagos time.

## Rules confirmed with organisers

- Old/pre-existing projects are NOT allowed. All code is written during the event (from 26 Nov).
- One project can be submitted to multiple tracks but can win at most one.
- A tool + demo app in one repo is an acceptable single submission.
- **Track 1 traffic may be simulated users.** Label simulated results honestly in README and video.
- AI coding tools are fine; Flagsmith must be a core part of the project.

## Non-negotiables in code

- stdout is the MCP protocol channel. **Never `console.log` in the server. Use `console.error`.**
- Never commit secrets. `.env` is gitignored; `.env.example` documents variables.
- Never print the Flagsmith organisation API token.
- Every Flagsmith-changing tool (create, start, end/ship) requires an approval token from a preview call.
  The server enforces this — never let the apply step run without a valid token.
- Every multivariate variation MUST have a `key`, or its exposures are not counted.
- Event names are case-sensitive and must exactly match the metric's event.

## Flagsmith account (non-secret)

- Org: Akintayo's Org · Project: **Toggle Wars**, project id **55468**
- Development env key: `UYsn2KiGyBQ4o8Mmxquxwc` (build + simulated tests here)
- Production env key: `JfwqSKZAUJXxDT37ACGNSB` (Hackpack's real experiment)
- Both environments have the managed Flagsmith warehouse enabled (was "Pending Connection" on 23 Nov).
- Existing demo flag: `show_demo_button` (MULTIVARIATE, value "control").
- The organisation API key lives only in `.env` as `FLAGSMITH_API_TOKEN`.

## Current status (Thu 26 Nov, ~22:15 Lagos)

Done:
- Monorepo scaffold, TypeScript build, MCP server on stdio
- `src/config.ts`, `src/flagsmith.ts` (typed Admin API client, 20 s timeout, paginates DRF `next`)
- `src/approval.ts`: single-use, 10-min, payload-hash-bound tokens (in memory)
- `src/plan.ts`: plan schema, normalisation, `resolvePlan` (read-only diff vs live Flagsmith; token binds env + plan + actions)
- Tools: `verdict_status`, `plan_experiment`, `create_experiment`, `start_experiment` (two-phase: preview → token → apply),
  `simulate_traffic` (mimics the JS SDK: edge identity eval → `$flag_exposure` → metric events; tagged simulated; refuses prod).
  All tested end to end on Development (fake / tampered / reused / wrong-kind tokens refused).
- `get_results` + `src/verdict.ts` (pure verdict logic + Markdown report): refresh respects 5-min limit and waits
  up to 30 s for recompute; states winning (>95%) / losing (<5%) / inconclusive / collecting (<50 ids or <5 conv per arm);
  SRM warning at p<0.01; labels traffic simulated/real/mixed; writes `experiments/<slug>-<id>.md` (or $VERDICT_REPORT_DIR).
- Smoke-test experiment id 755 (flag `verdict_smoke`) is RUNNING in Development with 300 simulated users
  (results: b +29% lift, 87% chance to win). All API shapes incl. results payload in `docs/API_NOTES.md`.

Known: project id is 55468 (41588 is the org id). Warehouse label says `pending_connection` but it ingests
events and computes results within seconds — judge by `total_events_received` (`warehouseHealth()`).

- `get_instrumentation`: Next.js / plain-JS SDK code generated from the experiment's real flag, values and event names
  (anonymous-id cookie, provider with `enableEvents`, `useExperiment` at the display point, `trackEvent`, flush on pagehide).
- **Hackpack** (`apps/hackpack`, Next 16 / React 19, `@flagsmith/flagsmith` 12.6.0): control = one free-text form,
  guided = three questions; `/api/generate` (Gemini if `GEMINI_API_KEY`, else template; 10/hour per `hp_uid`;
  model `gemini-3.1-flash-lite`, ~3 s — 2.5-flash is closed to new users, 3.x Flash timed out / 503'd on 28 Nov; 25 s timeout);
  Copy/Download → `output_used`, Generate → `generate_clicked`. Instrumentation files came from get_instrumentation.
  Verified in the browser: both arms render; identity 200, events 202; warehouse lists the event names; experiment
  788 counted the session. Run: preview "hackpack" in `.claude/launch.json` (or `npm run dev --workspace hackpack`).
- Experiment **788 "Hackpack input flow"** (flag `input_flow` id 306273, variation `guided` id 37511, metrics
  `output_used` 823 / `generate_clicked` 824) is RUNNING in **Development** — created via Verdict's own tools.
  Production still has no experiment: create it there (flag reuse) when Hackpack is deployed.

- **Live:** Hackpack at https://verdict-pi-brown.vercel.app (Vercel, root dir `apps/hackpack`, Production env key,
  Gemini on). Every tool takes optional `environment_key` (checked to belong to the project; tokens are env-bound).
- **Production experiment 1730 "Hackpack input flow"** RUNNING since Sat 28 Nov 17:40 Lagos (metrics `output_used`
  1777 / `generate_clicked` 1778; reuses flag 306273 + variation 37511). REAL users only — never simulate here.
  Development 788 = simulated users. Keep them separate (user decided 28 Nov) and label each honestly.

- `end_and_ship` (two-phase; `POST .../complete/` `{"rollout_decision","rollout_variant"}`; warns when shipping what
  the data doesn't support; verifies what a new visitor gets). Tested: Dev smoke experiment 755 ENDED, `b` shipped.
- `diagnose_experiment` (`src/doctor.ts` pure matching + chi-square SRM): warehouse, status, keys, flag conflicts,
  metric event names vs warehouse-received names (case/near-miss), exposures per arm, SRM, excluded ids, results errors.
  Doctor demo for the video: send a wrongly-cased event (e.g. `Output_Used`) in a Dev experiment → near-miss FAIL.
  Note: received event names are permanent per environment, so do that demo on a fresh flag/event, not 788.

All 9 tools built. README done. Self-hosted VERIFIED (selfhosted/, Flagsmith 2.295.2; `.env.selfhosted` gitignored).
Track 4 skill DONE: skills/flagsmith-experiment (CLI v2 only; demo run on Dev flag skill_demo_banner exp 1756 shipped `bold`; ≈1,450 tokens; DEMO.md).
  Dev leftovers from skill testing: exp 1754 (flag skill_cta_copy) still running — harmless.
  Official Flagsmith skills repo URL not found (agent-skills/skills/flagsmith-skills all 404) — ask organisers.
PUBLISHED: npm `verdict-flagsmith-mcp@0.1.0` (28 Nov; npx verified). npm account jaybea00 needs 2FA to publish.
Next: final reports in experiments/ (Sun AM), video.
Video "create from scratch" scene: use a fresh flag (input_flow already exists — decided 26 Nov).

## SUBMITTED (Sun 29 Nov, ~14:30 Lagos, before the 15:30 close)

All four tracks. Video https://youtu.be/gHQmPemsxWQ · live https://verdict-pi-brown.vercel.app · npm verdict-flagsmith-mcp.
Production experiment 1730 keeps running for real users (1 visitor at the deadline). Dev leftovers (788, 1754, 1819,
1820) are harmless test experiments. Self-hosted Flagsmith may still be running in Docker (`docker compose -f
selfhosted/docker-compose.yml down` to stop).

## Commands

```
npm install
npm run build                       # builds all workspaces
cd packages/verdict && npm run inspect   # MCP Inspector against .env
claude mcp add verdict -- node --env-file=C:/dev/verdict/.env C:/dev/verdict/packages/verdict/build/index.js
```

## Working style

- Small, working increments. Commit and push at least hourly.
- When a Flagsmith call fails, show the exact error; don't guess or silently work around it.
- Keep scope tight: if time runs short, follow the cut list in PLAN.md. Verdict's core loop is never cut.
