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

export type AppConfig = {
  appId: string
  /** Subject patterns (`*` matches within one `:`-separated segment). */
  allowedSubjects: string[]
  /** Overrides the global OIDC_AUDIENCE for this app. */
  audience?: string
  /** Fixed installation to use. */
  installationId?: number
  /** Resolve installation by account (user/org) login. */
  installationOwner?: string
  /** Restrict the installation token to the calling repository only. */
  scopeToCallerRepository?: boolean
  /** Downscope the installation token permissions. */
  permissions?: Record<string, 'read' | 'write' | 'admin'>
}

export class ConfigError extends Error {}

let cached: { raw: string; apps: Map<string, AppConfig> } | undefined

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.length > 0)) {
    throw new ConfigError(`${field} must be a non-empty array of strings`)
  }
  return value
}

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
      allowedSubjects: asStringArray(v.allowedSubjects, `GITHUB_APPS.${appId}.allowedSubjects`),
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
    if (v.scopeToCallerRepository !== undefined) {
      if (typeof v.scopeToCallerRepository !== 'boolean') {
        throw new ConfigError(`App ${appId} scopeToCallerRepository must be a boolean`)
      }
      config.scopeToCallerRepository = v.scopeToCallerRepository
    }
    if (v.permissions !== undefined) {
      if (!v.permissions || typeof v.permissions !== 'object' || Array.isArray(v.permissions)) {
        throw new ConfigError(`App ${appId} permissions must be an object`)
      }
      for (const level of Object.values(v.permissions)) {
        if (level !== 'read' && level !== 'write' && level !== 'admin') {
          throw new ConfigError(`App ${appId} permissions values must be read, write, or admin`)
        }
      }
      config.permissions = v.permissions as AppConfig['permissions']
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
