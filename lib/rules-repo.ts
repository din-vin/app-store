import { parse, stringify } from 'yaml'
import {
  ConfigError,
  asWorkflowRules,
  getInstallationToken,
  type AppConfig,
  type ProxyEnv,
  type WorkflowRule,
} from '@/lib/github-app'
import type { AppKey } from '@/lib/app-key'
import { githubGet } from '@/lib/github-api'

/**
 * Workflow rules kept as files in one GitHub repository, so that access changes through commits and
 * pull requests. `apps/<app id>.yaml` holds all of an app's rules and replaces the ones in the
 * database. An app without a file keeps its database rules.
 *
 * Every failure denies: an unreadable repository or an invalid file never falls back to the database,
 * because that could bring back access the file had taken away.
 */
export type RulesRepo = { repository: string; ref: string; appId: string }

const DIRECTORY = 'apps'
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/
/** How long a change to the repository can take to reach a running instance. */
const LISTING_TTL_MS = 30_000

/** RULES_REPO is `owner/repo`; RULES_APP_ID is the stored GitHub App that may read it. */
export function rulesRepo(env: ProxyEnv): RulesRepo | undefined {
  const repository = env.RULES_REPO?.trim()
  if (!repository) return undefined
  if (!REPOSITORY.test(repository)) throw new ConfigError('RULES_REPO must be owner/repo')
  const appId = env.RULES_APP_ID?.trim() ?? ''
  if (!/^\d+$/.test(appId)) throw new ConfigError('RULES_APP_ID must be the ID of the GitHub App that reads RULES_REPO')
  return { repository, ref: env.RULES_REF?.trim() || 'main', appId }
}

export const rulesFilePath = (appId: string) => `${DIRECTORY}/${appId}.yaml`

export function rulesFileUrl(repo: RulesRepo, appId: string): string {
  return `https://github.com/${repo.repository}/blob/${encodeURI(repo.ref)}/${rulesFilePath(appId)}`
}

const FILE_KEYS = new Set(['name', 'owner', 'workflows'])
const RULE_KEYS = new Set(['repositoryIds', 'callers', 'installations', 'repositories', 'permissions'])

function rejectUnknownKeys(value: object, known: Set<string>, at: string) {
  for (const key of Object.keys(value)) {
    if (!known.has(key)) throw new ConfigError(`${at} has an unknown setting "${key}"`)
  }
}

/**
 * `owner` must be the account that owns the app now. A transferred app would otherwise keep handing out
 * tokens for the new owner's installations under rules the old owner wrote.
 */
export function parseRulesFile(text: string, appId: string, ownerLogin: string): WorkflowRule[] {
  const at = rulesFilePath(appId)
  let file: unknown
  try {
    file = parse(text)
  } catch (error) {
    throw new ConfigError(`${at} is not valid YAML: ${error instanceof Error ? error.message.split('\n')[0] : error}`)
  }
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new ConfigError(`${at} must be a mapping`)
  rejectUnknownKeys(file, FILE_KEYS, at)

  const { owner, workflows } = file as { owner?: unknown; workflows?: unknown }
  if (typeof owner !== 'string' || !owner) throw new ConfigError(`${at} must name the app's owner`)
  if (owner.toLowerCase() !== ownerLogin.toLowerCase()) {
    throw new ConfigError(`${at} names the owner ${owner}, but the app belongs to ${ownerLogin}`)
  }
  if (workflows && typeof workflows === 'object') {
    for (const [ref, rule] of Object.entries(workflows)) {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) continue
      rejectUnknownKeys(rule, RULE_KEYS, `${at} ${ref}`)
      if (!('repositoryIds' in rule)) throw new ConfigError(`${at} ${ref} must list repositoryIds`)
    }
  }
  return asWorkflowRules(workflows, `${at} workflows`, { allowEmpty: true })
}

/** The file that would hold `rules`, for moving an app's rules out of the database. */
export function toRulesFile(app: { name: string; ownerLogin: string }, rules: WorkflowRule[]): string {
  return stringify({
    name: app.name,
    owner: app.ownerLogin,
    workflows: Object.fromEntries(
      rules.map((rule) => [
        rule.jobWorkflowRef,
        {
          repositoryIds: rule.repositoryIds,
          callers: rule.callers,
          installations: rule.installations,
          repositories: rule.repositories === '*' ? ['*'] : rule.repositories,
          permissions: rule.permissions,
        },
      ]),
    ),
  })
}

type Entry = { name: string; type: string; sha: string }
type Listing = { files: Map<string, string>; token: string }

const listings = new Map<string, { listing: Promise<Listing>; expiresAt: number }>()
const blobs = new Map<string, string>()

async function readListing(repo: RulesRepo, loadKey: () => Promise<AppKey>): Promise<Listing> {
  const [owner, name] = repo.repository.split('/')
  const reader: AppConfig = { appId: repo.appId, workflows: [], installationOwner: owner }
  const token = await getInstallationToken(reader, await loadKey(), '', {
    repositories: [name],
    permissions: { contents: 'read' },
    installations: '*',
  })
  // Listing the directory tells "no file for this app" apart from "cannot read the repository".
  const entries = await githubGet<Entry[]>(
    `/repos/${repo.repository}/contents/${DIRECTORY}?ref=${encodeURIComponent(repo.ref)}`,
    token,
  )
  if (!Array.isArray(entries)) throw new Error(`${DIRECTORY} is not a directory`)
  // GitHub cuts a longer listing short, which would look like missing files.
  if (entries.length >= 1000) throw new Error(`${DIRECTORY} holds too many files`)
  const files = new Map<string, string>()
  for (const entry of entries) {
    if (/^\d+\.ya?ml$/.test(entry.name) && (entry.type !== 'file' || entry.name.endsWith('.yml'))) {
      throw new Error(`${DIRECTORY}/${entry.name} must be a regular file ending in .yaml`)
    }
    files.set(entry.name, entry.sha)
  }
  return { files, token }
}

function listing(repo: RulesRepo, loadKey: () => Promise<AppKey>): Promise<Listing> {
  const cacheKey = `${repo.appId}:${repo.repository}@${repo.ref}`
  const hit = listings.get(cacheKey)
  if (hit && hit.expiresAt > Date.now()) return hit.listing
  const entry = { listing: readListing(repo, loadKey), expiresAt: Date.now() + LISTING_TTL_MS }
  listings.set(cacheKey, entry)
  entry.listing.catch(() => {
    // Retry soon, but not on every request.
    entry.expiresAt = Math.min(entry.expiresAt, Date.now() + 5_000)
  })
  return entry.listing
}

/** The app's rules from the repository, or undefined when the repository has no file for it. */
export async function loadRepoRules(
  repo: RulesRepo,
  app: { appId: string; ownerLogin: string },
  loadKey: () => Promise<AppKey>,
): Promise<WorkflowRule[] | undefined> {
  let text: string | undefined
  try {
    const { files, token } = await listing(repo, loadKey)
    const sha = files.get(`${app.appId}.yaml`)
    if (!sha) return undefined
    text = blobs.get(sha)
    if (text === undefined) {
      const blob = await githubGet<{ content: string }>(`/repos/${repo.repository}/git/blobs/${sha}`, token)
      text = Buffer.from(blob.content, 'base64').toString('utf8')
      if (blobs.size >= 500) blobs.clear()
      blobs.set(sha, text)
    }
  } catch (error) {
    throw new ConfigError(
      `Cannot read rules from ${repo.repository}: ${error instanceof Error ? error.message : error}`,
    )
  }
  return parseRulesFile(text, app.appId, app.ownerLogin)
}
