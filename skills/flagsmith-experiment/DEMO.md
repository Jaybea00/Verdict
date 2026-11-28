# Demo run: flagsmith-experiment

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
