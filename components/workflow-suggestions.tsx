import Link from 'next/link'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { GithubApiError, getInstallationToken } from '@/lib/github-app'
import { githubGet } from '@/lib/github-identity'
import { BASE_PERMISSIONS } from '@/lib/presets'
import type { githubApps } from '@/lib/db/schema'

type WorkflowSuggestion = { ref: string; name: string; repository: string }

type Discovery =
  | { installed: false }
  | { installed: true; repositoryCount: number; suggestions: WorkflowSuggestion[] }

const MAX_REPOSITORIES = 30

/** Lists active workflows in the repositories the app is installed on, using the app's own credentials. */
async function discoverWorkflows(app: typeof githubApps.$inferSelect): Promise<Discovery> {
  let token: string
  try {
    token = await getInstallationToken(
      { appId: app.appId, workflows: [], installationOwner: app.ownerLogin },
      decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key')),
      '',
      { repositories: '*', permissions: BASE_PERMISSIONS, installations: '*' },
    )
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 403) return { installed: false }
    throw error
  }

  const { repositories } = await githubGet<{
    repositories: { name: string; full_name: string; default_branch: string; archived: boolean }[]
  }>('/installation/repositories?per_page=100', token)

  const perRepo = await Promise.all(
    repositories
      .filter((r) => !r.archived)
      .slice(0, MAX_REPOSITORIES)
      .map(async (repo) => {
        try {
          const path = repo.full_name.split('/').map(encodeURIComponent).join('/')
          const { workflows } = await githubGet<{ workflows: { name: string; path: string; state: string }[] }>(
            `/repos/${path}/actions/workflows?per_page=100`,
            token,
          )
          return workflows
            .filter((w) => w.state === 'active' && w.path.startsWith('.github/workflows/'))
            .map((w) => ({
              ref: `${repo.full_name}/${w.path}@refs/heads/${repo.default_branch}`,
              name: w.name,
              repository: repo.name,
            }))
        } catch {
          return []
        }
      }),
  )

  return { installed: true, repositoryCount: repositories.length, suggestions: perRepo.flat() }
}

export async function WorkflowSuggestions({
  app,
  configuredRefs,
}: {
  app: typeof githubApps.$inferSelect
  configuredRefs: string[]
}) {
  let discovery: Discovery
  try {
    discovery = await discoverWorkflows(app)
  } catch (error) {
    console.error('[setup] workflow discovery failed', error)
    return <p className="text-sm text-muted-foreground">Could not load workflows from GitHub.</p>
  }

  if (!discovery.installed) {
    return (
      <p className="text-sm text-muted-foreground">
        The app is not installed yet.{' '}
        <a href={`${app.htmlUrl}/installations/new`} className="font-medium text-foreground underline">
          Install it on {app.ownerLogin}
        </a>{' '}
        to discover workflows.
      </p>
    )
  }

  const suggestions = discovery.suggestions.filter((s) => !configuredRefs.includes(s.ref))
  if (suggestions.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No new workflows found across {discovery.repositoryCount} installed repositor
        {discovery.repositoryCount === 1 ? 'y' : 'ies'}.
      </p>
    )
  }

  return (
    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
      {suggestions.map((s) => (
        <li key={s.ref} className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{s.name}</span>
            <span className="break-all font-mono text-xs text-muted-foreground">{s.ref}</span>
          </div>
          <Link
            href={`?ref=${encodeURIComponent(s.ref)}&repo=${encodeURIComponent(s.repository)}#rule`}
            className="text-sm font-medium underline"
          >
            Configure
          </Link>
        </li>
      ))}
    </ul>
  )
}
