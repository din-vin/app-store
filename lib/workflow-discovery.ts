import { HTTPException } from 'hono/http-exception'
import { decryptSecret, secretContext } from '@/lib/crypto'
import { getInstallationToken } from '@/lib/gh-proxy/github-app'
import { githubGet } from '@/lib/github-identity'
import { BASE_PERMISSIONS } from '@/lib/presets'
import type { githubApps } from '@/lib/db/schema'

export type WorkflowSuggestion = { ref: string; name: string; repository: string }

export type Discovery =
  | { installed: false }
  | { installed: true; repositoryCount: number; suggestions: WorkflowSuggestion[] }

const MAX_REPOSITORIES = 30

/** Lists active workflows in the repositories the app is installed on, using the app's own credentials. */
export async function discoverWorkflows(app: typeof githubApps.$inferSelect): Promise<Discovery> {
  let token: string
  try {
    token = await getInstallationToken(
      { appId: app.appId, workflows: [], installationOwner: app.ownerLogin },
      decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key')),
      '',
      { repositories: '*', permissions: BASE_PERMISSIONS },
    )
  } catch (error) {
    if (error instanceof HTTPException && error.status === 403) return { installed: false }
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
