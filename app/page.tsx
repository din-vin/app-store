import { CodeBlock } from '@/components/code-block'

const configExample = `GITHUB_APPS='{
  "123456": {
    "allowedSubjects": [
      "repo:acme/infra:ref:refs/heads/main",
      "repo:acme/*:environment:production"
    ],
    "installationOwner": "acme"
  },
  "789012": {
    "allowedSubjects": ["repo:acme/*:ref:refs/heads/main"],
    "scopeToCallerRepository": true,
    "workflows": [
      {
        "jobWorkflowRef": "acme/platform/.github/workflows/release.yml@refs/heads/main",
        "permissions": { "contents": "write", "pull_requests": "write" }
      },
      {
        "jobWorkflowRef": "acme/platform/.github/workflows/lint.yml@refs/tags/v*",
        "permissions": { "contents": "read", "checks": "write" }
      }
    ]
  }
}'
OIDC_AUDIENCE=https://your-proxy.vercel.app
GITHUB_APP_123456_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\\n..."
GITHUB_APP_789012_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\\n..."`

const workflowExample = `permissions:
  id-token: write

steps:
  - name: Call GitHub as app 123456
    run: |
      OIDC=$(curl -sH "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \\
        "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://your-proxy.vercel.app" | jq -r .value)
      curl -H "Authorization: Bearer $OIDC" \\
        https://your-proxy.vercel.app/api/123456/repos/acme/infra/issues`

const options = [
  ['allowedSubjects', 'OIDC sub patterns allowed for this app. * matches within one : segment.'],
  [
    'workflows',
    'job_workflow_ref rules; first match wins and its permissions are sent to GitHub. Unmatched workflows are denied. * stays within a path segment, ** matches anything.',
  ],
  ['audience', 'Optional per-app aud; overrides OIDC_AUDIENCE.'],
  ['installationId', 'Optional fixed installation ID.'],
  ['installationOwner', 'Optional org/user login to resolve the installation. Default: the caller repository.'],
  ['scopeToCallerRepository', 'Optional. Limit the token to the calling repository.'],
  ['permissions', 'Optional. Downscope token permissions when no workflows rules are set.'],
]

export default function Page() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-10 px-6 py-16 text-foreground">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-sm text-muted-foreground">/api/:appId/*</p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight">GitHub OIDC App Proxy</h1>
        <p className="text-pretty leading-relaxed text-muted-foreground">
          Workflows authenticate with their GitHub Actions OIDC token. If the token&apos;s subject is allowed for the
          requested app, the request is forwarded to <code className="font-mono">api.github.com</code> with an
          installation token for that GitHub App.
        </p>
      </header>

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
