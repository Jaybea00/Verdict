# Paste this into Claude Code to start a session

Read CLAUDE.md and docs/PLAN.md. We're building Verdict for the Toggle Wars hackathon; submissions
close Sunday 29 Nov 15:30 Lagos time. First: run `npm run build`, then call the verdict_status tool
(or run the same Flagsmith calls directly) against my real account using .env, and record the actual
response shapes in docs/API_NOTES.md. Then resolve the "Open API questions" in PLAN.md section 4
by inspecting https://api.flagsmith.com/api/v1/docs and making safe calls on the Development
environment only. Show me exact errors if anything fails. After that, build the approval-token
module and plan_experiment + create_experiment. Commit after each working step.
