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

## Using Octokit from a workflow

### With `actions/github-script`

`actions/github-script` already ships an Octokit client. Request the OIDC token in one step, then pass it in as `github-token` and point `base-url` at the proxy.

```yaml
name: Label issue as app

on:
  issues:
    types: [opened]

permissions:
  id-token: write   # required to request the OIDC token
  contents: read

env:
  PROXY_URL: https://github-app-manager.vercel.app
  APP_ID: "123456"

jobs:
  label:
    runs-on: ubuntu-latest
    steps:
      - name: Get OIDC token
        id: oidc
        uses: actions/github-script@v7
        with:
          script: |
            const token = await core.getIDToken(process.env.PROXY_URL)
            core.setSecret(token)
            core.setOutput('token', token)

      - name: Call GitHub as the app
        uses: actions/github-script@v7
        with:
          github-token: ${{ steps.oidc.outputs.token }}
          base-url: ${{ env.PROXY_URL }}/api/${{ env.APP_ID }}
          script: |
            await github.rest.issues.addLabels({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
              labels: ['triage'],
            })
```

### With `@octokit/rest` in a Node script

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
      - run: npm install @actions/core @octokit/rest
      - run: node scripts/as-app.mjs
        env:
          PROXY_URL: https://github-app-manager.vercel.app
          APP_ID: "123456"
```

```js
// scripts/as-app.mjs
import * as core from '@actions/core'
import { Octokit } from '@octokit/rest'

const { PROXY_URL, APP_ID, GITHUB_REPOSITORY } = process.env
const [owner, repo] = GITHUB_REPOSITORY.split('/')

// The audience must match what the proxy expects for this app.
const oidcToken = await core.getIDToken(PROXY_URL)

const octokit = new Octokit({
  auth: oidcToken,
  baseUrl: `${PROXY_URL}/api/${APP_ID}`,
})

const { data: issue } = await octokit.rest.issues.create({
  owner,
  repo,
  title: 'Created by the GitHub App via OIDC',
})
core.info(`Created ${issue.html_url}`)
```

### Notes

- **Token lifetime:** GitHub OIDC tokens are short-lived. Request a new one in each job, or before long-running steps, instead of reusing one across a whole workflow.
- **Auth header:** Octokit sends JWT tokens as `Authorization: bearer <token>`, which the proxy accepts. Don't add a `token` prefix yourself.
- **Permissions:** the installation token only has the permissions configured on the matching workflow rule. A call that needs more fails with GitHub's usual `403`/`404`.
- **Repositories:** the token can only reach the repositories listed on the matching workflow rule (`["*"]` means every repository in the installation).
- **Debugging:** every response includes an `x-trace-id` header. Include it when reporting a failed call.

## Development

```bash
pnpm install
pnpm dev
```
