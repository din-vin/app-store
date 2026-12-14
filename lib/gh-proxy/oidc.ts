import { createMiddleware } from 'hono/factory'
import { jwk } from 'hono/jwk'
import { env } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import type { MiddlewareHandler } from 'hono'
import { verifyWithJwks } from 'hono/utils/jwt/jwt'
import { DEFAULT_GITHUB_OIDC_ISSUER, type ProxyEnv } from './config'

export type GithubOidcClaims = {
  iss: string
  sub: string
  aud: string | string[]
  repository: string
  repository_owner: string
  repository_id: string
  ref?: string
  workflow_ref?: string
  job_workflow_ref?: string
  environment?: string
  run_id?: string
  actor?: string
  exp: number
  iat: number
}

type JsonWebKeyWithKid = JsonWebKey & { kid?: string }

const JWKS_TTL_MS = 10 * 60 * 1000
const jwksCache = new Map<string, { keys: JsonWebKeyWithKid[]; expiresAt: number }>()

async function getJwks(issuer: string): Promise<JsonWebKeyWithKid[]> {
  const hit = jwksCache.get(issuer)
  if (hit && hit.expiresAt > Date.now()) return hit.keys

  const res = await fetch(`${issuer}/.well-known/jwks`, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new HTTPException(502, { message: 'Unable to fetch OIDC signing keys' })
  const body = (await res.json()) as { keys?: JsonWebKeyWithKid[] }
  if (!Array.isArray(body.keys)) throw new HTTPException(502, { message: 'Invalid OIDC JWKS response' })

  jwksCache.set(issuer, { keys: body.keys, expiresAt: Date.now() + JWKS_TTL_MS })
  return body.keys
}

const verifierCache = new Map<string, MiddlewareHandler>()

function getVerifier(issuer: string, audience: string): MiddlewareHandler {
  const key = `${issuer}\n${audience}`
  let verifier = verifierCache.get(key)
  if (!verifier) {
    verifier = jwk({
      keys: () => getJwks(issuer),
      alg: ['RS256'],
      verification: { iss: issuer, aud: audience },
    })
    verifierCache.set(key, verifier)
  }
  return verifier
}

export function oidcIssuer(envVars: ProxyEnv): string {
  return (envVars.OIDC_ISSUER || DEFAULT_GITHUB_OIDC_ISSUER).replace(/\/+$/, '')
}

/** Verifies a GitHub Actions OIDC token passed outside the Authorization header. */
export async function verifyGithubOidcToken(
  token: string,
  issuer: string,
  audience: string,
): Promise<GithubOidcClaims> {
  const payload = await verifyWithJwks(token, {
    keys: await getJwks(issuer),
    allowedAlgorithms: ['RS256'],
    verification: { iss: issuer, aud: audience },
  })
  return payload as unknown as GithubOidcClaims
}

/**
 * Verifies a GitHub Actions OIDC token against the configured issuer.
 * `resolveAudience` lets each app require its own `aud`.
 */
export const githubOidcAuth = (
  resolveAudience: (appId: string | undefined, envVars: ProxyEnv, request: Request) => string | undefined,
) =>
  createMiddleware<{ Variables: { jwtPayload: GithubOidcClaims } }>(async (c, next) => {
    const envVars = env<ProxyEnv>(c)
    const issuer = oidcIssuer(envVars)
    const audience = resolveAudience(c.req.param('appId'), envVars, c.req.raw)
    if (!audience) {
      throw new HTTPException(500, { message: 'OIDC audience is not configured' })
    }
    return getVerifier(issuer, audience)(c, next)
  })
