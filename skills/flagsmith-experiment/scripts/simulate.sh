#!/usr/bin/env bash
# Sends SIMULATED users through a running experiment the way the Flagsmith JS SDK does:
# evaluate the flag for each identity (real arm assignment), send a $flag_exposure, then the metric
# event at the given rate for that arm. Prints ONE summary line. Never use on production.
#
# usage: simulate.sh <env-key> <flag> <experiment-id> <event> <users> <control-rate> [<variant>=<rate> ...]
#   e.g. simulate.sh UYsn2K... cta_copy 1754 cta_clicked 200 0.20 urgent=0.30
# env:  EVENTS_URL (default https://events.api.flagsmith.com; self-hosted: <host>/api)
set -euo pipefail
[ $# -ge 6 ] || { sed -n '6,7p' "$0"; exit 2; }
ENV_KEY=$1 FLAG=$2 EXP=$3 EVENT=$4 USERS=$5
declare -A RATE=([control]=$6); shift 6
for kv in "$@"; do RATE[${kv%%=*}]=${kv#*=}; done
EVENTS_URL=${EVENTS_URL:-https://events.api.flagsmith.com}
ENV_NAME=$(flagsmith api "api/v1/environments/$ENV_KEY/" --jq .name 2>/dev/null) || { echo "refusing: cannot read environment $ENV_KEY (check FLAGSMITH_API_KEY / login)" >&2; exit 1; }
case "${ENV_NAME,,}" in *prod*) echo "refusing: \"$ENV_NAME\" looks like production; simulated users must not mix with real ones" >&2; exit 1;; esac

RUN=$(printf '%04x' $((RANDOM)))
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

assign() {  # identity -> arm (variant key, or "control")
  flagsmith eval "$FLAG" --identity "$1" -e "$ENV_KEY" --jq '.variant // "control"' 2>/dev/null || echo "?"
}

# Evaluate identities 8 at a time.
for i in $(seq 1 "$USERS"); do
  id="sim-$RUN-$i"
  { echo "$id $(assign "$id")" > "$TMP/$i"; } &
  (( i % 8 == 0 )) && wait
done; wait

now=$(( $(date +%s) * 1000 ))
declare -A N=() C=()
: > "$TMP/events"
for i in $(seq 1 "$USERS"); do
  read -r id arm < "$TMP/$i"
  [ "$arm" = "?" ] && continue
  N[$arm]=$(( ${N[$arm]:-0} + 1 ))
  printf '{"event":"$flag_exposure","feature_name":"%s","identifier":"%s","value":"%s","traits":{"simulated":true},"metadata":{"experiment_id":%s,"simulated":true},"timestamp":%s}\n' \
    "$FLAG" "$id" "$arm" "$EXP" "$now" >> "$TMP/events"
  r=${RATE[$arm]:-${RATE[control]}}
  if awk -v r="$r" -v x="$RANDOM" 'BEGIN { exit !(x / 32768 < r) }'; then
    C[$arm]=$(( ${C[$arm]:-0} + 1 ))
    printf '{"event":"%s","feature_name":null,"identifier":"%s","value":null,"traits":{"simulated":true},"metadata":{"simulated":true},"timestamp":%s}\n' \
      "$EVENT" "$id" "$(( now + 2000 ))" >> "$TMP/events"
  fi
done

[ -s "$TMP/events" ] || { echo "no identities could be evaluated (is the experiment running and the flag enabled?)" >&2; exit 1; }

# Post in batches of 250 (the API rejects bodies over 2 MiB).
accepted=0
split -l 250 "$TMP/events" "$TMP/batch."
for b in "$TMP"/batch.??; do
  { printf '{"events":['; paste -sd, "$b"; printf ']}'; } > "$b.json"
  a=$(flagsmith api v1/events --sdk -e "$ENV_KEY" --sdk-api-url "$EVENTS_URL" -X POST --input "$b.json" --jq '.accepted' 2>/dev/null || echo 0)
  accepted=$(( accepted + a ))
done

summary="SIMULATED run $RUN, $FLAG:"
for arm in "${!N[@]}"; do summary+=" $arm n=${N[$arm]} conv=${C[$arm]:-0};"; done
echo "$summary events accepted=$accepted/$(wc -l < "$TMP/events")"
