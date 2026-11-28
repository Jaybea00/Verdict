# Demo video script — 3:00

Brief from the organisers: **show the problem, what you built, and how Flagsmith fits in.** One video covers all four tracks.
About 420 spoken words at a calm pace. Narration is in quotes; **[screen]** says what to show. Times are targets, not limits.

---

## 0:00–0:20 · The problem

**[screen]** Flagsmith's "set up an experiment with a coding agent" docs page, then a blank Flagsmith experiments list.

"A/B tests are how teams find out what actually works. But setting one up in Flagsmith is a dozen careful steps, and the mistakes are silent. Forget a variant key, or send `Output_Used` instead of `output_used`, and nothing gets counted. Nobody warns you. And Flagsmith's own MCP server can't start experiments."

## 0:20–0:35 · What I built

**[screen]** README diagram: You → AI assistant → Verdict / Skill + CLI → Flagsmith → Hackpack.

"So I built one project with four parts. Verdict, an AI tool that runs the whole experiment for you. A skill that teaches any agent the same job with the Flagsmith CLI. Proof it works on self-hosted Flagsmith. And Hackpack, a real app running a real test."

## 0:35–1:20 · Track 2: Verdict (the main demo)

**[screen]** Claude Code with Verdict installed (`npx verdict-flagsmith-mcp`). Type the prompt.

"I give Claude one sentence: *test whether a bold banner gets more clicks than the current one.*"

**[screen]** `plan_experiment` preview: flag, keyed variant, metric event, 50/50, approval token.

"Verdict checks the plan against my real Flagsmith project and shows exactly what it will create. Nothing has changed yet."

**[screen]** Say "yes" → `create_experiment` creates flag, variant, metric, experiment.

"I approve, and it builds everything in Flagsmith: the flag, a variant with its key, the metric and the experiment."

**[screen]** Ask it to change the split after approval → **🛑 Refused**.

"And here's the important part. If the agent tries to apply anything I didn't approve, or reuse an old approval, the server refuses. It's not a prompt asking the AI to behave. The server enforces it."

**[screen]** `start_experiment` preview ("flag locks while running") → approve → running.

## 1:20–1:40 · The experiment doctor

**[screen]** `diagnose_experiment` on the prepared experiment with the wrong-case event → ❌ near-miss + fix line.

"Now the silent failures. My app is sending `Signup_Clicked`, but the metric expects `signup_clicked`. In Flagsmith that's just zero conversions. Verdict's doctor catches it, says exactly which name arrives, and how to fix it."

## 1:40–2:15 · Track 1: Hackpack, a real test

**[screen]** https://verdict-pi-brown.vercel.app in two browser windows: the free-text box vs the three questions.

"This is Hackpack. It writes your hackathon README, demo script and blurb. Flagsmith decides which form each visitor sees: one big box, or three guided questions. We count who copies or downloads the result."

**[screen]** Flagsmith dashboard, Production experiment 1730.

"The real experiment runs in Production with real visitors only. *(Say the honest number, e.g.: it's collecting data with N real users.)*"

**[screen]** `get_results` on Development 788: the "AI-AGENT USERS" banner, per-arm table, verdict line.

"To get a verdict this weekend, I also ran AI-agent users in a separate environment. Each agent is a hackathon participant with its own project. It fills in whichever form Flagsmith gives it, gets a real kit, and only counts a success if the kit is accurate and saves it real work. They're labelled as agents, never mixed with humans. *(Read the verdict line.)*"

**[screen]** `end_and_ship` preview: current verdict, "everyone gets X", "ending is permanent".

"When it's time, Verdict ends the test and rolls the winner out to everyone, after my yes."

## 2:15–2:35 · Track 3: self-hosted Flagsmith

**[screen]** Terminal: `docker compose -f selfhosted/docker-compose.yml up -d`, then `verdict_status` showing "Self-hosted", then the localhost Flagsmith dashboard.

"Everything also runs on open-source Flagsmith on my own laptop. One command starts it, and the same tools run the full experiment with no code changes. The repo includes the setup, so anyone can try it in five minutes."

## 2:35–2:52 · Track 4: the agent skill

**[screen]** `skills/flagsmith-experiment/SKILL.md`, then `DEMO.md` showing `--jq` commands and the token total.

"For Track 4, the same job is an Agent Skill using only the Flagsmith CLI. It plans, creates, starts, measures and ships, and it stops for my yes before every change. Every command uses `--jq`, so a whole run costs about 1,450 tokens."

## 2:52–3:00 · Close

**[screen]** README top: npm badge or install command, repo URL.

"Verdict. Your agent runs the experiment, and you make the call. `npx verdict-flagsmith-mcp`, and it's all on GitHub."

---

## Before recording (prep checklist)

- [ ] Claude Code with Verdict from npm:
      `claude mcp add verdict -e FLAGSMITH_API_TOKEN=… -e FLAGSMITH_PROJECT_ID=55468 -e FLAGSMITH_ENVIRONMENT_KEY=UYsn2KiGyBQ4o8Mmxquxwc -- npx -y verdict-flagsmith-mcp`
- [ ] **Fresh flag name** for the on-camera create (e.g. `promo_banner`). `input_flow` already exists.
- [ ] **Doctor scene:** a Development experiment whose metric is `signup_clicked`, plus one event sent as `Signup_Clicked`
      (e.g. via `flagsmith api v1/events --sdk …`). Use a fresh flag and event so 788 stays clean.
- [ ] Docker Desktop running, and self-hosted Flagsmith up (`docker compose -f selfhosted/docker-compose.yml up -d`).
- [ ] Browser tabs: live Hackpack (control and guided: use two browser profiles), Flagsmith dashboard on experiment 1730, the README.
- [ ] Run `get_results` on 788 and 1730 right before recording and note the real-user count for the honest line.
- [ ] Hide API keys: never show `.env`, and close terminals that printed config.
- [ ] Record at 1080p, then trim pauses. Speed up the waiting parts rather than cutting them.
