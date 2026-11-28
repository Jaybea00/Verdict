# AI-agent users for Hackpack's A/B test

**Hackpack is built for humans**: people entering a hackathon describe their project and get a README draft, a 90-second demo-video script and a submission blurb. Real visitors to https://verdict-pi-brown.vercel.app are in the **Production** experiment (1730), and only real humans go there.

A real experiment needs traffic, and a hackathon weekend doesn't bring much. So we also ran **AI-agent users** in the **Development** environment (experiment 788), with the organisers' go-ahead that A/B test users can be AI agent runs. Each one is reported as an AI agent, never as a human.

## How one agent run works

1. **Its own identity.** Flagsmith assigns the variant, exactly as for a human visitor. The script never chooses the arm.
2. **A persona.** Gemini invents a hackathon participant: their project, audience, stack and writing style (terse, rambling, non-native English…).
3. **It uses the form it was shown.** Control gets one free-text box; guided gets three questions. Both are told the same thing: *you're in a hurry near the deadline; type what comes to mind first.*
4. **Real output.** It submits through Hackpack's real `/api/generate`, so it gets the same Gemini-written kit a human would.
5. **An honest verdict, fixed in advance and the same for both arms.** In character, the agent lists anything wrong or invented in the kit and scores specificity and time saved (1–5). It counts as **used** (`output_used`) only if there are **no inaccuracies, specificity ≥ 4 and time saved ≥ 4**.
6. **Events like the SDK's.** `$flag_exposure` when the form is shown, `generate_clicked` on submit, `output_used` only on a genuine yes. All are tagged `user_type: ai_agent`.

Nothing is a random number: every success comes from an agent's actual judgement of an actual output.

## Transparency

- `run.mjs`: the full runner. It refuses any environment whose name looks like production.
- `runs/*.jsonl`: one line per agent: persona, assigned variant, exactly what it typed, whether the kit came from Gemini or the template, and its verdict with reasons.
- **Pilot note:** the first pilot of 6 agents (`agents-2026-11-28-0b1a`) used a lenient rule ("would you use it?", all said yes) before we fixed the strict rule above. Their events are in experiment 788 and can't be removed, so they are counted and disclosed here. Experiment 788 also holds 4 developer test visits from building Hackpack.

## Reading the result

The agent result shows how **AI agents playing hackathon participants** respond to each form. It's a fast, honest signal, not proof of what humans will do. The human answer comes from the Production experiment.
