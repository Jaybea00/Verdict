# Reference: request bodies and response shapes

All paths are relative to the Admin API (`flagsmith api <path>`). `<env>` = environment key, `<project>` = project id.

## Metric: `POST api/v1/environments/<env>/experiment-metrics/`

```json
{"name": "<event>", "aggregation": "occurrence", "direction": "up", "definition": {"version": 1, "event": "<event>"}}
```

`aggregation`: `occurrence` (share of users who sent it at least once; use this for conversions), `count`, `sum`, `mean`.
`direction`: `up` | `down`. Reuse an existing metric with the same event:
`flagsmith api api/v1/environments/<env>/experiment-metrics/ --jq '.results[] | {id, event: .definition.event}'`

## Experiment: `POST api/v1/environments/<env>/experiments/`

```json
{
  "feature": <flag id>,
  "name": "<name>",
  "hypothesis": "<hypothesis>",
  "metrics": [{"metric": <metric id>, "expected_direction": "increase"}],
  "experiment_rollout": {
    "enabled": true,
    "rollout_percentage": 100,
    "feature_state_value": {"type": "string", "value": "control"},
    "multivariate_feature_state_values": [{"multivariate_feature_option": <variant id>, "percentage_allocation": 50}]
  }
}
```

Control gets 100 minus the sum of variant allocations. First metric = primary. Status starts as `created`.

## Lifecycle

| Action | Call |
| --- | --- |
| Start | `POST .../experiments/<id>/start/` → `status: running` |
| Pause | `POST .../experiments/<id>/pause/` |
| Refresh results | `POST .../experiments/<id>/results/refresh/` → 202, at most every 5 minutes |
| Read results | `GET .../experiments/<id>/results/` |
| End + ship | `POST .../experiments/<id>/complete/` `{"rollout_decision": "variant"\|"control"\|"disable", "rollout_variant": <variant id>}` |

## Results shape

```json
{"results": {"as_of": "...", "is_final": false, "payload": {"srm_p_value": null,
  "metrics": [{"metric_id": 1, "variants": {"control": {"n": 157, "sum": 34}, "b": {"n": 143, "sum": 40}},
    "inference": {"b": {"lift": 0.29, "ci_low": -0.22, "ci_high": 0.81, "chance_to_win": 0.87}}}]}}}
```

`{"results": null}` = not computed yet. `variants` are keyed by variant key; `inference` only for non-control arms;
`lift` is relative (0.29 = +29%). `srm_p_value` < 0.01 = the split is broken.

## Events (what the SDK sends; used by `scripts/simulate.sh`)

`flagsmith api v1/events --sdk -e <env> --sdk-api-url https://events.api.flagsmith.com -X POST --input -` with
`{"events": [{"event": "$flag_exposure", "feature_name": "<flag>", "identifier": "<id>", "value": "<variant key>", "metadata": {"experiment_id": <id>}, "timestamp": <ms>}, {"event": "<metric event>", "feature_name": null, "identifier": "<id>", "value": null, "timestamp": <ms>}]}`
→ `{"accepted": 2, "rejected": []}`. Self-hosted: `--sdk-api-url <host>/api` (events at `<host>/api/v1/events`).
Events >10 days old, >24 h in the future, or in batches >2 MiB are rejected.
