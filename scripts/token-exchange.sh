#!/usr/bin/env bash
# RFC 8693 token exchange: GitHub Actions OIDC token -> GitHub App installation token.
# Inputs (env): INPUT_AUDIENCE, INPUT_TOKEN_ENDPOINT, INPUT_SUBJECT_TOKEN_AUDIENCE
# Outputs ($GITHUB_OUTPUT): access-token (masked), expires-in, scope
set -euo pipefail

if [[ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]]; then
  echo "::error::No OIDC token available. Add 'permissions: id-token: write' to the job."
  exit 1
fi
if ! [[ "${INPUT_AUDIENCE:-}" =~ ^[0-9]+$ ]]; then
  echo "::error::audience must be the numeric GitHub App ID."
  exit 1
fi

endpoint="${INPUT_TOKEN_ENDPOINT:?token-endpoint is required}"
subject_audience="${INPUT_SUBJECT_TOKEN_AUDIENCE:-}"
if [[ -z "$subject_audience" ]]; then
  subject_audience=$(printf '%s' "$endpoint" | sed -E 's#^(https?://[^/]+).*#\1#')
fi

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

subject_token=$(curl -fsS -G "$ACTIONS_ID_TOKEN_REQUEST_URL" \
  --data-urlencode "audience=$subject_audience" \
  -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r '.value // empty')
if [[ -z "$subject_token" ]]; then
  echo "::error::Failed to get an OIDC token from GitHub Actions."
  exit 1
fi
echo "::add-mask::$subject_token"
printf '%s' "$subject_token" > "$workdir/subject_token"

status=$(curl -sS -o "$workdir/response.json" -w '%{http_code}' -X POST "$endpoint" \
  -H 'accept: application/json' \
  --data-urlencode 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange' \
  --data-urlencode "subject_token@$workdir/subject_token" \
  --data-urlencode 'subject_token_type=urn:ietf:params:oauth:token-type:id_token' \
  --data-urlencode 'requested_token_type=urn:ietf:params:oauth:token-type:access_token' \
  --data-urlencode "audience=$INPUT_AUDIENCE")

if [[ "$status" != "200" ]]; then
  reason=$(jq -r '[.error, .error_description] | map(select(. != null)) | join(": ")' "$workdir/response.json" 2>/dev/null || true)
  echo "::error::Token exchange failed (HTTP $status): ${reason:-$(head -c 300 "$workdir/response.json")}"
  exit 1
fi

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
