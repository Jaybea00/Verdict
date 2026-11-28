---
name: flagsmith-experiment
description: Prove a change works with a Flagsmith A/B experiment, end to end with the Flagsmith CLI - create a multivariate flag with keyed variants, a metric and an experiment, start it, optionally send labelled test traffic, read the verdict, and roll the winner out to everyone. Stops for human approval before every change to Flagsmith. Use when asked to A/B test, experiment on, or "prove" a feature with Flagsmith.
---

# Flagsmith experiment: plan → create → start → measure → ship

Uses Flagsmith CLI v2 (`flagsmith --version` ≥ 2.0). Experimentation endpoints go through `flagsmith api`.
Keep output small: every command below uses `--jq` to return only the fields you need. Never print or echo API keys.

## 0. Preflight (read-only)

```bash
flagsmith --version || npm i -g @flagsmith/cli   # or: brew install Flagsmith/tap/flagsmith
flagsmith project list --jq '.[] | {id, name}'                 # needs `flagsmith login` or FLAGSMITH_API_KEY
flagsmith environment list -p <project> --jq '.[] | {name, api_key}'
flagsmith api api/v1/environments/<env>/warehouse-connections/ --jq '.[] | {status, total_events_received}'
```

An empty warehouse list = no experiments possible: tell the user to enable one (Environment Settings → Warehouse) and stop.
A `pending_connection` status with events received is fine. Self-hosted: add `--api-url <host>` and use the Flagsmith database warehouse.

## 1. Plan, then STOP for approval

Agree with the user, in one short message: question, hypothesis, flag name (lower case), control value `control`,
variant key(s) (= values), the **exact** metric event name the app will send (case-sensitive), split (default 50/50).
Show the exact changes below as a numbered list. **Do not run step 2 until the user says yes.**

## 2. Create (after "yes")

```bash
flagsmith feature create <flag> --value control --enabled -p <project> --jq '{id}'
flagsmith feature variant add <flag> --value <v> --key <v> --weight 0 -p <project>   # repeat per variant; --key is mandatory
flagsmith feature get <flag> -p <project> --jq '{id, variants: [.variants[] | {id, key}]}'   # every variant MUST show a key
```

Metric and experiment (bodies: `reference.md`; pipe JSON with `--input -`):

```bash
echo '<metric json>' | flagsmith api api/v1/environments/<env>/experiment-metrics/ -X POST --input - --jq '{id}'
echo '<experiment json>' | flagsmith api api/v1/environments/<env>/experiments/ -X POST --input - --jq '{id, status}'
```

Reuse an existing flag only if it is multivariate, has no active experiment, and its variants have keys.

## 3. Instrument the app

Read the flag **where the variant is displayed** with an identified user (`getExperimentFlag(flag)` / `useExperiment(flag)`,
SDK init with `enableEvents: true`), and send the metric with `trackEvent("<event>")` spelled exactly as the metric.
Show the diff and let the user approve it like any code change.

## 4. Start: STOP for approval

Tell the user: starting enrols visitors and **locks the flag** while it runs. After "yes":

```bash
flagsmith api api/v1/environments/<env>/experiments/<id>/start/ -X POST --jq '{status}'    # expect "running"
flagsmith eval <flag> --identity check-1 -e <env> --jq '{value, variant}'                 # a visitor gets an arm
```

## 5. Measure

Optional test traffic (non-production only, events tagged simulated; say "simulated" whenever you report them):

```bash
scripts/simulate.sh <env> <flag> <experiment-id> <event> <users> <control-rate> <variant>=<rate> ...
```

Results: wait ~1 minute after sending traffic (ingestion), because Flagsmith allows only one refresh per 5 minutes.
The script prints `as_of`, one line per arm and a verdict:

```bash
scripts/results.sh <env> <experiment-id>
```

Verdict rules: **winning** = a variant >95% chance to beat control; **losing** = all <5%; otherwise **inconclusive**;
**collecting** until every arm has ≥50 identities and ≥5 conversions. Report the verdict line, not the raw JSON.

## 6. Ship: STOP for approval

State the verdict and what everyone will get, and that ending is **permanent** (results freeze, no restart). After "yes":

```bash
echo '{"rollout_decision":"variant","rollout_variant":<variant id>}' | \
  flagsmith api api/v1/environments/<env>/experiments/<id>/complete/ -X POST --input - --jq '{status, rollout_decision}'
flagsmith eval <flag> --identity new-visitor -e <env> --jq .value     # confirm the shipped value
```

Use `"control"` (no `rollout_variant`) to keep control, `"disable"` to turn the flag off.

## Silent failures to check (fix before blaming the results)

- A variant without a `key` → its exposures are never counted.
- Event names are case-sensitive: `Output_Used` never counts for `output_used`. Compare with
  `flagsmith api api/v1/environments/<env>/warehouse-connections/<wid>/events/ --jq .events`.
- No exposures → the app reads the flag without an identity, before render, or without `enableEvents: true`.
- Arms far from the intended split → exposure recorded on one path only; don't trust results until fixed.
- One active experiment per flag; a running experiment's flag can't be edited.
