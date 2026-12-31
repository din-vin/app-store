# GitHub App Store

Lets GitHub Actions workflows act as one of your GitHub Apps, without storing an app private key or a personal access token in the repository.

A workflow presents the short-lived OIDC token that GitHub Actions gives it. The service checks that token against the app's rules and returns a GitHub App installation token, limited to the repositories and permissions the matching rule grants. The workflow then calls GitHub directly with it.

- [Get started](#get-started)
- [Workflow rules](#workflow-rules)
- [Actions](#actions)
- [API](#api)
- [Good to know](#good-to-know)
- [Run your own](#run-your-own)
- [Development](#development)

## Get started

1. Sign in with GitHub at [github-app-store.vercel.app](https://github-app-store.vercel.app).
2. [Create a GitHub App](https://github-app-store.vercel.app/apps/new) for your account or an organization you administer, and choose its permissions. GitHub asks you to confirm, and then to install the app.
3. On the app's page, add a rule for the workflow that may use it. See [Workflow rules](#workflow-rules).
4. Use the app in that workflow. The job needs `id-token: write`:

```yaml
jobs:
  issues:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - uses: din-vin/app-store/actions/cli@v0
        with:
          app-id: "123456"
          run: gh issue list --repo ${{ github.repository }}
```

## Workflow rules

A workflow that matches no rule gets no token. Each rule has:

| Field | Required | Description |
| --- | --- | --- |
| Workflow | yes | The workflow file and branch or tag, as `owner/repo/.github/workflows/file.yml@refs/heads/main`. It is matched against the `job_workflow_ref` claim, so for a reusable workflow it names the shared file, not its caller. `*` matches within one path segment and `**` matches anything. An exact match is preferred over a pattern. |
| `repositoryIds` | yes | Numeric IDs of the repositories that may run the workflow. Get one with `gh api repos/OWNER/REPO --jq .id`. A repository that is deleted and created again under the same name gets a new ID, so it loses access. |
| `callers` | no | Names of the repositories that may run the workflow, checked as well as the IDs. `owner` (the default) is any repository of the account that owns the workflow file, `"*"` is any repository, and a list holds patterns such as `["acme/*", "partner/deploy"]`. Set it when a repository of another account calls a reusable workflow. |
| `installations` | no | The accounts a token can be issued for. `own` (the default) is the account of the calling repository, `"*"` is every installation of the app, and a list holds account patterns such as `["acme", "gh-*"]`. |
| `repositories` | yes | What the token can reach: `["*"]` for every repository in the installation, or a list of names without the owner. |
| `permissions` | yes | The token's permissions, as `name: read`, `write` or `admin`. `"*"` grants every permission the installation has. |

Edit rules on the app's page, or [keep them as files in a repository](#rules-in-a-repository).

## Actions

| Action | Use it to |
| --- | --- |
| [`din-vin/app-store/actions/cli`](#gh-cli) | Run a shell script with `gh` authenticated as the app. |
| [`din-vin/app-store/actions/nodejs`](#octokit) | Run JavaScript with an Octokit client authenticated as the app. |
| [`din-vin/app-store/actions/token`](#token) | Get the app token as a masked step output. |
| [`din-vin/app-store/actions/installations`](#installations) | List the installations the workflow may use, ready for a job matrix. |

They request the OIDC token and call the service for you. None of them change `GITHUB_TOKEN` or export environment variables, so the rest of the job keeps the normal workflow token.

`@v0` follows the latest `v0` release. To rule out unexpected changes, pin a commit SHA instead.

Inputs:

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `app-id` | yes (optional for `installations`) | | The GitHub App ID. |
| `run` | yes, for `cli` and `nodejs` | | The script to run. |
| `installation-id` | no | the calling repository's installation | Installation to issue the token for. Not used by `installations`. |
| `permissions` | no | the rule's permissions | `all` asks for every permission the installation has. It is refused unless the rule grants them all. Not used by `installations`. |
| `result-encoding` | no | `json` | `nodejs` only. How `result` is encoded: `json` or `string`. |
| `token-endpoint` | no | this service | Token exchange endpoint. |
| `audience` | no | origin of `token-endpoint` | The OIDC token's `aud`. If you set `token-endpoint` to `https://github-app-store.vercel.app/api/token`, set this to `https://github-app-manager.vercel.app`. |
| `protection-bypass` | no | | Vercel protection bypass secret, for protected preview deployments. Not used by `installations`. |

### gh CLI

Runs `run` with `GH_TOKEN` set to the app token, for that step only. Outputs `scope`, the granted permissions.

```yaml
- uses: din-vin/app-store/actions/cli@v0
  with:
    app-id: "123456"
    run: |
      gh repo list ${{ github.repository_owner }} --limit 20
      gh issue create --repo ${{ github.repository }} --title "Opened by the app" --body "Hello"
```

### Octokit

Runs `run` through `actions/github-script`. `octokit` (also `github`), `context`, `core`, `exec`, `glob`, `io` and `require` are available. The returned value becomes the `result` output, and `scope` holds the granted permissions.

```yaml
- id: repos
  uses: din-vin/app-store/actions/nodejs@v0
  with:
    app-id: "123456"
    run: |
      const { data } = await octokit.rest.apps.listReposAccessibleToInstallation()
      return data.repositories.map((r) => r.full_name)

- run: echo "$REPOS"
  env:
    REPOS: ${{ steps.repos.outputs.result }}
```

### Token

Outputs the token, masked in logs. Pass it only to the steps that need it.

```yaml
- name: Get app token
  id: app
  uses: din-vin/app-store/actions/token@v0
  with:
    app-id: "123456"

- name: Use it in one step
  run: gh issue list --repo ${{ github.repository }}
  env:
    GH_TOKEN: ${{ steps.app.outputs.access-token }}
```

| Output | Description |
| --- | --- |
| `access-token` | GitHub App installation token. |
| `expires-in` | Seconds until it expires. |
| `scope` | Granted permissions, as `name:level` separated by spaces. |

### Installations

Lists the installations the workflow may get tokens for, across every app or, with `app-id`, for one app. `v0.1.0` needs `token-endpoint` and `audience` set as below, because its default address only redirects. Later versions don't.

This runs one job per installation:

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
        uses: din-vin/app-store/actions/installations@v0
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
      - uses: din-vin/app-store/actions/cli@v0
        with:
          app-id: ${{ matrix.app_id }}
          installation-id: ${{ matrix.installation_id }}
          run: gh api /installation/repositories --jq '.repositories[].full_name'
```

| Output | Description |
| --- | --- |
| `installations` | JSON array of `{ app_id, installation_id, account: { login, type }, repository_selection, permissions }`. |
| `count` | Number of installations. |

## API

The service is at `https://github-app-store.vercel.app`. The older address `https://github-app-manager.vercel.app` redirects there, and it is still the audience: request the OIDC token with `aud` set to `https://github-app-manager.vercel.app`.

### Exchange a token

`POST /api/token` follows [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693).

```
POST https://github-app-store.vercel.app/api/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<GitHub Actions OIDC token>
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
&app_id=<GitHub App ID>
```

| Parameter | Required | Description |
| --- | --- | --- |
| `grant_type` | yes | `urn:ietf:params:oauth:grant-type:token-exchange` |
| `subject_token` | yes | The workflow's OIDC token. |
| `subject_token_type` | yes | `urn:ietf:params:oauth:token-type:id_token` (`…:jwt` is also accepted). |
| `app_id` | yes | The GitHub App ID. |
| `installation_id` | no | Installation to issue the token for. The rule's `installations` must allow it. Defaults to the installation on the calling repository. |
| `permissions` | no | `all` asks for every permission the installation has. It is refused unless the rule grants them all. |
| `requested_token_type` | no | `urn:ietf:params:oauth:token-type:access_token` |
| `audience` | no | If sent, it must match the OIDC token's `aud`. |

A JSON body with the same fields also works. Success (`200`):

```json
{
  "access_token": "ghs_…",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "Bearer",
  "expires_in": 3599,
  "scope": "contents:read issues:write"
}
```

The `access_token` is a normal installation token, so it works against `https://api.github.com`, with `gh`, and with Octokit.

### List installations

| Endpoint | Returns |
| --- | --- |
| `GET /api/installations` | The installations of every app whose rules allow this workflow. Other apps are left out, and so are apps with their own audience. |
| `GET /api/apps/<app_id>/installations` | The installations of one app. |

Send the OIDC token as `Authorization: Bearer <token>`. The same rules apply as for a token exchange, and only installations a token can be issued for are listed:

```json
[
  {
    "app_id": "123456",
    "installation_id": 4567,
    "account": { "login": "acme", "type": "Organization" },
    "repository_selection": "all",
    "permissions": { "contents": "read" }
  }
]
```

### Errors

Errors use the OAuth format, for example `{"error": "access_denied", "error_description": "Workflow is not allowed to use this GitHub App"}`.

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid_request` | 400 | A parameter is missing or invalid, or the OIDC token is not valid. |
| `unsupported_grant_type` | 400 | `grant_type` is not the token exchange one. |
| `invalid_target` | 400 | Unknown app, wrong audience, or the app is not installed or allowed there. |
| `invalid_token` | 401 | The Bearer token is missing or not valid (listing only). |
| `access_denied` | 403 | No rule allows this workflow, repository or permission request. |
| `server_error` | 500, 502 | The service or GitHub failed. |

Token and installation responses can carry an `x-trace-id` header. Include it when reporting a problem.

### Without the actions

Call the endpoint from a plain `run` step, then pass the token to only the step that needs it:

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
      - uses: actions/checkout@v7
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

## Good to know

- **Lifetime:** tokens last up to one hour. Exchange a new one in each job rather than sharing one across a workflow.
- **Missing access:** a call that needs more than the rule grants fails with GitHub's usual `403` or `404`.
- **Moved apps:** when an app is transferred to another owner, or its owner is renamed, its rules stop applying and need to be set up again.
- **Traffic:** the service only issues tokens. Workflows call `https://api.github.com` themselves.

## Run your own

The service is a Next.js app for Vercel with a Postgres database. The tables are described in [`lib/db/schema.ts`](lib/db/schema.ts); create them before the first start.

### Settings

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. |
| `CREDENTIALS_ENCRYPTION_KEY` | yes | At least 32 characters. Encrypts the app secrets kept in the database. |
| `SESSION_SECRET` | for the website | At least 32 random characters, different in each environment. Encrypts the session cookie. Create one with `openssl rand -base64 32`. |
| `APP_BASE_URL` | no | Public address of the service. Defaults to the Vercel production address. |
| `OIDC_AUDIENCE` | no | The `aud` that workflows must request. Defaults to the public address. |
| `OIDC_ISSUER` | no | Defaults to GitHub Actions, `https://token.actions.githubusercontent.com`. |
| `RULES_REPO`, `RULES_REF` | no | See [Rules in a repository](#rules-in-a-repository). |
| `GITHUB_APPS` | no | Apps configured without the website, as JSON. The site's home page shows the format. Each needs its key in `GITHUB_APP_<app id>_PRIVATE_KEY`. An app created on the website takes precedence. |

Attach two [Vercel Connect](https://vercel.com/docs/connect) connectors to the project: `github/app-store` for sign-in and the rules repository, and `vercel/kms` for app keys. The names are fixed in the code.

### GitHub sign-in

People sign in through the `github/app-store` connector, so this project holds no GitHub client secret.

The first sign-in can ask twice: once to sign in, and once to let the service read the person's organizations. Vercel Connect keeps the second approval, so later sign-ins skip it. A GitHub token is only used if it belongs to the account that signed in.

Only the owner of an account or an active admin of an organization may manage its apps. This is checked with GitHub on every page load. An organization that GitHub does not confirm is left out.

### Keys in Vercel KMS

Attach the `vercel/kms` [Vercel Connect](https://vercel.com/docs/connect) connector to this project with permission to create KMS keys. The service uses that connector directly; no connector environment variable is needed. A new app's private key then goes straight into Vercel KMS as `github-app-<app id>`, usable only by this project in the environment that created it, and is not kept in the database. The service signs with its own deployment identity, so signing needs no token.

If KMS refuses a new key, the key is kept encrypted in the database, because GitHub hands it out only once. The app's page shows where its key is, and [the migration](#moving-existing-rules-and-keys) moves it. The stored copy is removed only after GitHub accepts a signature made in KMS. A version of this service without KMS support cannot sign for an app whose key was moved.

### Rules in a repository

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

#### Moving existing rules and keys

A workflow on the `RULES_REF` branch of the rules repository, started by hand, can move what is still in the database through `/api/migrate`. Nothing else moves rules or keys. It authenticates with its OIDC token as a Bearer token, like the installation endpoints. `owners` names the accounts whose apps are included.

| Endpoint | What it does |
| --- | --- |
| `GET /api/migrate?owners=acme` | Returns a rules file for each app that has database rules and no file yet, and says where each app's key is. Rules without repository IDs grant nothing and can't be written to a file, so they are listed under `skipped`. If such a rule also denies a workflow that another rule would allow, the app fails instead, until you complete or delete the rule. |
| `POST /api/migrate?owners=acme` | Moves each app's key into Vercel KMS. An app that fails keeps its stored key. Safe to run again. If a run was cut off between the import and the check, delete that app's `github-app-<id>` key in KMS first, but only while the app's page still says its key is in the database. |

## Development

```bash
pnpm install
pnpm dev
pnpm test
```

The endpoint tests are skipped unless `TEST_DATABASE_URL` points to a scratch Postgres database that has the tables. **Their rows are deleted.**

### Tests in CI

`test-sanity.yml` runs the other `test-*.yml` workflows against each deployment. They exchange real OIDC tokens and use these repositories:

| Repository | Used for |
| --- | --- |
| `gh-app-tests/private-repo` | Allowed access to private contents and issues |
| `gh-app-tests/restricted-repo` | Access denied and allowed across repositories |
| `gh-app-tests/public-repo` | Comparison with a public repository |

It waits for the GitHub deployment that Vercel creates, tests its address, and writes the result back to that deployment and to the `Sanity` commit status, which Vercel uses as a deployment check. Pull requests from forks are skipped. Protected previews need the `VERCEL_AUTOMATION_BYPASS_SECRET` secret.

### Release

Merging to `main` deploys the service. To publish a new version of the actions, run the **release** workflow on `main`. It:

1. runs the tests against the preview site,
2. creates the tag `vX.Y.Z` with a GitHub release, and moves the major tag (such as `v0`),
3. checks that production allows and denies as expected.
