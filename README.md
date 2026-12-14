# GitHub App Manager

Lets GitHub Actions workflows act as one of your GitHub Apps, without storing an app private key or a personal access token in the repository.

A workflow presents its short-lived GitHub OIDC token. The service verifies it (issuer, audience, and the calling workflow against the app's rules) and issues a GitHub App installation token limited to the permissions and repositories that rule grants.

## Token exchange API

The endpoint follows [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693).

```
POST https://github-app-manager.vercel.app/api/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<GitHub Actions OIDC token>
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
&requested_token_type=urn:ietf:params:oauth:token-type:access_token
&audience=<GitHub App ID>
```

| Parameter | Required | Description |
| --- | --- | --- |
| `grant_type` | yes | `urn:ietf:params:oauth:grant-type:token-exchange` |
| `subject_token` | yes | The workflow's OIDC token. Its `aud` must be `https://github-app-manager.vercel.app`, unless the app has its own audience configured. |
| `subject_token_type` | yes | `urn:ietf:params:oauth:token-type:id_token` (`…:jwt` is also accepted). |
| `requested_token_type` | no | `urn:ietf:params:oauth:token-type:access_token` |
| `audience` | yes | Numeric GitHub App ID from the dashboard. The token is issued for this app. |

A JSON body with the same fields also works.

Success (`200`):

```json
{
  "access_token": "ghs_…",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "Bearer",
  "expires_in": 3599,
  "scope": "contents:read issues:write"
}
```

Errors (`400`) use the OAuth error format, for example `{"error": "invalid_target", "error_description": "No workflow rule matches …"}`. Codes: `unsupported_grant_type`, `invalid_request` (missing or invalid subject token), `invalid_target` (unknown app, no matching workflow rule, app not installed).

The `access_token` is a normal installation token, so it works directly against `https://api.github.com`, with `gh`, and with Octokit. The job needs `permissions: id-token: write` to request the OIDC token.

## Actions

This repository provides three actions. All of them request the OIDC token and call the exchange endpoint for you. None of them change `GITHUB_TOKEN` or export environment variables, so the rest of the job keeps the normal workflow token.

| Action | Use it to |
| --- | --- |
| `din-vin/github-token@main` | Get the app token as a masked step output. |
| `din-vin/github-token/cli@main` | Run a shell script with `gh` authenticated as the app. |
| `din-vin/github-token/nodejs@main` | Run JavaScript with an Octokit client authenticated as the app. |

Common inputs:

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `audience` | yes | | Numeric GitHub App ID from the dashboard. |
| `token-endpoint` | no | `https://github-app-manager.vercel.app/api/token` | Token exchange endpoint. |
| `subject-token-audience` | no | endpoint origin | `aud` for the OIDC token. Only set this if the app has its own audience configured. |

### Exchange: `din-vin/github-token`

Outputs the token, masked in logs. It's only available where you reference it, so pass it to the steps that need it.

| Output | Description |
| --- | --- |
| `access-token` | GitHub App installation token. |
| `expires-in` | Seconds until it expires. |
| `scope` | Granted permissions, as `name:level` separated by spaces. |

```yaml
- name: Get app token
  id: app
  uses: din-vin/github-token@main
  with:
    audience: "123456"

- name: Use it in one step
  run: gh issue list
  env:
    GH_TOKEN: ${{ steps.app.outputs.access-token }}
```

To give every later step the app token, set it at the job level yourself, for example `echo "GH_TOKEN=${{ steps.app.outputs.access-token }}" >> "$GITHUB_ENV"`.

### gh CLI: `din-vin/github-token/cli`

Runs `run` with `GH_TOKEN` set to the app token, for that step only.

```yaml
- uses: din-vin/github-token/cli@main
  with:
    audience: "123456"
    run: |
      gh repo list ${{ github.repository_owner }} --limit 20
      gh issue create --title "Opened by the app" --body "Hello"
```

### Octokit: `din-vin/github-token/nodejs`

Runs `run` through `actions/github-script` with an Octokit client authenticated as the app. `octokit` (also `github`), `context`, `core`, `exec`, `glob`, `io` and `require` are available. The returned value becomes the `result` output.

```yaml
- id: repos
  uses: din-vin/github-token/nodejs@main
  with:
    audience: "123456"
    run: |
      const { data } = await octokit.rest.apps.listReposAccessibleToInstallation()
      return data.repositories.map((r) => r.full_name)

- run: echo '${{ steps.repos.outputs.result }}'
```

## Without the actions: inline exchange step

Call the endpoint from a plain `run` step and output the token. Then set it in `env` of only the step that uses Octokit, under a name other than `GITHUB_TOKEN` (here `APP_TOKEN`), so other steps keep the normal workflow token.

```yaml
permissions:
  id-token: write
  contents: read

env:
  TOKEN_ENDPOINT: https://github-app-manager.vercel.app/api/token
  APP_ID: "123456"

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install @octokit/rest

      - name: Exchange OIDC token for app token
        id: app
        run: |
          subject_token=$(curl -fsS -G "$ACTIONS_ID_TOKEN_REQUEST_URL" \
            --data-urlencode "audience=${TOKEN_ENDPOINT%/api/token}" \
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r '.value')
          echo "::add-mask::$subject_token"

          access_token=$(curl -fsS -X POST "$TOKEN_ENDPOINT" \
            --data-urlencode 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange' \
            --data-urlencode "subject_token=$subject_token" \
            --data-urlencode 'subject_token_type=urn:ietf:params:oauth:token-type:id_token' \
            --data-urlencode "audience=$APP_ID" | jq -r '.access_token')
          echo "::add-mask::$access_token"
          echo "access-token=$access_token" >> "$GITHUB_OUTPUT"

      - name: Call GitHub as the app
        run: node scripts/as-app.mjs
        env:
          APP_TOKEN: ${{ steps.app.outputs.access-token }}
```

```js
// scripts/as-app.mjs
import { Octokit } from '@octokit/rest'

const { APP_TOKEN, GITHUB_REPOSITORY } = process.env
const [owner, repo] = GITHUB_REPOSITORY.split('/')

const octokit = new Octokit({ auth: APP_TOKEN })

const { data: issue } = await octokit.rest.issues.create({
  owner,
  repo,
  title: 'Created by the GitHub App via OIDC',
})
console.log(`Created ${issue.html_url}`)
```

## Proxy API

The service can also forward requests for you without ever handing out a GitHub token:

```
https://github-app-manager.vercel.app/api/<appId>/<github-api-path>
Authorization: Bearer <GitHub Actions OIDC token>
```

Point Octokit's `baseUrl` at `/api/<appId>` and use the OIDC token as auth. The same workflow rules apply.

### Notes

- **Token lifetime:** installation tokens last up to one hour (see `expires-in`). Exchange a new one in each job rather than sharing one across a workflow.
- **Permissions:** the token only has the permissions configured on the matching workflow rule. A call that needs more fails with GitHub's usual `403`/`404`.
- **Repositories:** the token can only reach the repositories listed on the matching workflow rule (`["*"]` means every repository in the installation).
- **Using the actions from other repositories:** `uses: din-vin/github-token…@main` works from any repository only if this repository is public. If it's private, allow access under **Settings → Actions → General → Access**, or copy the inline step instead. Pin to a tag or commit SHA rather than `@main` for stable workflows.
- **Debugging:** every response includes an `x-trace-id` header. Include it when reporting a failed call.

## Development

```bash
pnpm install
pnpm dev
```
