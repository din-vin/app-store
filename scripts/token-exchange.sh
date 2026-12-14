#!/usr/bin/env bash
# GitHub Actions OIDC token -> GitHub App token service.
#   MODE=token (default): RFC 8693 token exchange for an installation access token.
#     Outputs: access-token (masked), expires-in, scope
#   MODE=installations: list the app's installations this workflow may use.
#     Outputs: installations (JSON array), installation-ids (JSON array of ids)
# Inputs (env): INPUT_APP_ID, INPUT_INSTALLATION_ID, INPUT_TOKEN_ENDPOINT, INPUT_AUDIENCE
set -euo pipefail

mode="${MODE:-token}"

if [[ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]]; then
  echo "::error::No OIDC token available. Add 'permissions: id-token: write' to the job."
  exit 1
fi
if ! [[ "${INPUT_APP_ID:-}" =~ ^[0-9]+$ ]]; then
  echo "::error::app-id must be the numeric GitHub App ID."
  exit 1
fi
if [[ -n "${INPUT_INSTALLATION_ID:-}" ]] && ! [[ "$INPUT_INSTALLATION_ID" =~ ^[0-9]+$ ]]; then
  echo "::error::installation-id must be a numeric installation ID."
  exit 1
fi

endpoint="${INPUT_TOKEN_ENDPOINT:?token-endpoint is required}"
origin=$(printf '%s' "$endpoint" | sed -E 's#^(https?://[^/]+).*#\1#')
audience="${INPUT_AUDIENCE:-$origin}"

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

subject_token=$(curl -fsS -G "$ACTIONS_ID_TOKEN_REQUEST_URL" \
  --data-urlencode "audience=$audience" \
  -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r '.value // empty')
if [[ -z "$subject_token" ]]; then
  echo "::error::Failed to get an OIDC token from GitHub Actions."
  exit 1
fi
echo "::add-mask::$subject_token"
printf '%s' "$subject_token" > "$workdir/subject_token"

fail() {
  local status="$1"
  local reason
  reason=$(jq -r '[.error, .error_description] | map(select(. != null)) | join(": ")' "$workdir/response.json" 2>/dev/null || true)
  echo "::error::$2 (HTTP $status): ${reason:-$(head -c 300 "$workdir/response.json")}"
  exit 1
}

if [[ "$mode" == "installations" ]]; then
  printf 'header = "Authorization: Bearer %s"\n' "$subject_token" > "$workdir/auth.curlrc"
  status=$(curl -sS -o "$workdir/response.json" -w '%{http_code}' -K "$workdir/auth.curlrc" \
    -H 'accept: application/json' \
    "$origin/api/apps/$INPUT_APP_ID/installations")
  [[ "$status" == "200" ]] || fail "$status" "Listing installations failed"
  {
    echo "installations=$(jq -c '.' "$workdir/response.json")"
    echo "installation-ids=$(jq -c '[.[].id]' "$workdir/response.json")"
  } >> "$GITHUB_OUTPUT"
  exit 0
fi

args=(
  --data-urlencode 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange'
  --data-urlencode "subject_token@$workdir/subject_token"
  --data-urlencode 'subject_token_type=urn:ietf:params:oauth:token-type:id_token'
  --data-urlencode 'requested_token_type=urn:ietf:params:oauth:token-type:access_token'
  --data-urlencode "audience=$audience"
  --data-urlencode "app_id=$INPUT_APP_ID"
)
if [[ -n "${INPUT_INSTALLATION_ID:-}" ]]; then
  args+=(--data-urlencode "installation_id=$INPUT_INSTALLATION_ID")
fi

status=$(curl -sS -o "$workdir/response.json" -w '%{http_code}' -X POST "$endpoint" \
  -H 'accept: application/json' "${args[@]}")
[[ "$status" == "200" ]] || fail "$status" "Token exchange failed"

access_token=$(jq -r '.access_token // empty' "$workdir/response.json")
if [[ -z "$access_token" ]]; then
  echo "::error::Token exchange response did not include an access_token."
  exit 1
fi
echo "::add-mask::$access_token"

{
  echo "access-token=$access_token"
  echo "expires-in=$(jq -r '.expires_in // empty' "$workdir/response.json")"
  echo "scope=$(jq -r '.scope // empty' "$workdir/response.json")"
} >> "$GITHUB_OUTPUT"
