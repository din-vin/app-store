# App Store

Lets GitHub Actions workflows act as one of your GitHub Apps, without storing an app private key or a personal access token in the repository.

A workflow presents its short-lived GitHub OIDC token. The service verifies it (issuer, audience, and the calling workflow against the app's rules) and issues a GitHub App installation token limited to the permissions and repositories that rule grants.

## Quick start

1. Sign in at [github-app-store.vercel.app](https://github-app-store.vercel.app) with GitHub and create an app for your account or an organization you administer. Its private key goes into Vercel KMS.
2. Install the app on the repositories it should reach.
3. Allow your workflow to use it, on the app's page or [in the rules repository](#rules-in-a-repository).
4. Use it in the workflow:

```yaml
permissions:
  id-token: write

steps:
  - uses: din-vin/app-store/actions/cli@main
    with:
      app-id: "123456"
      run: gh api /installation/repositories --jq '.repositories[].full_name'
```

## Service address and audience

| | Value |
| --- | --- |
| Address | `https://github-app-store.vercel.app` |
| Audience (`aud`) | `https://github-app-manager.vercel.app` |

They differ because the service moved and kept its old audience. The old address, `github-app-manager.vercel.app`, only redirects to the new one. A client that doesn't follow redirects fails there, and `curl -L` drops the `Authorization` header on the way. Call the new address and ask for the audience above.

## Token exchange API

The endpoint follows [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693).

```
POST https://github-app-store.vercel.app/api/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<GitHub Actions OIDC token>
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
&requested_token_type=urn:ietf:params:oauth:token-type:access_token
&audience=https://github-app-manager.vercel.app
&app_id=<GitHub App ID>
&installation_id=<installation ID>
```

| Parameter | Required | Description |
| --- | --- | --- |
| `grant_type` | yes | `urn:ietf:params:oauth:grant-type:token-exchange` |
| `subject_token` | yes | The workflow's OIDC token. Its `aud` must be `https://github-app-manager.vercel.app`, unless the app has its own audience configured. |
| `subject_token_type` | yes | `urn:ietf:params:oauth:token-type:id_token` (`…:jwt` is also accepted). |
| `requested_token_type` | no | `urn:ietf:params:oauth:token-type:access_token` |
| `audience` | no | This token service (the OIDC token's `aud`). If sent, it must match. |
| `app_id` | yes | The GitHub App ID. |
| `permissions` | no | `all` asks for every permission the installation has. It is refused unless the workflow rule grants that. Leave it out to get the rule's permissions. |
| `installation_id` | no | Installation to issue the token for. It must match the workflow rule's `installations`: `own` (the default) is the calling repository's account, `*` is every installation of the app, and a list is account-login globs such as `gh-*`. An app pin (`installationId` or `installationOwner`) still narrows that set. Defaults to the pin, else the installation on the calling repository. |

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

The `access_token` is a normal installation token, so it works directly against `https://api.github.com`, with `gh`, and with Octokit. The job needs `permissions: id-token: write` to request the OIDC token.

Errors use the OAuth error format, for example `{"error": "access_denied", "error_description": "No workflow rule matches …"}`. Codes: `unsupported_grant_type`, `invalid_request` (missing or invalid parameter or subject token), `invalid_target` (unknown app, audience mismatch, installation not allowed or app not installed), `access_denied` (`403`, the workflow rules don't allow it), `server_error` (`502`, GitHub could not issue the token). The endpoints that take a Bearer token answer `401` with `invalid_token` when the token is missing or invalid.

### List installations

Both endpoints authenticate with the workflow's OIDC token as a Bearer token. The same workflow-rule checks as the token exchange apply, and the rows are the installations a token can be issued for. Each rule's `installations` selects the calling account (`own`, the default), every installation (`*`), or account-login globs. An env-configured `installationId` or `installationOwner` narrows that set further. No app JWT is ever handed out.

#### All apps

```
GET https://github-app-store.vercel.app/api/installations
Authorization: Bearer <GitHub Actions OIDC token>
```

Returns one flat row per installation, across every app whose workflow rule allows this caller. Apps whose rules don't match are left out, and so are apps with their own audience configured. Each row is `app_id` and `installation_id`:

```json
[
  { "app_id": "123456", "installation_id": 4567, "account": { "login": "acme", "type": "Organization" }, "repository_selection": "all", "permissions": { "contents": "read" } },
  { "app_id": "789012", "installation_id": 8910, "account": { "login": "octo", "type": "User" }, "repository_selection": "selected", "permissions": { "issues": "write" } }
]
```

#### One app

```
GET https://github-app-store.vercel.app/api/apps/<app_id>/installations
Authorization: Bearer <GitHub Actions OIDC token>
```

Returns that app's installations in the same flat shape. Errors use the same OAuth error format as the token exchange.

```json
[
  { "app_id": "123456", "installation_id": 4567, "account": { "login": "acme", "type": "Organization" }, "repository_selection": "all", "permissions": { "contents": "read" } }
]
```

## Actions

This repository provides four actions. All of them request the OIDC token and call the service for you. None of them change `GITHUB_TOKEN` or export environment variables, so the rest of the job keeps the normal workflow token.

| Action | Use it to |
| --- | --- |
| `din-vin/app-store/actions/token@main` | Get the app token as a masked step output. |
| `din-vin/app-store/actions/cli@main` | Run a shell script with `gh` authenticated as the app. |
| `din-vin/app-store/actions/nodejs@main` | Run JavaScript with an Octokit client authenticated as the app. |
| `din-vin/app-store/actions/installations@main` | Output the installations of every app the workflow may use (or one app), ready for a job matrix. |

Each action runs the exchange inline in its own `action.yml`, with no shared scripts.

Common inputs:

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `app-id` | yes (optional for `installations`) | | The GitHub App ID. |
| `installation-id` | no | configured / calling repo | Installation to issue the token for. Not used by `installations`. |
| `token-endpoint` | no | `https://github-app-manager.vercel.app/api/token` | Token exchange endpoint. The default is the old address: `token`, `cli` and `nodejs` follow its redirect, `installations` does not and needs [both settings below](#installations-din-vinapp-storeactionsinstallations). |
| `audience` | no | endpoint origin | `aud` for the OIDC token. Set it when you change `token-endpoint`, or if the app has its own audience configured. |
| `permissions` | no | the rule's | `all` asks for every permission the installation has. Refused unless the rule grants that. Not used by `installations`. |
| `protection-bypass` | no | | Vercel protection bypass secret, for protected preview deployments. Not used by `installations`. |

### Exchange: `din-vin/app-store/actions/token`

Outputs the token, masked in logs. It's only available where you reference it, so pass it to the steps that need it.

| Output | Description |
| --- | --- |
| `access-token` | GitHub App installation token. |
| `expires-in` | Seconds until it expires. |
| `scope` | Granted permissions, as `name:level` separated by spaces. |

```yaml
- name: Get app token
  id: app
  uses: din-vin/app-store/actions/token@main
  with:
    app-id: "123456"

- name: Use it in one step
  run: gh issue list
  env:
    GH_TOKEN: ${{ steps.app.outputs.access-token }}
```

To give every later step the app token, set it at the job level yourself, for example `echo "GH_TOKEN=${{ steps.app.outputs.access-token }}" >> "$GITHUB_ENV"`.

### gh CLI: `din-vin/app-store/actions/cli`

Runs `run` with `GH_TOKEN` set to the app token, for that step only.

```yaml
- uses: din-vin/app-store/actions/cli@main
  with:
    app-id: "123456"
    run: |
      gh repo list ${{ github.repository_owner }} --limit 20
      gh issue create --title "Opened by the app" --body "Hello"
```

### Octokit: `din-vin/app-store/actions/nodejs`

Runs `run` through `actions/github-script` with an Octokit client authenticated as the app. `octokit` (also `github`), `context`, `core`, `exec`, `glob`, `io` and `require` are available. The returned value becomes the `result` output, as JSON unless you set `result-encoding: string`.

```yaml
- id: repos
  uses: din-vin/app-store/actions/nodejs@main
  with:
    app-id: "123456"
    run: |
      const { data } = await octokit.rest.apps.listReposAccessibleToInstallation()
      return data.repositories.map((r) => r.full_name)

- run: echo '${{ steps.repos.outputs.result }}'
```

### Installations: `din-vin/app-store/actions/installations`

Outputs the installations the workflow may get tokens for. Leave out `app-id` to list them across every app, or set it to list one app's. Every entry has the same shape, so it plugs straight into `matrix.include` and runs one job per installation.

Set `token-endpoint` and `audience` as shown. With the defaults this action stops with `HTTP 307`, because it doesn't follow the redirect from the old address.

```yaml
jobs:
  installations:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    outputs:
      installations: ${{ steps.list.outputs.installations }}
      count: ${{ steps.list.outputs.count }}
    steps:
      - id: list
        uses: din-vin/app-store/actions/installations@main
        with:
          token-endpoint: https://github-app-store.vercel.app/api/token
          audience: https://github-app-manager.vercel.app

  per-installation:
    needs: installations
    if: needs.installations.outputs.count != '0'
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.installations.outputs.installations) }}
    name: ${{ matrix.account.login }} (app ${{ matrix.app_id }})
    steps:
      - uses: din-vin/app-store/actions/cli@main
        with:
          app-id: ${{ matrix.app_id }}
          installation-id: ${{ matrix.installation_id }}
          run: gh api /installation/repositories --jq '.repositories[].full_name'
```

| Output | Description |
| --- | --- |
| `installations` | JSON array of `{ app_id, installation_id, account: { login, type }, repository_selection, permissions }`. |
| `count` | Number of installations. |

## Without the actions: inline exchange step

Call the endpoint from a plain `run` step and output the token. Then set it in `env` of only the step that uses Octokit, under a name other than `GITHUB_TOKEN` (here `APP_TOKEN`), so other steps keep the normal workflow token.

```yaml
permissions:
  id-token: write
  contents: read

env:
  TOKEN_ENDPOINT: https://github-app-store.vercel.app/api/token
  TOKEN_AUDIENCE: https://github-app-manager.vercel.app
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
            --data-urlencode "audience=$TOKEN_AUDIENCE" \
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r '.value')
          echo "::add-mask::$subject_token"

          access_token=$(curl -fsS -X POST "$TOKEN_ENDPOINT" \
            --data-urlencode 'grant_type=urn:ietf:params:oauth:grant-type:token-exchange' \
            --data-urlencode "subject_token=$subject_token" \
            --data-urlencode 'subject_token_type=urn:ietf:params:oauth:token-type:id_token' \
            --data-urlencode "audience=$TOKEN_AUDIENCE" \
            --data-urlencode "app_id=$APP_ID" | jq -r '.access_token')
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

## Notes

- **Token lifetime:** installation tokens last up to one hour (see `expires-in`). Exchange a new one in each job rather than sharing one across a workflow.
- **Permissions:** the token only has the permissions configured on the matching workflow rule. A call that needs more fails with GitHub's usual `403`/`404`.
- **Repositories:** the token can only reach the repositories listed on the matching workflow rule (`["*"]` means every repository in the installation).
- **Callers:** a workflow rule matches the `job_workflow_ref` claim, which names the workflow file. A reusable workflow has the same `job_workflow_ref` in every repository that calls it, so each rule also limits which repositories may run it through `callers`. The default, `owner`, accepts only repositories of the account that owns the workflow file. Use a list of `owner/repo` globs (for example `["acme/*", "partner/deploy"]`) to allow other accounts, or `"*"` for any repository.
- **Repository IDs:** each rule also requires the numeric GitHub `repository_id` values allowed to run it. Obtain them with `gh api repos/OWNER/REPO --jq .id` and configure them alongside the caller name filter. The service checks this signed OIDC claim as well as repository names, so deleting and recreating a repository with the same name does not preserve access. Existing rules without IDs deny requests until updated.
- **Using the actions from other repositories:** `uses: din-vin/app-store/actions/…@main` works from any repository only if this repository is public. If it's private, allow access under **Settings → Actions → General → Access**, or copy the inline step instead. Pin to a tag or commit SHA rather than `@main` for stable workflows.
- **Calling GitHub:** the service only issues tokens. Requests go straight from the workflow to `https://api.github.com` with the issued token; nothing is forwarded through this service.
- **Debugging:** every token endpoint response includes an `x-trace-id` header. Include it when reporting a failed exchange.


## GitHub sign-in

People sign in with GitHub through the `github/app-store` [Vercel Connect](https://vercel.com/docs/connect) connector, so this project holds no GitHub client secret. Attach the connector to this project and set `SESSION_SECRET` in each environment to at least 32 random characters. It encrypts the session cookie. Create one with `openssl rand -base64 32`.

The first sign-in can ask twice: once to sign in, and once to let the service read the person's organizations. Vercel Connect keeps the second approval, so later sign-ins skip it. A GitHub token is only used if it belongs to the account that signed in.

Only the owner of an account or an active admin of an organization may manage its apps. This is checked with GitHub on every page load. An organization that GitHub does not confirm is left out.

## Keys in Vercel KMS

Attach the `vercel/kms` [Vercel Connect](https://vercel.com/docs/connect) connector to this project with permission to create KMS keys. The service uses that connector directly; no connector environment variable is needed. A new app's private key then goes straight into Vercel KMS as `github-app-<app id>`, usable only by this project in the environment that created it, and is not kept in the database. The service signs with its own deployment identity, so signing needs no token.

If KMS refuses a new key, the key is kept encrypted in the database, because GitHub hands it out only once. The app's page shows where its key is, and [the migration](#moving-existing-rules-and-keys) moves it. The stored copy is removed only after GitHub accepts a signature made in KMS. A version of this service without KMS support cannot sign for an app whose key was moved.

## Rules in a repository

By default the workflow rules are edited on each app's page and stored in the database. To keep them as files, where access changes through commits and pull requests, set:

| Variable | Value |
| --- | --- |
| `RULES_REPO` | `owner/repo` that holds the rules. |
| `RULES_REF` | Optional branch. Defaults to `main`. |

The repository is read through the `github/app-store` [Vercel Connect](https://vercel.com/docs/connect) connector. Attach it to this project and install its GitHub App on that repository only, with `contents: read`. Each token is limited to reading that repository.

`apps/<app id>.yaml` holds all the rules of one app:

```yaml
name: My app # optional, for readers
owner: acme # the account that owns the app
workflows:
  acme/tools/.github/workflows/visibility.yml@refs/heads/main:
    repositoryIds: ["123456789"] # which repositories may run it; quote the IDs
    callers: [acme/caller] # owner (default), "*", or a list
    installations: "*" # own (default), "*", or a list of accounts
    repositories: ["*"]
    permissions: # or "*" for every permission the installation has
      metadata: read
      administration: write
```

- A file replaces all of that app's database rules, and its page becomes read-only. An app without a file keeps its database rules, so to deny everything use `workflows: {}` rather than deleting the file.
- If the repository can't be read, or a file is invalid or names another owner than the app has now, requests are denied. They never fall back to the database rules.
- A change applies within about a minute.
- **Anyone who can push to that branch decides who gets tokens.** Protect it.
- The app's page shows its current rules as a file, ready to commit.

### Moving existing rules and keys

A workflow on the `RULES_REF` branch of the rules repository, started by hand, can move what is still in the database through `/api/migrate`. Nothing else moves rules or keys. It authenticates with its OIDC token as a Bearer token, like the installation endpoints. `owners` names the accounts whose apps are included.

| Endpoint | What it does |
| --- | --- |
| `GET /api/migrate?owners=acme` | Returns a rules file for each app that has database rules and no file yet, and says where each app's key is. Rules without repository IDs grant nothing and can't be written to a file, so they are listed under `skipped`. If such a rule also denies a workflow that another rule would allow, the app fails instead, until you complete or delete the rule. |
| `POST /api/migrate?owners=acme` | Moves each app's key into Vercel KMS. An app that fails keeps its stored key. Safe to run again. If a run was cut off between the import and the check, delete that app's `github-app-<id>` key in KMS first, but only while the app's page still says its key is in the database. |

## CI smoke URLs

OIDC **scenarios run in this repo** (`test-sanity.yml` and the other `test-*.yml` workflows). `gh-app-tests` only provides fixture repos:

| Fixture | Role |
| --- | --- |
| `gh-app-tests/private-repo` | private contents / issues allow |
| `gh-app-tests/restricted-repo` | cross-repo deny / allow |
| `gh-app-tests/public-repo` | public contrast |

Vercel already creates a **GitHub Deployment** for each deploy: environment `Preview` or `Production` (same names as Vercel) and `environment_url` set to the Vercel URL.

`Sanity` (`test-sanity.yml`) waits for that GitHub Deployment, tests the Vercel URL, and writes the check result back onto the same deployment (`log_url` = the Actions run). It still publishes the `Sanity` commit status used as the Vercel Deployment Check. Jobs that need an environment use GitHub `Preview` / `Production` with `deployment: false`, so Actions does not create a second deployment. Fork PRs are skipped. Scenario jobs publish `report.json` / JUnit; actions scenarios exercise `./actions/token` + `./actions/cli`.

## Release

GitHub Actions → **release** (workflow dispatch) on `main`:

1. **preview Sanity** — runs in-repo `test-sanity.yml` against `github-app-store-preview.vercel.app`
2. **tag + GitHub Release** — creates `vX.Y.Z` and moving major tag (`v1`, …) for pinning `uses: din-vin/app-store/actions/…@vX.Y.Z`
3. **post-prod oidc smoke** — exchanges against production (app `6220512`, `metadata:read`) and asserts allow/deny

Preview deploys need `VERCEL_AUTOMATION_BYPASS_SECRET` for protected Preview URLs.

## Settings

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres database with the apps, and with the rules that are not in a repository. |
| `CREDENTIALS_ENCRYPTION_KEY` | yes | At least 32 characters. Encrypts the app secrets kept in the database. |
| `SESSION_SECRET` | for sign-in | At least 32 random characters. See [GitHub sign-in](#github-sign-in). |
| `OIDC_AUDIENCE` | no | The audience workflows must ask for. Defaults to the service's own address. |
| `APP_BASE_URL` | no | The service's public address. Defaults to the one Vercel provides. |
| `RULES_REPO`, `RULES_REF` | no | See [Rules in a repository](#rules-in-a-repository). |
| `GITHUB_APPS` | no | Apps configured without the database, as JSON. The [home page](https://github-app-store.vercel.app) shows the format. |

The project also needs the `github/app-store` and `vercel/kms` Vercel Connect connectors.

## Development

```bash
pnpm install
pnpm dev
pnpm test
```
