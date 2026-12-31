import { ConnectError, getToken, type ConnectTokenParams, type ConnectTokenSubject } from '@vercel/connect'

/**
 * TEMPORARY, preview only: remove before merging. Finds which request returns the GitHub token of the person who
 * just signed in. Logs claim names, the kind of each value, and result codes. Never logs a token or a value.
 */

type Claims = Record<string, unknown>

function decode(token: string | undefined): Claims {
  try {
    return JSON.parse(Buffer.from(token?.split('.')[1] ?? '', 'base64url').toString('utf8')) as Claims
  } catch {
    return {}
  }
}

function kind(value: unknown): string {
  if (typeof value !== 'string') return Array.isArray(value) ? 'list' : typeof value
  if (/^[a-z]+_/.test(value)) return `${value.split('_')[0]}_ id`
  if (/^\d+$/.test(value)) return 'digits'
  if (/^https:\/\/avatars\.githubusercontent\.com\/u\/\d+/.test(value)) return 'GitHub avatar with user ID'
  if (value.startsWith('https://')) return 'url'
  return value.includes('@') ? 'has @' : 'text'
}

const describe = (claims: Claims) => Object.fromEntries(Object.entries(claims).map(([name, value]) => [name, kind(value)]))

async function attempt(connector: string, params: ConnectTokenParams): Promise<string> {
  try {
    const token = await getToken(connector, params)
    const user = await fetch('https://api.github.com/user', {
      headers: { authorization: `Bearer ${token}`, 'user-agent': 'github-oidc-app-proxy' },
      cache: 'no-store',
    })
    return `ok, GitHub /user ${user.status}`
  } catch (error) {
    return error instanceof ConnectError ? `${error.code} ${error.status}` : 'other error'
  }
}

export async function logSignInTokenOptions(connector: string, tokens: { accessToken?: string; idToken?: string }) {
  if (process.env.VERCEL_ENV !== 'preview') return
  try {
    const access = decode(tokens.accessToken)
    const id = decode(tokens.idToken)
    const response = await fetch('https://connect.vercel.com/oauth/userinfo', {
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      cache: 'no-store',
    })
    const userinfo = response.ok ? ((await response.json()) as Claims) : {}
    console.info('[auth] sign-in claims', JSON.stringify({
      access: describe(access),
      id: describe(id),
      userinfo: describe(userinfo),
      accessTokenSeconds: typeof access.exp === 'number' && typeof access.iat === 'number' ? access.exp - access.iat : null,
      sameSub: access.sub === userinfo.sub,
    }))

    const subjects: [string, ConnectTokenSubject][] = []
    const seen = new Set<string>()
    for (const [source, claims] of Object.entries({ access, id, userinfo })) {
      for (const [name, value] of Object.entries(claims)) {
        if (typeof value !== 'string' || seen.has(value)) continue
        if (name !== 'sub' && !value.startsWith('oauth_')) continue
        seen.add(value)
        subjects.push([`user from ${source}.${name}`, { type: 'user', id: value }])
      }
    }
    if (tokens.accessToken) subjects.push(['access token', { type: 'token', token: tokens.accessToken }])
    if (tokens.idToken) subjects.push(['ID token', { type: 'token', token: tokens.idToken }])

    const results: Record<string, string> = {}
    await Promise.all(
      subjects.flatMap(([name, subject]) =>
        ['*', undefined].flatMap((installationId) =>
          [undefined, ['openid', 'profile', 'email']].map(async (scopes) => {
            const label = `${name}, ${installationId ? 'all installations' : 'default installation'}, ${scopes ? 'sign-in' : 'default'} scopes`
            results[label] = await attempt(connector, { subject, ...(installationId && { installationId }), ...(scopes && { scopes }) })
          }),
        ),
      ),
    )
    console.info('[auth] sign-in token options', JSON.stringify(results))
  } catch (error) {
    console.error('[auth] sign-in diagnostics failed', error instanceof Error ? error.name : 'unknown')
  }
}
