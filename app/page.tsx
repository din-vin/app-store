import { CodeBlock } from '@/components/code-block'

const rulesExample = `name: My app
owner: acme
workflows:
  acme/platform/.github/workflows/release.yml@refs/heads/main:
    repositoryIds: ["123456789"]
    repositories: ["*"]
    permissions:
      contents: read
      checks: write
    installations: [acme, gh-*]
  acme/platform/.github/workflows/lint.yml@refs/tags/v*:
    repositoryIds: ["123456789"]
    repositories: [platform, infra]
    permissions:
      contents: read`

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
    uses: din-vin/app-store/actions/token@v0
    with:
      app-id: "123456"

  - name: Call GitHub as app 123456
    run: gh issue list --repo acme/infra
    env:
      GH_TOKEN: \${{ steps.app.outputs.access-token }}`

const options = [
  [
    'workflows',
    'Required. Workflow file and ref (job_workflow_ref) -> rule. Exact keys match first, then patterns (* stays within a path segment, ** matches anything). Unmatched workflows are denied.',
  ],
  ['repositoryIds', 'Required. Numeric GitHub repository IDs allowed to run the workflow, matched against the signed repository_id OIDC claim.'],
  ['callers', 'Optional. Repositories that may run the workflow: owner (default) is the account that owns the workflow file, "*" is any repository, or a list of owner/repo globs.'],
  ['installations', 'Optional. own (default) is the calling account, "*" is every installation, or a list of account-login globs such as [acme, gh-*].'],
  ['repositories', 'Required. ["*"] for every repository in the installation, or repository names (without owner).'],
  ['permissions', 'Required. Names with read, write, or admin, or "*" for every permission the installation has.'],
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
        <h2 className="text-lg font-semibold">Workflow rules</h2>
        <CodeBlock code={rulesExample} label="apps/123456.yaml" />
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
