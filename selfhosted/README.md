# Verdict on self-hosted Flagsmith

Verdict runs the whole experiment lifecycle against open-source, self-hosted Flagsmith with no code changes: only the API URL differs. Verified on **28 Nov 2026** with Flagsmith **2.295.2** (Docker, `docker.flagsmith.com/flagsmith/flagsmith:latest`).

## Run it (about 5 minutes)

1. Start Flagsmith with experimentation on (this compose file is Flagsmith's official one; `EXPERIMENTATION_ENABLED` is already `true`):

   ```bash
   docker compose -f selfhosted/docker-compose.yml up -d
   ```

2. Open http://localhost:8000, click **Get Started**, create the admin account, an organisation and a project (Development and Production environments are created for you).
3. In **Development → Environment Settings → Warehouse**, choose **Flagsmith database** and click **Enable**. Events are then stored in the same Postgres (fine for trying it out; Flagsmith recommends a dedicated warehouse for production).
4. Create an organisation API key in **Organisation Settings → API Keys**.
5. Point Verdict at it with a separate env file (gitignored by the repo's `.env.*` rule):

   ```bash
   FLAGSMITH_API_URL=http://localhost:8000/api/v1
   FLAGSMITH_API_TOKEN=<your local organisation API key>
   FLAGSMITH_PROJECT_ID=<project id, e.g. 1>
   FLAGSMITH_ENVIRONMENT_KEY=<Development environment key>
   ```

   ```bash
   claude mcp add verdict-local -- node --env-file=/absolute/path/to/.env.selfhosted /absolute/path/to/packages/verdict/build/index.js
   ```

The SDK and events URLs follow from `FLAGSMITH_API_URL` automatically: flags from `http://localhost:8000/api/v1/`, events to `http://localhost:8000/api/v1/events` (in the JS SDK: `eventProcessorConfig: { eventsApiUrl: "http://localhost:8000/api/" }`).

## What was verified

One run of every tool against the local instance, through a real MCP client:

| Step | Result |
| --- | --- |
| `verdict_status` | Self-hosted detected; warehouse "Flagsmith database", status `connected` |
| `plan_experiment` → `create_experiment` | Flag `checkout_button`, variation `green` (with key), metric `checkout_clicked`, experiment created, approval token required |
| `get_instrumentation` | JS SDK code generated from the real flag and event names |
| `start_experiment` (preview → approve) | Running |
| `simulate_traffic`, 300 **simulated** users | 375 events, all accepted (HTTP 202) by the local events API |
| `get_results` | control 151 users / 31 converted (20.5%); green 149 / 44 (29.5%); +43.8% lift, 93.2% chance to win → **inconclusive** (simulated users) |
| `diagnose_experiment` | Healthy: keys, event names, exposures 151 / 149, sample ratio p = 0.91, events URL shown |
| `end_and_ship` (preview → approve) | Ended, `green` rolled out; a new visitor gets `checkout_button = "green"` |

Every step took under 4 seconds locally. One fix came out of this run: dashboard links now point at the self-hosted host instead of app.flagsmith.com.

Stop it with `docker compose -f selfhosted/docker-compose.yml down` (add `-v` to delete the data).
