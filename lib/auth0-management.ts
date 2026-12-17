import 'server-only'
import { AUTH0_GITHUB_CONNECTION } from '@/lib/auth0'

type ManagementToken = { value: string; expiresAt: number }

let cachedToken: ManagementToken | undefined

function auth0Origin(): string {
  const domain = process.env.AUTH0_DOMAIN
  if (!domain) throw new Error('AUTH0_DOMAIN is not set')
  return `https://${new URL(domain.startsWith('http') ? domain : `https://${domain}`).host}`
}

async function getManagementToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value

  const clientId = process.env.AUTH0_MANAGEMENT_API_CLIENT_ID
  const clientSecret = process.env.AUTH0_MANAGEMENT_API_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('Auth0 Management API credentials are not set')

  const origin = auth0Origin()
  const res = await fetch(`${origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      audience: `${origin}/api/v2/`,
    }),
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`Auth0 management token request failed with ${res.status}`)

  const body = (await res.json()) as { access_token: string; expires_in: number }
  cachedToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
  return body.access_token
}

type Auth0Identity = { provider: string; connection: string; access_token?: string }

/**
 * Returns the GitHub access token Auth0 stored for this user's GitHub identity.
 * Requires the management client to have `read:users` and `read:user_idp_tokens`.
 */
export async function getGithubTokenForAuth0User(auth0UserId: string): Promise<string | undefined> {
  const token = await getManagementToken()
  const res = await fetch(
    `${auth0Origin()}/api/v2/users/${encodeURIComponent(auth0UserId)}?fields=identities&include_fields=true`,
    { headers: { authorization: `Bearer ${token}` }, cache: 'no-store' },
  )
  if (!res.ok) throw new Error(`Auth0 user lookup failed with ${res.status}`)

  const { identities = [] } = (await res.json()) as { identities?: Auth0Identity[] }
  return identities.find((identity) => identity.provider === 'github' && identity.connection === AUTH0_GITHUB_CONNECTION)
    ?.access_token
}
