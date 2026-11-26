# Verdict

Run Flagsmith experiments from your AI agent, from hypothesis to verdict, with a human approving every change that matters.

> Built for the WeMakeDevs x Flagsmith "Toggle Wars" hackathon (Nov 26–29, 2026).

## Repo layout

- `packages/verdict` — the Verdict MCP server
- `apps/hackpack` — demo app Verdict runs a real experiment on (coming soon)

## Quick start (development)

```bash
npm install
npm run build
cp .env.example .env   # then fill in your Flagsmith details
```

Add it to Claude Code:

```bash
claude mcp add verdict -- node --env-file=/absolute/path/to/.env /absolute/path/to/packages/verdict/build/index.js
```

Then ask Claude: "Check my Verdict status."
