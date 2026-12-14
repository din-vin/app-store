# GitHub App Manager

Lets GitHub Actions workflows call the GitHub API as one of your GitHub Apps, without storing an app private key or a personal access token in the repository.

A workflow sends its short-lived GitHub OIDC token to this service. The service checks the token (issuer, audience, and the calling workflow against the app's rules), mints an installation token limited to the permissions that rule grants, and forwards the request to `https://api.github.com`. The installation token never leaves the service.

## How the API works

```
https://github-app-manager.vercel.app/api/<appId>/<github-api-path>
Authorization: Bearer <GitHub Actions OIDC token>
```

- `<appId>` is the numeric GitHub App ID shown on the app's page in this dashboard.
- `<github-api-path>` is any GitHub REST path, for example `/repos/acme/infra/issues`.
- The OIDC token's `aud` must be the service URL, `https://github-app-manager.vercel.app`, unless the app has its own `audience` configured.
- The job needs `permissions: id-token: write` to request an OIDC token.
- Requests that don't match a workflow rule get `403` with the reason in the body.

Because the proxy speaks the GitHub REST API, Octokit works unchanged: point `baseUrl` at `/api/<appId>` and use the OIDC token as the auth token.

The token only works through the proxy. Calling `api.github.com` directly with it fails, so always pair it with the proxy base URL.

## Login action

This repository is also a GitHub Action. It requests the OIDC token, masks it in logs, and returns the token and the proxy base URL for your app.

```yaml
- name: Log in as the app
  id: app
  uses: din-vin/github-token@main
  with:
    app-id: "123456"
```

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `app-id` | yes | | Numeric GitHub App ID from the dashboard. |
| `url` | no | `https://github-app-manager.vercel.app` | Service URL. |
| `audience` | no | same as `url` | Only set this if the app has its own audience configured. |
| `export-env` | no | `false` | Also set `GITHUB_APP_TOKEN` and `GITHUB_APP_API_URL` for later steps in the job. |

| Output | Description |
| --- | --- |
| `token` | Token to use as the GitHub token. |
| `api-url` | Base URL for API calls as the app (`<url>/api/<app-id>`). |

The action never changes `GITHUB_TOKEN`, so other steps and actions in the job, such as `actions/checkout` and `gh`, keep using the normal workflow token. Only the step that should act as the app receives the app token, through its own `env` or `with` set from the step outputs.

### With `actions/github-script`

```yaml
name: Label issue as app

on:
  issues:
    types: [opened]

permissions:
  id-token: write   # required to request the OIDC token
  contents: read

jobs:
  label:
    runs-on: ubuntu-latest
    steps:
      - name: Log in as the app
        id: app
        uses: din-vin/github-token@main
        with:
          app-id: "123456"

      - name: Call GitHub as the app
        uses: actions/github-script@v7
        with:
          github-token: ${{ steps.app.outputs.token }}
          base-url: ${{ steps.app.outputs.api-url }}
          script: |
            await github.rest.issues.addLabels({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
              labels: ['triage'],
            })
```

### With `@octokit/rest` in a Node script

Only the script step gets the app token, as `GITHUB_TOKEN` in its own `env`. The rest of the job keeps the normal workflow token. You don't need `@actions/core`.

```yaml
permissions:
  id-token: write
  contents: read

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install @octokit/rest

      - name: Log in as the app
        id: app
        uses: din-vin/github-token@main
        with:
          app-id: "123456"

      - name: Call GitHub as the app
        run: node scripts/as-app.mjs
        env:
          GITHUB_TOKEN: ${{ steps.app.outputs.token }}
          GITHUB_APP_API_URL: ${{ steps.app.outputs.api-url }}
```

```js
// scripts/as-app.mjs
import { Octokit } from '@octokit/rest'

const { GITHUB_TOKEN, GITHUB_APP_API_URL, GITHUB_REPOSITORY } = process.env
const [owner, repo] = GITHUB_REPOSITORY.split('/')

const octokit = new Octokit({ auth: GITHUB_TOKEN, baseUrl: GITHUB_APP_API_URL })

const { data: issue } = await octokit.rest.issues.create({
  owner,
  repo,
  title: 'Created by the GitHub App via OIDC',
})
console.log(`Created ${issue.html_url}`)
```

## Without the action: inline token step

To avoid depending on the action, get the token in a plain `run` step and pass it to later steps as `GITHUB_TOKEN`.

```yaml
permissions:
  id-token: write
  contents: read

env:
  PROXY_URL: https://github-app-manager.vercel.app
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

      - name: Get app token
        id: token
        run: |
          token=$(curl -fsS -G "$ACTIONS_ID_TOKEN_REQUEST_URL" \
            --data-urlencode "audience=$PROXY_URL" \
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r '.value')
          echo "::add-mask::$token"
          echo "token=$token" >> "$GITHUB_OUTPUT"

      - name: Call GitHub as the app
        run: node scripts/as-app.mjs
        env:
          GITHUB_TOKEN: ${{ steps.token.outputs.token }}
          GITHUB_APP_API_URL: ${{ env.PROXY_URL }}/api/${{ env.APP_ID }}
```

```js
// scripts/as-app.mjs
import { Octokit } from '@octokit/rest'

const { GITHUB_TOKEN, GITHUB_APP_API_URL, GITHUB_REPOSITORY } = process.env
const [owner, repo] = GITHUB_REPOSITORY.split('/')

const octokit = new Octokit({ auth: GITHUB_TOKEN, baseUrl: GITHUB_APP_API_URL })

const { data: issue } = await octokit.rest.issues.create({
  owner,
  repo,
  title: 'Created by the GitHub App via OIDC',
})
console.log(`Created ${issue.html_url}`)
```

The same `steps.token.outputs.token` also works as `github-token` for `actions/github-script`, together with `base-url: ${{ env.PROXY_URL }}/api/${{ env.APP_ID }}`.

### Notes

- **Token lifetime:** GitHub OIDC tokens are short-lived. Request a new one in each job, or before long-running steps, instead of reusing one across a whole workflow.
- **Auth header:** Octokit sends JWT tokens as `Authorization: bearer <token>`, which the proxy accepts. Don't add a `token` prefix yourself.
- **Permissions:** the installation token only has the permissions configured on the matching workflow rule. A call that needs more fails with GitHub's usual `403`/`404`.
- **Repositories:** the token can only reach the repositories listed on the matching workflow rule (`["*"]` means every repository in the installation).
- **Using the action from other repositories:** `uses: din-vin/github-token@main` works from any repository only if this repository is public. If it's private, allow access under **Settings → Actions → General → Access**, or copy the inline step instead. Pin to a tag or commit SHA rather than `@main` for stable workflows.
- **Debugging:** every response includes an `x-trace-id` header. Include it when reporting a failed call.

## Development

```bash
pnpm install
pnpm dev
```
