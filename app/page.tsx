import { CodeBlock } from '@/components/code-block'

const configExample = `GITHUB_APPS='{
  "123456": {
    "installationOwner": "acme",
    "workflows": {
      "acme/platform/.github/workflows/release.yml@refs/heads/main": {
        "repositoryIds": ["123456789"],
        "repositories": ["*"],
        "permissions": { "contents": "read", "checks": "write" },
        "installations": ["acme", "gh-*"]
      },
      "acme/platform/.github/workflows/lint.yml@refs/tags/v*": {
        "repositoryIds": ["123456789"],
        "repositories": ["platform", "infra"],
        "permissions": { "contents": "read" }
      }
    }
  },
  "789012": {
    "workflows": {
      "acme/infra/.github/workflows/deploy.yml@refs/heads/main": {
        "repositoryIds": ["987654321"],
        "repositories": ["infra"],
        "permissions": { "contents": "write", "pull_requests": "write" }
      }
    }
  }
}'
OIDC_AUDIENCE=https://github-app-manager.vercel.app
GITHUB_APP_123456_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\\n..."
GITHUB_APP_789012_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\\n..."`

const exchangeExample = `POST /api/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<GitHub Actions OIDC token>
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
&requested_token_type=urn:ietf:params:oauth:token-type:access_token
&audience=https://github-app-manager.vercel.app
&app_id=123456
&installation_id=4567`

const workflowExample = `permissions:
  id-token: write

steps:
  - name: Get app token
    id: app
    uses: din-vin/github-token/actions/token@main
    with:
      app-id: "123456"

  - name: Call GitHub as app 123456
    run: gh issue list --repo acme/infra
    env:
      GH_TOKEN: \${{ steps.app.outputs.access-token }}`

const options = [
  [
    'workflows',
    'Required. Map of job_workflow_ref -> rule. Exact keys match first, then patterns (* stays within a path segment, ** matches anything). Unmatched workflows are denied.',
  ],
  ['workflows[ref].repositoryIds', 'Required. Numeric GitHub repository IDs allowed to run the workflow, matched against the signed repository_id OIDC claim.'],
  ['workflows[ref].repositories', 'Required. ["*"] for every repository in the installation, or repository names (without owner).'],
  ['workflows[ref].permissions', 'Required, unless the token action sends permissions: all. An object of name to read, write, or admin. "*" or permissions: all asks for every permission the installation has, with no subset.'],
  ['workflows[ref].installations', 'Optional. "own" (default) is the calling account, "*" is every installation, or a list of account-login globs such as ["acme", "gh-*"].'],
  ['audience', 'Optional per-app aud; overrides OIDC_AUDIENCE.'],
  ['installationId', 'Optional fixed installation ID. Requests for any other installation_id are rejected.'],
  ['installationOwner', 'Optional org/user login. Only its installation is listed or issued for, and the workflow rule still has to allow that account.'],
]

export default function Page() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-10 px-6 py-16 text-foreground">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-sm text-muted-foreground">POST /api/token</p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight">GitHub App Token Exchange</h1>
        <p className="text-pretty leading-relaxed text-muted-foreground">
          Workflows exchange their GitHub Actions OIDC token for a GitHub App installation token. If the token&apos;s{' '}
          <code className="font-mono">job_workflow_ref</code> matches a rule for the requested app, the service
          returns an installation token limited to that rule&apos;s repositories and permissions. The workflow then
          calls <code className="font-mono">api.github.com</code> directly with it.
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Token exchange (RFC 8693)</h2>
        <CodeBlock code={exchangeExample} label="Request" />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Configuration</h2>
        <CodeBlock code={configExample} label="Environment variables" />
        <dl className="flex flex-col gap-3 text-sm">
          {options.map(([name, desc]) => (
            <div key={name} className="flex flex-col gap-1 border-b border-border pb-3 sm:flex-row sm:gap-4">
              <dt className="font-mono sm:w-56 sm:shrink-0">{name}</dt>
              <dd className="leading-relaxed text-muted-foreground">{desc}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Usage from a workflow</h2>
        <CodeBlock code={workflowExample} label="workflow.yml" />
      </section>
    </main>
  )
}
