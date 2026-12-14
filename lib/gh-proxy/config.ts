export const DEFAULT_GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com'
export const GITHUB_API_ORIGIN = 'https://api.github.com'

export type ProxyEnv = {
  /** JSON map of GitHub App ID -> AppConfig. */
  GITHUB_APPS?: string
  /** Allowed OIDC issuer. Defaults to GitHub Actions' public issuer. */
  OIDC_ISSUER?: string
  /** Required audience (`aud`) the workflow must request. */
  OIDC_AUDIENCE?: string
  [key: string]: string | undefined
}

export type Permissions = Record<string, 'read' | 'write' | 'admin'>

export type WorkflowRule = {
  /** Pattern for the OIDC `job_workflow_ref` claim (the key in the config map). */
  jobWorkflowRef: string
  /** `"*"` = every repository in the installation, otherwise repository names. */
  repositories: '*' | string[]
  /** Exact permissions requested from GitHub for the installation token. */
  permissions: Permissions
}

export type AppConfig = {
  appId: string
  /** Exact refs are checked first, then patterns in config order. Unmatched workflows are denied. */
  workflows: WorkflowRule[]
  /** Overrides the global OIDC_AUDIENCE for this app. */
  audience?: string
  /** Fixed installation to use. */
  installationId?: number
  /** Resolve installation by account (user/org) login. */
  installationOwner?: string
}

export class ConfigError extends Error {}

export const WORKFLOW_REF_SHAPE = /^[^/@\s]+\/[^/@\s]+\/.+@.+$/
const REPO_NAME = /^[A-Za-z0-9_.-]+$/

export function asPermissions(value: unknown, field: string): Permissions {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
    throw new ConfigError(`${field} must be a non-empty object`)
  }
  for (const [name, level] of Object.entries(value)) {
    if (!/^[a-z_]+$/.test(name)) throw new ConfigError(`${field}.${name} is not a valid permission name`)
    if (level !== 'read' && level !== 'write' && level !== 'admin') {
      throw new ConfigError(`${field}.${name} must be read, write, or admin`)
    }
  }
  return value as Permissions
}

export function asRepositories(value: unknown, field: string): '*' | string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ConfigError(`${field} must be ["*"] or a non-empty array of repository names`)
  }
  if (value.includes('*')) {
    if (value.length !== 1) throw new ConfigError(`${field}: "*" cannot be combined with repository names`)
    return '*'
  }
  for (const name of value) {
    if (typeof name !== 'string' || !REPO_NAME.test(name)) {
      throw new ConfigError(`${field} contains an invalid repository name (use the name only, without owner)`)
    }
  }
  return value as string[]
}

function asWorkflowRules(value: unknown, field: string): WorkflowRule[] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
    throw new ConfigError(`${field} must be a non-empty object keyed by job_workflow_ref`)
  }
  return Object.entries(value as Record<string, unknown>).map(([ref, rule]) => {
    const at = `${field}["${ref}"]`
    if (!WORKFLOW_REF_SHAPE.test(ref)) {
      throw new ConfigError(`${at}: key must look like owner/repo/.github/workflows/file.yml@ref`)
    }
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new ConfigError(`${at} must be an object`)
    const r = rule as Record<string, unknown>
    return {
      jobWorkflowRef: ref,
      repositories: asRepositories(r.repositories, `${at}.repositories`),
      permissions: asPermissions(r.permissions, `${at}.permissions`),
    }
  })
}

let cached: { raw: string; apps: Map<string, AppConfig> } | undefined

export function loadApps(env: ProxyEnv): Map<string, AppConfig> {
  const raw = env.GITHUB_APPS
  if (!raw) throw new ConfigError('GITHUB_APPS is not configured')
  if (cached?.raw === raw) return cached.apps

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ConfigError('GITHUB_APPS is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError('GITHUB_APPS must be an object keyed by app ID')
  }

  const apps = new Map<string, AppConfig>()
  for (const [appId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!/^\d+$/.test(appId)) throw new ConfigError(`App ID "${appId}" must be numeric`)
    if (!value || typeof value !== 'object') throw new ConfigError(`App ${appId} config must be an object`)
    const v = value as Record<string, unknown>

    const config: AppConfig = {
      appId,
      workflows: asWorkflowRules(v.workflows, `GITHUB_APPS.${appId}.workflows`),
    }
    if (v.audience !== undefined) {
      if (typeof v.audience !== 'string' || !v.audience) throw new ConfigError(`App ${appId} audience must be a string`)
      config.audience = v.audience
    }
    if (v.installationId !== undefined) {
      if (!Number.isSafeInteger(v.installationId) || (v.installationId as number) <= 0) {
        throw new ConfigError(`App ${appId} installationId must be a positive integer`)
      }
      config.installationId = v.installationId as number
    }
    if (v.installationOwner !== undefined) {
      if (typeof v.installationOwner !== 'string' || !/^[A-Za-z0-9-]+$/.test(v.installationOwner)) {
        throw new ConfigError(`App ${appId} installationOwner must be a GitHub login`)
      }
      config.installationOwner = v.installationOwner
    }
    apps.set(appId, config)
  }

  cached = { raw, apps }
  return apps
}

export function getPrivateKey(env: ProxyEnv, appId: string): string {
  const key = env[`GITHUB_APP_${appId}_PRIVATE_KEY`]
  if (!key) throw new ConfigError(`GITHUB_APP_${appId}_PRIVATE_KEY is not configured`)
  // Allow keys stored on a single line with literal "\n" separators.
  return key.includes('\\n') ? key.replace(/\\n/g, '\n') : key
}
