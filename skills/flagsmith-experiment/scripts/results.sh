#!/usr/bin/env bash
# Refreshes an experiment's results (Flagsmith allows one refresh per 5 minutes) and prints one line per
# arm plus a verdict, instead of the raw JSON.
#
# usage: results.sh <env-key> <experiment-id>
set -euo pipefail
[ $# -eq 2 ] || { sed -n '5p' "$0"; exit 2; }
BASE="api/v1/environments/$1/experiments/$2"

# Too soon (HTTP 429) = keep the latest results and say when the next refresh is allowed.
if msg=$(flagsmith api "$BASE/results/refresh/" -X POST 2>&1); then sleep 6
else echo "refresh not run: $(echo "$msg" | grep -o 'available in [0-9]* seconds' || echo "$msg" | head -1)"; fi

flagsmith api "$BASE/results/" --jq '
  if .results == null then "collecting: no results computed yet (send traffic, then retry)"
  else .results.payload.metrics[0] as $m
  | ($m.variants | to_entries | map("\(.key): n=\(.value.n) conv=\(.value.sum) rate=\(if .value.n > 0 then (.value.sum * 1000 / .value.n | round) / 10 else 0 end)%")) as $arms
  | (($m.inference // {}) | to_entries | map(select(.value != null)) | map("\(.key): lift=\(.value.lift * 1000 | round / 10)% ci=[\(.value.ci_low * 100 | round)%, \(.value.ci_high * 100 | round)%] chance_to_win=\(.value.chance_to_win * 1000 | round / 10)%")) as $inf
  | ([$m.variants[] | .n >= 50 and .sum >= 5] | all) as $enough
  | ([($m.inference // {})[] | select(. != null) | .chance_to_win]) as $ctw
  | (if ($enough | not) or ($ctw | length) == 0 then "COLLECTING (need >=50 identities and >=5 conversions per arm)"
     elif ($ctw | max) > 0.95 then "WINNING: \(($m.inference | to_entries | map(select(.value != null)) | max_by(.value.chance_to_win)).key) beats control"
     elif ($ctw | max) < 0.05 then "LOSING: every variant is worse than control"
     else "INCONCLUSIVE: no variant above 95% chance to win" end) as $verdict
  | (["as_of=\(.results.as_of)"] + $arms + $inf + ["srm_p=\(.results.payload.srm_p_value // "n/a")", "verdict: \($verdict)"]) | join("\n")
  end'
