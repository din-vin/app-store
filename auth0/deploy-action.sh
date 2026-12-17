#!/usr/bin/env bash
# Usage: auth0/deploy-action.sh <tenant-domain> <client-id>[,<client-id>...] [github-connection]
# Creates or updates the post-login Action in one tenant, deploys it, and binds it to the post-login flow.
set -euo pipefail
tenant="$1"; client_ids="$2"; connection="${3:-github}"
here="$(cd "$(dirname "$0")" && pwd)"
auth0 tenants use "$tenant" >/dev/null
name="github-token-for-session"
tmp="$(mktemp)"

payload() {
  python3 - "$name" "$client_ids" "$connection" "$here/actions/github-token.js" <<'PY'
import json, sys
name, ids, conn, path = sys.argv[1:5]
print(json.dumps({
  "name": name,
  "supported_triggers": [{"id": "post-login", "version": "v3"}],
  "runtime": "node22",
  "code": open(path).read(),
  "secrets": [{"name": "APP_CLIENT_IDS", "value": ids}, {"name": "GITHUB_CONNECTION", "value": conn}],
}))
PY
}

id="$(auth0 api get actions/actions -q actionName="$name" --no-input | python3 -c 'import sys,json; a=json.load(sys.stdin).get("actions",[]); print(a[0]["id"] if a else "")')"
if [ -z "$id" ]; then
  id="$(payload | auth0 api post actions/actions --data @- --no-input | python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])')"
else
  payload | auth0 api patch "actions/actions/$id" --data @- --no-input >/dev/null
fi

for _ in $(seq 1 30); do
  status="$(auth0 api get "actions/actions/$id" --no-input | python3 -c 'import sys,json; print(json.load(sys.stdin).get("status"))')"
  [ "$status" = "built" ] && break
  sleep 2
done

auth0 api post "actions/actions/$id/deploy" --no-input >/dev/null

BINDINGS="$(auth0 api get actions/triggers/post-login/bindings --no-input)" python3 - "$id" "$name" >"$tmp" <<'PY'
import os, sys, json
action_id, name = sys.argv[1:3]
bound = json.loads(os.environ["BINDINGS"]).get("bindings", [])
if any(b["action"]["id"] == action_id for b in bound):
    sys.exit(0)
refs = [{"ref": {"type": "binding_id", "value": b["id"]}} for b in bound]
refs.append({"ref": {"type": "action_id", "value": action_id}, "display_name": name})
print(json.dumps({"bindings": refs}))
PY
if [ -s "$tmp" ]; then auth0 api patch actions/triggers/post-login/bindings --data @"$tmp" --no-input >/dev/null; fi
rm -f "$tmp"
echo "Deployed $name ($id) on $tenant"
