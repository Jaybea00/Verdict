# Verdict

**Run Flagsmith experiments from your AI agent, from hypothesis to shipped winner, with a human approving every change that matters.**

Verdict is an MCP server. Plug it into Claude Code, Cursor or any MCP client, describe a test in one sentence, and the agent plans it, creates it in Flagsmith, writes the SDK code, starts it, reads the results in plain language, and rolls out the winner. Every step that changes Flagsmith stops for your "yes", and the **server** enforces it, not the prompt.

> Built for the WeMakeDevs x Flagsmith **Toggle Wars** hackathon (26–29 Nov 2026). Entered in Track 1 (with Hackpack, below), Track 2, Track 3 and Track 4 (with the CLI skill, below).

- **Live demo app:** https://verdict-pi-brown.vercel.app (Hackpack, running a real A/B test in Flagsmith Production)
- **Demo video (2:29):** https://youtu.be/gHQmPemsxWQ

---

## The problem

Flagsmith's own guide to setting up an experiment with a coding agent notes that its MCP server can't start experiments, so the lifecycle runs through the CLI and raw API calls. And A/B tests fail **silently**:

- a variation without a **key** is never counted
- an event sent as `Output_Used` never counts towards a metric on `output_used` (names are case-sensitive)
- a flag read in the wrong place records exposures for people who never saw the change
- a broken split quietly skews every number

You find out days later, when the results are empty or wrong.

## What Verdict does

```
plan_experiment ─▶ create_experiment ─▶ get_instrumentation ─▶ start_experiment
   (preview)         🔒 approval           (code diff)           🔒 approval
                                                                      │
 end_and_ship ◀──── get_results ◀──── diagnose_experiment ◀──── users arrive
  🔒 approval        (verdict)           (the doctor)        (real, or simulate_traffic)
```

| Tool | What it does | Changes Flagsmith? |
| --- | --- | --- |
| `verdict_status` | Checks the API key, project, environment, flags and whether the warehouse is receiving events | No |
| `plan_experiment` | Turns a test idea into an exact plan (flag, keyed variants, metric events, split), diffs it against live Flagsmith, blocks known mistakes, returns a preview + approval token | No |
| `create_experiment` | Creates the flag, keyed variations, metrics and experiment from the approved plan. Doesn't start it | 🔒 Yes |
| `get_instrumentation` | Generates the exact SDK code (Next.js or plain JS) from the experiment's real flag, values and event names: identity, `enableEvents`, exposure where the variant renders, conversions, flush on page hide | No |
| `start_experiment` | Previews what starts (and that the flag locks), then starts it and confirms it's running | 🔒 Yes |
| `simulate_traffic` | Sends simulated users through a running experiment exactly the way the JS SDK does (identify → `$flag_exposure` → metric events). Tagged as simulated; refuses production | Events only |
| `get_results` | Refreshes (respecting Flagsmith's 5-minute limit), then gives a one-line verdict (winning / losing / inconclusive / collecting data), per-arm numbers, a next step, and a Markdown report | No |
| `diagnose_experiment` | **The experiment doctor**: warehouse, status, variation keys, competing experiments, metric event names vs what the app actually sends (case and near-miss spellings), exposures per arm, sample ratio mismatch, excluded identities. Each finding has a one-line fix | No |
| `end_and_ship` | Shows the current verdict and what everyone will get, then ends the experiment and rolls out a variant, keeps control, or disables the flag, and checks what a new visitor now gets | 🔒 Yes |

Every tool takes an optional `environment_key`, so the same agent can work in Development and Production.

## The approval model

The agent can't skip the human. The server enforces it, not the prompt.

1. **Preview.** Every tool marked 🔒 is called first without a token. It changes nothing and returns exactly what will happen, plus an approval token.
2. **Human says yes.** The agent shows you the preview.
3. **Apply.** The agent calls again with the token. The server checks it before touching Flagsmith.

A token is random, **single use**, **expires after 10 minutes**, and is bound to a SHA-256 hash of the exact environment + plan + list of changes. Just before applying, Verdict recomputes that list from live Flagsmith. The server refuses, and changes nothing, if the token is:

| Problem | Refused because |
| --- | --- |
| missing | the agent tried to skip the preview |
| made up, or from before a restart | only tokens this server issued count |
| already used | one approval = one action |
| older than 10 minutes | approvals go stale |
| issued for another action, decision or environment | a "create" approval can't start or ship; a Development approval can't touch Production |
| not matching the plan | the plan was edited after approval, or Flagsmith changed in between |

Code: [`packages/verdict/src/approval.ts`](packages/verdict/src/approval.ts).

## Quick start

Needs Node 20.6+ and a Flagsmith **organisation API key** (Organisation Settings → API Keys).
Published on npm as [`verdict-flagsmith-mcp`](https://www.npmjs.com/package/verdict-flagsmith-mcp).

**Claude Code:**

```bash
claude mcp add verdict \
  -e FLAGSMITH_API_TOKEN=<organisation API key> \
  -e FLAGSMITH_PROJECT_ID=<project id> \
  -e FLAGSMITH_ENVIRONMENT_KEY=<development environment key> \
  -- npx -y verdict-flagsmith-mcp
```

**Cursor** (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "verdict": {
      "command": "npx",
      "args": ["-y", "verdict-flagsmith-mcp"],
      "env": {
        "FLAGSMITH_API_TOKEN": "<organisation API key>",
        "FLAGSMITH_PROJECT_ID": "<project id>",
        "FLAGSMITH_ENVIRONMENT_KEY": "<development environment key>"
      }
    }
  }
}
```

**From source** (to hack on it):

```bash
git clone https://github.com/Jaybea00/Verdict.git && cd Verdict
npm install && npm run build
cp .env.example .env     # fill in your key, project id and environment key
claude mcp add verdict -- node --env-file=/absolute/path/to/Verdict/.env /absolute/path/to/Verdict/packages/verdict/build/index.js
```

Then try:

> "Check my Verdict status."
>
> "Test whether a three-question form beats one free-text box on my landing page. Count it as a win when people copy the output."

### Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `FLAGSMITH_API_TOKEN` | yes | Organisation API key. Never logged or printed |
| `FLAGSMITH_PROJECT_ID` | yes | The number in the dashboard URL `/project/<id>/` |
| `FLAGSMITH_ENVIRONMENT_KEY` | yes | Default environment (use Development). Tools can override it per call |
| `FLAGSMITH_API_URL` | no | Default `https://api.flagsmith.com/api/v1`. Self-hosted: e.g. `http://localhost:8000/api/v1` |
| `FLAGSMITH_SDK_URL` | no | Flag evaluation API. Cloud default: the Edge API; self-hosted default: `FLAGSMITH_API_URL` |
| `FLAGSMITH_EVENTS_URL` | no | Events API base. Cloud default `https://events.api.flagsmith.com/`; self-hosted default: the API URL ending in `/api/` |
| `VERDICT_REPORT_DIR` | no | Where `get_results` writes reports. Default `./experiments` |

### Self-hosted Flagsmith

Verdict works against open-source, self-hosted Flagsmith with no code changes: point `FLAGSMITH_API_URL` at it and the SDK and events URLs follow automatically. **Verified end to end on 28 Nov 2026 with Flagsmith 2.295.2 in Docker**: every tool, from plan to ship, including simulated users through the local events API.

```bash
docker compose -f selfhosted/docker-compose.yml up -d    # Flagsmith on http://localhost:8000, experimentation on
```

Setup steps and the full verified run: [`selfhosted/README.md`](selfhosted/README.md).

## Hackpack: the real experiment (Track 1)

**[Hackpack](https://verdict-pi-brown.vercel.app)** turns a short project description into a README, a 90-second demo-video script and a submission blurb (written by Google Gemini). It exists so Verdict has a real app to test something real on.

**The question:** does a guided input flow produce output people actually use, even though it adds steps?

| | Control (`control`) | Guided (`guided`) |
| --- | --- | --- |
| Input | One free-text box | Three short questions: what it does, who it's for, what it's built with |
| Share of visitors | 50% | 50% |

| Event | Fired when | Role |
| --- | --- | --- |
| `$flag_exposure` | The input form renders (`useExperiment("input_flow")`) | Who saw which version |
| `output_used` | Copy or Download is clicked | **Primary metric** |
| `generate_clicked` | Generate is clicked | Secondary: fires early, gets to significance faster |

**Hypothesis:** the guided flow increases the share of visitors who copy or download their kit by at least 15%.

Each visitor gets a random anonymous ID in a first-party cookie (`hp_uid`), which is their Flagsmith identity. No text is sent to Flagsmith. The Flagsmith code in Hackpack ([`providers.tsx`](apps/hackpack/app/providers.tsx), [`anonymous-id.ts`](apps/hackpack/lib/anonymous-id.ts), [`input-flow-experiment.tsx`](apps/hackpack/app/components/input-flow-experiment.tsx)) came from Verdict's `get_instrumentation`. The experiment itself was planned, created and started through Verdict, with each step approved.

### Two experiments, never mixed

| | Development, experiment 788 | Production, experiment 1730 |
| --- | --- | --- |
| Traffic | **Simulated users** (`simulate_traffic`), labelled as such | **Real visitors** to the live site only |
| Started | 26 Nov 2026 | 28 Nov 2026, 17:40 Lagos time |
| Purpose | Prove the pipeline end to end with enough data to reach a verdict | The real test |

With simulated users, we choose the conversion rates, so their "result" shows the pipeline works and is **not** evidence about real behaviour. The real experiment runs on Production only and is reported separately.

### Results

**AI-agent users (Development, experiment 788): inconclusive.** Control 12/58 used their kit (20.7%), guided 10/66 (15.2%): guided −26.8%, 95% interval −83% to +29%, 17.5% chance to win. Flagsmith's dashboard shows control ahead with 82% probability; Verdict only calls a winner above 95%. The agents' own reasons gave the real lesson: 95 of 109 kits were rejected because the AI-written kit invented details about the project. Hackpack's bottleneck is output accuracy, not the input form. How the agent users work: [`experiments/agent-users/`](experiments/agent-users/README.md). Full report: [`experiments/hackpack-input-flow-788.md`](experiments/hackpack-input-flow-788.md).

**Real users (Production, experiment 1730): collecting data.** One real visitor by the deadline (29 Nov); it keeps running. Report: [`experiments/hackpack-input-flow-1730.md`](experiments/hackpack-input-flow-1730.md).

| Experiment 788 in Flagsmith | Results table |
| --- | --- |
| ![Experiment 788 summary in Flagsmith](docs/screenshots/1-track1-exp788-agent-users-summary.jpg) | ![Experiment 788 results table in Flagsmith](docs/screenshots/2-track1-exp788-agent-users-results.jpg) |

| Production experiment 1730 (real users) | Track 4 agent run, experiment 1825 |
| --- | --- |
| ![Production experiment 1730 in Flagsmith](docs/screenshots/3-track1-exp1730-production-real-users.jpg) | ![Experiment 1825: free_trial winner shipped](docs/screenshots/extra-track4-exp1825-winner-shipped.jpg) |

## Built for each track

- **Track 1, Test Something Real.** Hackpack runs a real A/B test in Flagsmith Production on two input flows, with a metric that fires early in a visit (`generate_clicked`) next to the outcome that matters (`output_used`). Simulated traffic is kept in a separate environment and labelled.
- **Track 2, AI Agents and Feature Flags.** Verdict lets an agent set up experiments from a prompt and roll out the winner after human approval. The interesting part is where it stops: three server-enforced gates (create, start, ship), and a doctor that explains silent failures instead of leaving them silent.
- **Track 4, Flagsmith Agent Skills.** [`skills/flagsmith-experiment`](skills/flagsmith-experiment/SKILL.md) is an Agent Skill that takes an agent through "prove it works" with the **Flagsmith CLI v2** alone: create a flag with keyed variants, a metric and an experiment, start it, send labelled test traffic, read a one-line verdict, and roll the winner out, stopping for a human "yes" before each change. Every command uses `--jq`. Tested with Claude Code (Opus 5.5): a full run from prompt to shipped winner took **41,176 new tokens** (7,331 output) over 23 model calls; `SKILL.md` itself is about 1,300 tokens ([DEMO.md](skills/flagsmith-experiment/DEMO.md)).
- **Track 3, Build on Open Source Flagsmith.** Verdict runs the full experiment lifecycle against self-hosted Flagsmith (verified with 2.295.2 in Docker), and the repo ships a one-command setup ([`selfhosted/`](selfhosted/)) so anyone can try agent-driven experiments on their own Flagsmith in about five minutes.

## Repo layout

```
packages/verdict/     the MCP server
  src/approval.ts       approval tokens
  src/plan.ts           plan schema + diff against live Flagsmith
  src/verdict.ts        verdict wording + Markdown report
  src/doctor.ts         event-name matching + sample-ratio test
  src/flagsmith.ts      typed Admin API client
  src/tools/            one file per tool
apps/hackpack/        the Next.js demo app (Next 16, React 19, @flagsmith/flagsmith 12.6)
selfhosted/           one-command self-hosted Flagsmith + the verified run
skills/flagsmith-experiment/   Agent Skill (Flagsmith CLI): SKILL.md, reference.md, scripts/, DEMO.md
docs/API_NOTES.md     every Flagsmith endpoint Verdict uses, with real response shapes
docs/PLAN.md          design and schedule
```

## Development

```bash
npm run build                               # builds Verdict and Hackpack
npm run dev --workspace hackpack            # Hackpack on http://localhost:3000
cd packages/verdict && npm run inspect      # MCP Inspector against .env
```

Hackpack's own settings are in [`apps/hackpack/.env.example`](apps/hackpack/.env.example).

## License

MIT. See [LICENSE](LICENSE).
