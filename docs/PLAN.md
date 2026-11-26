# Toggle Wars — full plan

Living version (with diagram): https://claude.ai/artifact/Qv3uc2utVjhZrQ1EDrJqPp

## 1. The pitch

Flagsmith's own "set up an experiment with a coding agent" prompt says their MCP server **can't start
experiments**, so today the whole lifecycle runs through the CLI and raw API calls, and A/B mistakes
fail silently. Verdict closes that gap: plan, create, instrument, start, diagnose, read results,
end and ship — from any MCP agent, with a human approving every irreversible step, and an
"experiment doctor" that explains silent failures.

## 2. Hackathon facts

- Event: Toggle Wars, Nov 26–29 2026, online. Prizes: Track 1 $2,000; Track 2 $1,000; Track 3 PS5 + GTA 6.
- Judging scorecard (all tracks): Use of Flagsmith · Impact · Creativity · Demo video.
- Track 1 judges look for: a clear question, versions behind a flag, a metric from real events, results you can explain.
- Track 2 judges look for: Flagsmith CLI/API/MCP, saves real time, a human approves changes, clear output.
- Track 3 judges look for: self-hosted Flagsmith, integrations/plugins, developer tools, easy for others to reuse.
- Help: Flagsmith Discord https://discord.gg/hFhxNtXzgm

## 3. Flagsmith Experimentation constraints (from the docs)

| Constraint | Consequence for us |
| --- | --- |
| Results show "collecting data" until each arm has 50+ identities and 5+ conversions; SRM check needs 100+ identities | Simulations need a few hundred users |
| Winning >95% chance to beat control; losing <5%; else inconclusive | Verdict text handles all states honestly |
| Users must be identified; exposures/events join per identity | Hackpack uses a persistent anonymous UUID cookie |
| Remote evaluation only | No local-evaluation mode |
| Getting the experiment flag records the exposure immediately | Record exposure where the variant is actually displayed (client component) |
| Every variation needs a key | `plan_experiment` always sets keys; doctor checks it |
| Event names case-sensitive; unmatched events silently ignored; conversions only count after first exposure | Doctor compares names |
| SDKs buffer events (~10 s) and fail silently | Flush before exit; debug logging in dev |
| Results refresh at most once per 5 minutes | `get_results` caches and says when next refresh is allowed |
| Flag locked while running; ending freezes results permanently, can't restart | start / end are approval-gated with consequences stated |
| Each environment needs a warehouse; first Cloud event can take hours | Already enabled on both envs |
| Self-hosted: `EXPERIMENTATION_ENABLED=true`; "Flagsmith database" warehouse mode (Postgres) for evaluation; SDK events URL = API URL ending `/api/` | Track 3 support via `FLAGSMITH_API_URL` |
| Events older than 10 days or >24h in the future rejected; batches over 2 MiB rejected | Simulator uses current timestamps, small batches |
| JS/React SDK `@flagsmith/flagsmith` 12.4.0+; Node `@flagsmith/nodejs` 9.1.0+ | Versions to pin |

Docs: https://docs.flagsmith.com/experimentation/ (run-an-experiment, create-metrics,
create-an-experiment, analyse-an-experiment, statistics, self-hosting, set-up-with-a-coding-agent,
example-paypal-button).

## 4. Flagsmith API knowledge

Base: `https://api.flagsmith.com/api/v1` (Cloud). Auth header: `Authorization: Api-Key <org key>`.
Swagger: https://api.flagsmith.com/api/v1/docs

Confirmed from Flagsmith's own agent setup prompt (env-scoped, under `environments/<env key>/`):

| Purpose | Call |
| --- | --- |
| Warehouse check | `GET warehouse-connections/` (empty = no warehouse; stop) |
| Create metric | `POST experiment-metrics/` `{"name","aggregation":"occurrence","direction":"up","definition":{"version":1,"event":"<event>"}}` |
| Create experiment | `POST experiments/` `{"feature":<flag id>,"name","hypothesis","metrics":[{"metric":<id>,"expected_direction":"increase"}],"experiment_rollout":{"enabled":true,"rollout_percentage":100,"feature_state_value":{"type":"string","value":"control"},"multivariate_feature_state_values":[{"multivariate_feature_option":<variation id>,"percentage_allocation":50}]}}` — don't start yet |
| Start | `POST experiments/<id>/start/` then check status is `running` |
| Refresh results | `POST experiments/<id>/results/refresh/` (once / 5 min) |
| Read results | `GET experiments/<id>/results/` |
| Dashboard link | `https://app.flagsmith.com/project/<project id>/environment/<env key>/experiments/<id>` |

Project-scoped feature endpoints: `GET/POST projects/<id>/features/`, `GET/PUT projects/<id>/features/<id>/`
(features carry `type` STANDARD|MULTIVARIATE and `multivariate_options`).
`environments/<env key>/featurestates/` lists/patches feature states.

The Flagsmith CLI v2 equivalents (useful to reverse-engineer): `flagsmith feature create <flag> --value control --enabled`,
`flagsmith feature variant add <flag> --value <v> --key <key> --weight 0`, `flagsmith api <path>`.
"control" is reserved for the flag's own value. `--variants` on create can't set keys.

### Open API questions (resolve first, record answers in docs/API_NOTES.md)

- [ ] Exact endpoint + body to add a multivariate option **with a key** (likely `POST projects/<id>/features/<id>/mv-options/`)
- [ ] Endpoint to **end** an experiment
- [ ] How to roll the winner out to everyone after ending (set flag value / featurestate)
- [ ] Exact shape of the results response (lift, credible interval, win probability, SRM, exposures)

## 5. Verdict design

TypeScript, official MCP TypeScript SDK, stdio transport, zod schemas, published to npm as `verdict-mcp`.
Config via env: `FLAGSMITH_API_URL`, `FLAGSMITH_API_TOKEN`, `FLAGSMITH_PROJECT_ID`, `FLAGSMITH_ENVIRONMENT_KEY`.

### Tools

| Tool | Does | Changes Flagsmith? | Approval |
| --- | --- | --- | --- |
| `verdict_status` (done) | Config, key, project, features, warehouse | No | — |
| `plan_experiment` | Plain-English test → plan: flag name, variants with keys, metric (event, aggregation, direction), hypothesis, rollout, split. Returns plan + approval token | No | — |
| `create_experiment` | Creates flag, variants, metric, experiment from an approved plan; does not start | Yes | plan token |
| `get_instrumentation` | Exact SDK code for the stack: init with events, identify (incl. anonymous UUID), exposure at display, conversion, flush | No | code diff approved in client |
| `start_experiment` | Warehouse check, then start; warns flag locks | Yes | start-preview token |
| `simulate_traffic` | Sends N simulated identities through Development to smoke-test exposures/conversions (configurable rates per arm); clearly labelled simulated | Events only | — (refuse on Production unless explicit) |
| `get_results` | Refresh (respects 5 min), read results, plain-language verdict, writes `experiments/<name>.md` report | No | — |
| `diagnose_experiment` | The experiment doctor (checks below) | No | — |
| `end_and_ship` | End experiment, roll winner to everyone; states results freeze and can't restart | Yes | ship-preview token |

### Approval tokens

1. A risky tool's preview returns exact changes + a token: random, single use, expires in 10 minutes,
   bound to a hash of the exact plan.
2. Agent shows the preview; human says yes.
3. Apply call must pass the token. Missing/expired/used/hash-mismatch → refuse with a clear message.
Demo line: "the agent can't skip the human — the server enforces it, not the prompt."

### Doctor checks (pass / warn / fail + one-line fix)

- Warehouse connected for the environment
- Every variation has a key
- Experiment running; flag not in another active experiment
- Metric event name matches what the app sends (case-sensitive)
- Exposures arriving per arm; per-arm counts vs the 50-identity floor
- SRM warning / growing quarantined identities
- Self-hosted: events URL points at the right place

### Verdict report (`get_results`)

Question + hypothesis · setup (flag, variants, metric, rollout, start) · enrolment per arm + health ·
per variant: rate, lift, 95% credible interval, chance to win · one-sentence verdict
(winning / losing / inconclusive / collecting data) + what to do next.

## 6. Hackpack (companion app)

Turns a short project description into a README draft, a 90-second demo-video script and a submission blurb.
- One Next.js App Router page on Vercel, no login; one Gemini (free tier) call via a route handler, rate-limited per anonymous ID.
- Output tabs with Copy and Download buttons.
- Anonymous UUID in a first-party cookie = Flagsmith identity. `@flagsmith/flagsmith` 12.4.0+, `enableEvents: true`.

Experiment:
| Item | Value |
| --- | --- |
| Question | Does a guided input flow produce output people actually use, even though it adds steps? |
| Flag | `input_flow` (multivariate) |
| Control | `control`: one big free-text form |
| Variant | key `guided`: three short questions (what it does, who it's for, tech used) |
| Primary metric | `output_used` (occurrence, up) — fired on Copy or Download |
| Secondary | `generate_clicked` (occurrence) — reaches 5 conversions faster |
| Rollout | 100%, 50/50 |
| Hypothesis | Guided flow increases the share who copy/download output by ≥15% during the hackathon weekend |
| Exposure point | Client component rendering the input flow |

Simulated users run in **Development**; real users in **Production**. Never mix or present simulated as real.

## 7. Schedule (Lagos time) — compressed after late start

Thu 26 night (21:00–00:00)
- Confirm `verdict_status` on real account; resolve open API questions on Development
- Approval token module; `plan_experiment`; `create_experiment` end to end

Fri 27
- 08:00–12:00 `start_experiment`, `simulate_traffic`
- 12:00–17:00 `get_results` + verdict logic + Markdown report
- 17:00–22:00 Minimal Hackpack + `get_instrumentation`; use Verdict to instrument it; deploy to Vercel

Sat 28
- 08:00–11:00 `diagnose_experiment`
- 11:00–13:00 `end_and_ship` (test on a throwaway experiment)
- 13:00–17:00 Self-hosted check (Docker Compose, `EXPERIMENTATION_ENABLED=true`), npm publish, error polish
- 17:00–19:00 README
- **19:00 feature freeze**; 19:00–22:00 record draft video

Sun 29
- 08:00–09:00 Final results refresh; save report
- 09:00–12:00 Re-record / edit / upload video
- 12:00–13:00 README pass; submit to Tracks 1, 2, 3
- 13:00–15:30 buffer only (closes 15:30)

Cut order if behind: repo-URL prefill → HTTP transport → secondary metric → self-hosted polish →
`get_instrumentation` (static snippets) → Hackpack polish. Never cut: plan/create/start/results/approval tokens.

## 8. Demo video (~3 min)

| Time | Scene |
| --- | --- |
| 0:00–0:20 | Problem: A/B setup is many manual steps; mistakes fail silently; Flagsmith's MCP can't start experiments |
| 0:20–0:35 | "Verdict: run Flagsmith experiments from your agent, with a human in charge" |
| 0:35–1:20 | One sentence in Claude Code → plan → approve → flag/metric/experiment created → code diff approved → start approved (flag-lock warning) |
| 1:20–1:50 | Doctor: rename the event on purpose; `diagnose_experiment` catches it and names the fix |
| 1:50–2:30 | Results (simulated users clearly labelled, plus any real users): enrolment, lift, chance to win, verdict, report |
| 2:30–2:50 | `end_and_ship`: preview, approve, winner rolled out |
| 2:50–3:00 | Works on Cloud and self-hosted; `npx verdict-mcp`; repo link |

## 9. Submission checklist

- [ ] Public repo, license, clean history, no secrets
- [ ] README: problem, demo GIF, install for Claude Code + Cursor, tools, approval model, self-hosting, Hackpack + experiment, per-track section
- [ ] Experiment report committed
- [ ] Demo video uploaded, link tested logged out
- [ ] Hackpack live URL works
- [ ] npm package installs on a fresh machine
- [ ] Submitted to Tracks 1, 2, 3

## 10. Risks

| Risk | Fallback |
| --- | --- |
| Low real traffic | Simulated users (allowed), labelled; real users are a bonus |
| Missing/undocumented endpoint | Swagger, Discord, or `flagsmith api` passthrough |
| Experimentation beta bugs | Log request/response; note in README |
| Power/internet outage | Commit + push hourly; Sunday buffer |
| Scope creep | Follow the cut order |
