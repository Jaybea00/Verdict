# Flagsmith API notes

Record every endpoint we actually call: method, path, request body, response shape, gotchas.
Base: `https://api.flagsmith.com/api/v1`, header `Authorization: Api-Key <org key>`.
Swagger spec (OpenAPI JSON): `GET https://api.flagsmith.com/api/v1/swagger.json`.

## IDs (Thu 26 Nov, verified)

- Organisation id **41588** — NOT the project id. `projects/41588/` → `404 {"detail":"No Project matches the given query."}`
- Project id **55468** ("Toggle Wars"), Development env id **118890** (key `UYsn2KiGyBQ4o8Mmxquxwc`)
- Development has `use_v2_feature_versioning: true` → changing a flag's environment value goes through
  `environments/<env id>/features/<feature id>/versions/` (create version → edit featurestates → publish), not plain featurestates PATCH.

## Confirmed by real calls (Development)

- `GET https://edge.api.flagsmith.com/api/v1/flags/` with `X-Environment-Key: <client env key>`
  → `[{"feature":{"id":299952,"name":"show_demo_button","type":"MULTIVARIATE"},"enabled":false,"feature_state_value":"control","reason":"STATIC"}]`
- `GET projects/55468/` → 200 `{"id":55468,"uuid","name":"Toggle Wars","organisation":41588,"use_edge_identities":true,"only_allow_lower_case_feature_names":true,"feature_name_regex":null,"total_features":1,...}`
  - Gotcha: **feature names must be lower case** in this project.
- `GET projects/55468/features/` → 200 paginated `{"count","next","previous","results":[{"id":299952,"name":"show_demo_button","type":"MULTIVARIATE","default_enabled":false,"initial_value":"control","multivariate_options":[],"tags":[...],"owners":[...],"project":55468,...}]}`
  - Note `owners` contains emails/names — never dump raw features output into tool text.
- `GET environments/<key>/` → 200 `{"id":118890,"name":"Development","api_key","project":55468,"use_v2_feature_versioning":true,"use_mv_v2_evaluation":true,...}`
- `GET environments/<key>/warehouse-connections/` → 200 **plain array** (not paginated):
  `[{"id":10894,"warehouse_type":"flagsmith","status":"pending_connection","status_detail":null,"name":"Flagsmith","config":null,"created_at":"2026-11-23T...","total_events_received":0,"unique_events_count":0,"last_event_received_at":null}]`
  - ⚠️ Still `pending_connection` with 0 events received. Verdict should treat non-`connected` status as WARN, and
    the doctor can use `total_events_received` / `last_event_received_at` to tell "no events arriving".
- `GET environments/<key>/experiments/` → 200 `{"count":0,"next":null,"previous":null,"results":[],"status_counts":{"created":0,"running":0,"paused":0,"completed":0}}`
- `GET environments/<key>/experiment-metrics/` → 200 `{"count":0,"next":null,"previous":null,"results":[]}`

## Confirmed by create_experiment (Development, Thu 26 Nov ~21:15 Lagos)

Smoke test left in Development: flag `verdict_smoke` (id 306232), variation `b` (id 37471),
metric `verdict_smoke_converted` (id 769), experiment "Verdict smoke test" (id 755, status `created`, not started).

- `POST projects/55468/features/` `{"name","type":"MULTIVARIATE","initial_value":"control","default_enabled":true,"description"}` → 201 feature object.
- `POST projects/55468/features/<fid>/mv-options/` `{"feature","type":"unicode","string_value","key","default_percentage_allocation":0}` → 201
  `{"id":37471,"uuid","type":"unicode","integer_value":null,"string_value":"variant_b","boolean_value":null,"default_percentage_allocation":0.0,"key":"b","feature":306232}`. **Key is accepted and returned.**
- `POST environments/<key>/experiment-metrics/` `{"name","aggregation":"occurrence","direction":"up","definition":{"version":1,"event"}}` → 201
  `{"id":769,"name","description":"","aggregation","direction","definition":{"event","version":1},"experiments":[...],"created_at","updated_at"}`
- `POST environments/<key>/experiments/` with `metrics:[{"metric":769,"expected_direction":"increase"}]` (**integer id works**) → 201.
- `GET environments/<key>/experiments/<id>/` → `feature` is an **object** here (`{id,name,type,initial_value,multivariate_options}`);
  `metrics[]` = `{id,metric,metric_name,aggregation,direction,expected_direction,created_at}`;
  `experiment_rollout.audience` = `{"match":"any","segments":[]}` (read uses `segments`, write uses `segment_ids`).
- `GET .../experiments/<id>/results/` before start → `{"results":null}`; `GET .../exposures/` → `{"exposures":null}`.

## Start, SDK evaluation, events, results (Development, Thu 26 Nov ~21:40 Lagos)

- `POST environments/<key>/experiments/755/start/` → 2xx; re-GET shows `status:"running"`, `started_at` set.
- **SDK identity evaluation** (what the JS SDK does): `GET https://edge.api.flagsmith.com/api/v1/identities/?identifier=<id>&transient=true`
  with `X-Environment-Key: <env key>` → `{identifier, flags, traits}`; experiment flag looks like:
  - control: `{"feature":{"id","name","type"},"enabled":true,"feature_state_value":"control","reason":"TARGETING_MATCH; segment=experiment-755-rollout","variant":"control","metadata":{"experiment":{"id":755,"in_experiment":true,"name":"..."}}}`
  - variant: same with `"feature_state_value":"variant_b","reason":"SPLIT; weight=50.0","variant":"b"` (**`variant` = the variation key**)
  - Under the hood the experiment is a segment override named `experiment-<id>-rollout`.
- **Events** (from `@flagsmith/flagsmith` 12.6.0 source, `EventProcessor`): `POST https://events.api.flagsmith.com/v1/events`
  headers `X-Environment-Key`, `Content-Type: application/json; charset=utf-8`; body `{"events":[{event, feature_name, identifier, value, traits, metadata, timestamp(ms)}]}`
  → `202 {"accepted":250,"rejected":[]}`. Self-hosted: SDK `eventsApiUrl` = API URL ending `/api/` (SDK appends `v1/events`).
  - Exposure: `event:"$flag_exposure"`, `feature_name:<flag>`, `value:<variant key>`, `metadata:{experiment_id, sdk_version}`.
    SDK only sends it from `getExperimentFlag()` when `flag.experiment.inExperiment` and flags came from the server; dedupes per (event, feature, identifier, value, experiment_id).
  - Conversion: `event:<name>`, `feature_name:null`. Names starting with `$` are reserved (SDK throws).
  - SDK buffer: max 1000 events, flush every 10 s, request timeout 3 s.
- **Warehouse**: still `status:"pending_connection"` after ingesting — but `total_events_received:374`, `unique_events_count:2`.
  **The status label is not reliable; judge by events received.** `GET warehouse-connections/<id>/events/` →
  `{"events":["verdict_smoke_converted","$flag_exposure"],"is_truncated":false}` (the doctor can compare metric event names against this).
- `POST .../experiments/<id>/results/refresh/` → **202 empty body**; same for `exposures/refresh/`. Results were ready **seconds** later.
  After a refresh, `refresh_requested_at` updates and `as_of` becomes ≥ it once recomputed — that's how get_results detects "fresh".
- `srm_p_value` stayed `null` with 300 identities (157/143) — Flagsmith may compute it lazily or need more data.
- **Results shape** `GET .../experiments/<id>/results/`:
  ```json
  {"results":{"as_of","last_error_at":null,"refresh_requested_at","is_final":false,
    "payload":{"srm_p_value":null,
      "metrics":[{"metric_id":769,
        "variants":{"b":{"n":143,"sum":40.0,"sum_squares":40.0},"control":{"n":157,"sum":34.0,"sum_squares":34.0}},
        "inference":{"b":{"lift":0.2916,"ci_low":-0.2230,"ci_high":0.8063,"chance_to_win":0.8667}},
        "conversions_timeseries":{"granularity":"hour","points":[{"bucket","converted_identities":{"b":40,"control":34}}]}}],
      "exposures_timeseries":{"granularity":"hour","points":[{"bucket","new_identities":{"b":143,"control":157}}]}}}}
  ```
  Variants keyed by variation key (control = `"control"`); `inference` only for non-control arms; lift is relative (0.29 = +29%).
- **Exposures shape** `GET .../exposures/` → `{"exposures":{"as_of","last_error_at","refresh_requested_at","is_final",
  "payload":{"timeseries":{"granularity":"hour","points":[{"bucket","new_identities":{"b":143,"control":157}}]},"excluded_identities":0}}}`

## From Swagger (not yet called)

| Purpose | Call | Body |
| --- | --- | --- |
| Add variation **with key** | `POST projects/<pid>/features/<fid>/mv-options/` | `{"feature":<fid>,"type":"unicode","string_value":"guided","key":"guided","default_percentage_allocation":0}` |
| Update/delete variation | `PUT/PATCH/DELETE projects/<pid>/features/<fid>/mv-options/<id>/` | |
| Create metric | `POST environments/<key>/experiment-metrics/` | `{"name"*,"description","aggregation":"count\|sum\|mean\|occurrence","direction":"up\|down\|informational","definition"*:{"version":1,"event":"<event>"}}` |
| Create experiment | `POST environments/<key>/experiments/` | `{"feature"*,"name"*,"hypothesis"*,"metrics":[{"metric":"<id>","expected_direction":"increase\|decrease\|not_increase\|not_decrease"}],"experiment_rollout":{"enabled","rollout_percentage","feature_state_value":{"type","value"},"multivariate_feature_state_values":[{"multivariate_feature_option","percentage_allocation"}],"audience":{"match":"any\|all","segment_ids":[]}}}` — one active experiment per feature. Swagger types `metrics[].metric` as string on write, integer on read. |
| Attach metric later | `POST environments/<key>/experiments/<id>/metrics/` | |
| Start | `POST environments/<key>/experiments/<id>/start/` | none |
| Pause | `POST environments/<key>/experiments/<id>/pause/` | none |
| Change split/rollout | `PATCH environments/<key>/experiments/<id>/rollout/` | same shape as `experiment_rollout`; audience only changeable before traffic |
| **End + ship** | `POST environments/<key>/experiments/<id>/complete/` | `{"rollout_decision":"control\|variant\|disable","rollout_variant":<mv option id>}` — "decides what its feature serves afterwards… The rollout override is removed." **One call ends and rolls out the winner.** Response has `rollout_decision`, `rollout_variant`, `ended_at`. |
| Results | `GET .../experiments/<id>/results/`, `POST .../results/refresh/` | "Returns null if not yet computed." Real shape unknown (Swagger reuses experiment schema). |
| Exposures | `GET .../experiments/<id>/exposures/`, `POST .../exposures/refresh/` | per-variant exposure counts; null until computed |
| All results | `GET environments/<key>/experiments/results/` | |
| Warehouse events | `GET environments/<key>/warehouse-connections/<id>/events/` | useful for the doctor (event names actually received) |

Experiment object fields: `id, feature, name, hypothesis, status (created|running|paused|completed), metrics[], experiment_rollout, created_at, updated_at, started_at, ended_at, rollout_decision, rollout_variant`.

## Open API questions — status

- [x] Add multivariate option with key → `POST projects/<pid>/features/<fid>/mv-options/` with `key`
- [x] End experiment → `POST experiments/<id>/complete/`
- [x] Roll out winner → same `complete/` call with `rollout_decision: "variant"` + `rollout_variant`
- [x] Results response shape → recorded above (from simulated run on experiment 755)
- [x] Create feature body → confirmed above

## Self-hosted (Flagsmith 2.295.2, Docker, Sat 28 Nov ~18:55 Lagos)

- Official compose already sets `EXPERIMENTATION_ENABLED: 'true'`; same image serves dashboard + API on :8000.
- Warehouse after enabling "Flagsmith database": `{"warehouse_type":"postgres","status":"connected","config":{"source":"flagsmith_database"}}`
  — unlike Cloud's managed warehouse, the status really says `connected`.
- SDK identity eval: `GET http://localhost:8000/api/v1/identities/?identifier=…&transient=true` works as on Cloud's Edge API.
- Events: `POST http://localhost:8000/api/v1/events` → `202 {"accepted":250,"rejected":[]}`; results computed within seconds.
- All Admin endpoints Verdict uses (features, mv-options, experiment-metrics, experiments, start, results, exposures,
  warehouse events, complete) behave the same as Cloud. Ids start at 1 on a fresh instance.
- Dashboard is on the API host (`http://localhost:8000/project/<id>/environment/<key>/experiments/<id>`).
