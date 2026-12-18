#!/usr/bin/env bash
# Dispatch (optional) and wait on a remote Actions run, mirroring each remote job
# as a Check Run on this repo's HEAD_SHA so the PR/commit shows tests as they finish.
#
# Tokens:
#   REMOTE_GH_TOKEN  — can workflow:write + actions:read on --repo (falls back to GH_TOKEN)
#   GH_TOKEN / GITHUB_TOKEN — can checks:write on $GITHUB_REPOSITORY
set -euo pipefail

REMOTE_REPO=""
WORKFLOW=""
RUN_ID=""
REF="main"
HEAD_SHA="${GITHUB_SHA:-}"
NAME_PREFIX="oidc"
POLL_SECONDS=5
INPUTS=()

usage() {
  cat <<'EOF'
Usage:
  mirror-remote-run.sh --repo OWNER/REPO --workflow file.yml [--ref REF] [--input k=v ...]
  mirror-remote-run.sh --repo OWNER/REPO --run-id ID
Options:
  --sha SHA            Commit to attach Check Runs to (default: $GITHUB_SHA)
  --name-prefix TEXT   Check name prefix (default: oidc)
  --poll-seconds N     Poll interval (default: 5)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) REMOTE_REPO="$2"; shift 2 ;;
    --workflow) WORKFLOW="$2"; shift 2 ;;
    --run-id) RUN_ID="$2"; shift 2 ;;
    --ref) REF="$2"; shift 2 ;;
    --sha) HEAD_SHA="$2"; shift 2 ;;
    --name-prefix) NAME_PREFIX="$2"; shift 2 ;;
    --poll-seconds) POLL_SECONDS="$2"; shift 2 ;;
    --input) INPUTS+=(-f "$2"); shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

LOCAL_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
REMOTE_TOKEN="${REMOTE_GH_TOKEN:-$LOCAL_TOKEN}"

[[ -n "$REMOTE_REPO" ]] || { echo "::error::--repo is required"; exit 2; }
[[ -n "$HEAD_SHA" ]] || { echo "::error::--sha or GITHUB_SHA is required"; exit 2; }
[[ -n "$LOCAL_TOKEN" ]] || { echo "::error::GH_TOKEN/GITHUB_TOKEN required for Check Runs"; exit 2; }
[[ -n "$REMOTE_TOKEN" ]] || { echo "::error::REMOTE_GH_TOKEN or GH_TOKEN required for remote repo"; exit 2; }

LOCAL_REPO="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY required}"

remote_gh() {
  GH_TOKEN="$REMOTE_TOKEN" gh "$@"
}

local_gh() {
  GH_TOKEN="$LOCAL_TOKEN" gh "$@"
}

if [[ -z "$RUN_ID" ]]; then
  [[ -n "$WORKFLOW" ]] || { echo "::error::--workflow or --run-id is required"; exit 2; }
  dispatched_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  remote_gh workflow run "$WORKFLOW" -R "$REMOTE_REPO" --ref "$REF" "${INPUTS[@]+"${INPUTS[@]}"}"
  for _ in $(seq 1 60); do
    RUN_ID=$(
      remote_gh run list -R "$REMOTE_REPO" --workflow "$WORKFLOW" --limit 10 \
        --json databaseId,event,createdAt,status \
      | jq -r --arg t "$dispatched_at" \
        '[.[] | select(.event=="workflow_dispatch" and .createdAt >= $t)] | sort_by(.createdAt) | reverse | .[0].databaseId // empty'
    )
    if [[ -n "${RUN_ID:-}" ]]; then
      break
    fi
    sleep 2
  done
  [[ -n "${RUN_ID:-}" ]] || { echo "::error::Could not find dispatched run for $WORKFLOW"; exit 1; }
fi

REMOTE_URL="https://github.com/$REMOTE_REPO/actions/runs/$RUN_ID"
echo "Mirroring $REMOTE_URL onto $LOCAL_REPO@$HEAD_SHA (prefix=$NAME_PREFIX)"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "remote_url=$REMOTE_URL" >> "$GITHUB_OUTPUT"
  echo "run_id=$RUN_ID" >> "$GITHUB_OUTPUT"
fi

declare -A CHECK_IDS=()

upsert_check() {
  local external_id="$1" name="$2" status="$3" conclusion="${4:-}" details_url="${5:-$REMOTE_URL}"
  local body tmp
  tmp=$(mktemp)
  if [[ -n "${CHECK_IDS[$external_id]:-}" ]]; then
    body=$(jq -cn \
      --arg status "$status" \
      --arg conclusion "$conclusion" \
      --arg details "$details_url" \
      --arg completed "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '
      {status:$status, details_url:$details}
      + (if $status=="completed" then {conclusion:(if $conclusion=="" then "neutral" else $conclusion end), completed_at:$completed} else {} end)
      ')
    local_gh api --method PATCH "repos/$LOCAL_REPO/check-runs/${CHECK_IDS[$external_id]}" \
      -H "Accept: application/vnd.github+json" --input - <<<"$body" >"$tmp"
  else
    body=$(jq -cn \
      --arg name "$name" \
      --arg sha "$HEAD_SHA" \
      --arg status "$status" \
      --arg conclusion "$conclusion" \
      --arg details "$details_url" \
      --arg external "$external_id" \
      --arg started "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      --arg completed "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '
      {
        name:$name,
        head_sha:$sha,
        status:$status,
        external_id:$external,
        details_url:$details,
        started_at:$started
      }
      + (if $status=="completed" then {conclusion:(if $conclusion=="" then "neutral" else $conclusion end), completed_at:$completed} else {} end)
      ')
    local_gh api --method POST "repos/$LOCAL_REPO/check-runs" \
      -H "Accept: application/vnd.github+json" --input - <<<"$body" >"$tmp"
    CHECK_IDS[$external_id]=$(jq -r .id "$tmp")
  fi
  rm -f "$tmp"
}

map_conclusion() {
  case "$1" in
    success) echo success ;;
    failure) echo failure ;;
    cancelled|canceled) echo cancelled ;;
    skipped) echo skipped ;;
    timed_out) echo timed_out ;;
    action_required) echo action_required ;;
    neutral|"") echo neutral ;;
    *) echo neutral ;;
  esac
}

map_status() {
  case "$1" in
    completed) echo completed ;;
    *) echo in_progress ;;
  esac
}

while true; do
  view=$(remote_gh run view "$RUN_ID" -R "$REMOTE_REPO" --json status,conclusion,jobs,url)
  run_status=$(jq -r .status <<<"$view")
  run_conclusion=$(jq -r '.conclusion // empty' <<<"$view")
  remote_url=$(jq -r .url <<<"$view")

  while IFS=$'\t' read -r job_id job_name job_status job_conclusion job_url; do
    [[ -n "$job_id" ]] || continue
    check_name="$NAME_PREFIX / $job_name"
    external="remote:$REMOTE_REPO:$RUN_ID:$job_id"
    st=$(map_status "$job_status")
    if [[ "$st" == completed ]]; then
      upsert_check "$external" "$check_name" completed "$(map_conclusion "$job_conclusion")" "$job_url"
    else
      upsert_check "$external" "$check_name" in_progress "" "$job_url"
    fi
  done < <(jq -r '.jobs[]? | [.databaseId, .name, .status, (.conclusion // ""), .url] | @tsv' <<<"$view")

  echo "remote status=$run_status conclusion=${run_conclusion:-?} jobs=$(jq '.jobs|length' <<<"$view")"

  if [[ "$run_status" == completed ]]; then
    final_conclusion=$(map_conclusion "$run_conclusion")
    while IFS=$'\t' read -r job_id job_name _job_status job_conclusion job_url; do
      [[ -n "$job_id" ]] || continue
      upsert_check "remote:$REMOTE_REPO:$RUN_ID:$job_id" "$NAME_PREFIX / $job_name" completed \
        "$(map_conclusion "$job_conclusion")" "$job_url"
    done < <(jq -r '.jobs[]? | [.databaseId, .name, .status, (.conclusion // ""), .url] | @tsv' <<<"$view")

    if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
      {
        echo "### $NAME_PREFIX remote run"
        echo "- run: $remote_url"
        echo "- conclusion: \`$final_conclusion\`"
        jq -r '.jobs[]? | "- \(.name): \(.conclusion // .status) — \(.url)"' <<<"$view"
      } >> "$GITHUB_STEP_SUMMARY"
    fi

    [[ "$final_conclusion" == success ]]
    exit $?
  fi
  sleep "$POLL_SECONDS"
done
