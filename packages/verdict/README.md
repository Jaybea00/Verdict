# verdict-flagsmith-mcp

**Run Flagsmith experiments from your AI agent, from hypothesis to shipped winner, with a human approving every change that matters.**

An MCP server for Claude Code, Cursor or any MCP client. Describe a test in one sentence; the agent plans it, creates it in Flagsmith, writes the SDK code, starts it, reads the results in plain language and rolls out the winner. Creating, starting and shipping each stop for your "yes", and the **server** enforces it: a single-use, 10-minute approval token bound to a hash of the exact changes.

Full docs, the demo app and the design: **https://github.com/Jaybea00/Verdict**

## Install

Needs Node 20.6+ and a Flagsmith **organisation API key** (Organisation Settings → API Keys).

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

Then ask: *"Check my Verdict status."*

## Tools

| Tool | Does | Changes Flagsmith? |
| --- | --- | --- |
| `verdict_status` | API key, project, environment, flags, warehouse receiving events | No |
| `plan_experiment` | Test idea → exact plan (flag, keyed variants, metric events, split), diffed against live Flagsmith; returns preview + token | No |
| `create_experiment` | Creates flag, keyed variations, metrics, experiment (not started) | 🔒 Yes |
| `get_instrumentation` | Exact SDK code (Next.js / JS) from the experiment's real flag and event names | No |
| `start_experiment` | Preview (flag locks while running) → start → confirm running | 🔒 Yes |
| `simulate_traffic` | Simulated users exactly as the JS SDK sends them; labelled; refuses production | Events only |
| `get_results` | Verdict (winning / losing / inconclusive / collecting), per-arm numbers, Markdown report | No |
| `diagnose_experiment` | The experiment doctor: keys, event-name mismatches, exposures per arm, sample ratio, warehouse | No |
| `end_and_ship` | Verdict + what everyone gets → end and roll out a variant, keep control, or disable | 🔒 Yes |

Every tool accepts an optional `environment_key`; approval tokens are bound to the environment they were issued for.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `FLAGSMITH_API_TOKEN` | yes | Organisation API key (never logged) |
| `FLAGSMITH_PROJECT_ID` | yes | Number in the dashboard URL `/project/<id>/` |
| `FLAGSMITH_ENVIRONMENT_KEY` | yes | Default environment (use Development) |
| `FLAGSMITH_API_URL` | no | Default `https://api.flagsmith.com/api/v1`; self-hosted e.g. `http://localhost:8000/api/v1` |
| `FLAGSMITH_SDK_URL`, `FLAGSMITH_EVENTS_URL` | no | Derived from the API URL; override if needed |
| `VERDICT_REPORT_DIR` | no | Where reports are written (default `./experiments`) |

Works with Flagsmith Cloud and self-hosted Flagsmith (verified with 2.295.2).

## License

MIT
