# Demo run: flagsmith-experiment

## Measured agent run (the one in the demo video)

An agent ran the skill itself: **Claude Code (desktop) with Claude Opus 5.5, medium effort**, in a clean folder holding only
this skill and Flagsmith CLI v2.0.0 (logged in with `flagsmith login`, no API key in files). It ran on Flagsmith Cloud,
Development environment, on 28 Nov 2026. Prompt: test whether "Start free trial" beats "Sign up" on a pricing button
(flag `pricing_cta`, variant key `free_trial`, event `pricing_cta_clicked`).

What it did, stopping for the human three times: preflight → **create** (after "yes": flag, keyed variant, metric 1874,
experiment 1825) → **start** (after "yes") → 200 simulated users → `results.sh`: **INCONCLUSIVE** (+44.8%, 89.8% chance
to win) → the human asked for 400 more users → **WINNING: free_trial beats control** (25.3% vs 15.3%, +66.1%, 95% interval
+11% to +121%, 99.1% chance to win) → **ship** (after "yes": `complete` with the variant) → `flagsmith eval` confirms a
new visitor gets `free_trial`. Traffic is simulated; the verdict proves the workflow, not real user behaviour.

**Token count, measured from the Claude Code session transcript (first prompt to ship confirmation):**

| | Tokens |
| --- | ---: |
| New tokens (uncached input + cache writes + output) | **41,176** |
| of which output written by the agent | 7,331 |
| Model calls | 23 |
| Cache reads (context re-read each step) | 1,648,092 |
| Claude Code's own context before the skill loaded | 65,265 |

The skill's own share is small: `SKILL.md` is about 1,300 tokens, and every command's output is trimmed with `--jq` to a
line or two (the scripted run below totals about 160 tokens of command output). Most of the 41k is the agent harness's
per-step overhead. Turns after the ship (the human asked for a written report) are excluded.

## Scripted run (every command, in order)


Every command from `SKILL.md`, run in order against Flagsmith Cloud (Development environment) on **28 Nov 2026**
with Flagsmith CLI **v2.0.0**, on a fresh flag `skill_demo_banner`. The approval stops (steps 1, 4, 6) were
answered "yes" by the operator. Traffic is **simulated** (200 users, target rates control 15%, bold 40%), so the
verdict proves the pipeline works; it says nothing about real users.

Wall time: about 3 minutes (including a 70 s wait for event ingestion before reading results).

**Token count ≈ 1,450** for the whole job: `SKILL.md` loaded once (~1,290) plus every command's output (~160),
estimated as characters ÷ 4. `--jq` keeps each step's output to a line or two.

### 0 preflight: version
```
$ flagsmith --version
flagsmith version v2.0.0
```
_~6 tokens_

### 0 preflight: environments
```
$ flagsmith environment list -p 55468 --jq .[] | {name, api_key}
{"api_key":"UYsn2KiGyBQ4o8Mmxquxwc","name":"Development"}
{"api_key":"JfwqSKZAUJXxDT37ACGNSB","name":"Production"}
```
_~29 tokens_

### 0 preflight: warehouse
```
$ flagsmith api api/v1/environments/UYsn2KiGyBQ4o8Mmxquxwc/warehouse-connections/ --jq .[] | {status, total_events_received}
{"status":"pending_connection","total_events_received":644}
```
_~15 tokens_

### 2 create flag
```
$ flagsmith feature create skill_demo_banner --value control --enabled -p 55468 --jq .id
308378
✓ Created feature skill_demo_banner (308378)
```
_~14 tokens_

### 2 add keyed variant
```
$ flagsmith feature variant add skill_demo_banner --value bold --key bold --weight 0 -p 55468
✓ Added variant bold (38760) to skill_demo_banner
```
_~13 tokens_

### 2 verify keys
```
$ flagsmith feature get skill_demo_banner -p 55468 --jq .variants[0].id
38760
```
_~2 tokens_

### 2 create metric
```
$ flagsmith api api/v1/environments/UYsn2KiGyBQ4o8Mmxquxwc/experiment-metrics/ -X POST --input - --jq .id
1801
```
_~1 tokens_

### 2 create experiment
```
$ flagsmith api api/v1/environments/UYsn2KiGyBQ4o8Mmxquxwc/experiments/ -X POST --input - --jq .id
1756
```
_~1 tokens_

### 4 start
```
$ flagsmith api api/v1/environments/UYsn2KiGyBQ4o8Mmxquxwc/experiments/1756/start/ -X POST --jq {status}
{"status":"running"}
```
_~5 tokens_

### 4 a visitor gets an arm
```
$ flagsmith eval skill_demo_banner --identity check-1 -e UYsn2KiGyBQ4o8Mmxquxwc --jq {value, variant}
{"value":"bold","variant":"bold"}
```
_~9 tokens_

### 5 simulate 200 users
```
$ scripts/simulate.sh UYsn2KiGyBQ4o8Mmxquxwc skill_demo_banner 1756 skill_banner_clicked 200 0.15 bold=0.40
SIMULATED run 037d, skill_demo_banner: bold n=92 conv=43; control n=108 conv=10; events accepted=253/253
```
_~26 tokens_

### 5 results
```
$ scripts/results.sh UYsn2KiGyBQ4o8Mmxquxwc 1756
as_of=2026-11-28T18:09:56.795764Z
bold: n=92 conv=43 rate=46.7%
control: n=108 conv=10 rate=9.3%
bold: lift=404.8% ci=[86%, 724%] chance_to_win=99.4%
srm_p=n/a
verdict: WINNING: bold beats control
```
_~47 tokens_

### 6 ship bold
```
$ bash -c echo '{"rollout_decision":"variant","rollout_variant":38760}' | flagsmith api api/v1/environments/UYsn2KiGyBQ4o8Mmxquxwc/experiments/1756/complete/ -X POST --input - --jq '{status, rollout_decision}'
{"rollout_decision":"variant","status":"completed"}
```
_~13 tokens_

### 6 confirm
```
$ flagsmith eval skill_demo_banner --identity new-visitor -e UYsn2KiGyBQ4o8Mmxquxwc --jq .value
bold
```
_~1 tokens_

## Totals

- SKILL.md loaded once: 5174 chars (~1293 tokens)
- Command output across the run: 645 chars (~161 tokens)
- **Total ≈ 1454 tokens** (estimate: characters ÷ 4)
