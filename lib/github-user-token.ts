import { ConnectError, deleteTokenCacheEntry, getToken, type ConnectTokenParams } from '@vercel/connect'
import { GITHUB_CONNECTOR } from '@/lib/auth'

/** `*` because a person's token is not tied to one account's installation. */
const params = (subject: string): ConnectTokenParams => ({
  subject: { type: 'user', id: subject },
  installationId: '*',
})

/**
 * The GitHub token that the person's own sign-in gave Vercel Connect, or `undefined` when it holds none.
 *
 * Nothing in this service may call `startAuthorization` for these subjects. Its link can be sent to someone
 * else, whose GitHub token would then be stored for the sender.
 */
export async function getGithubUserToken(subject: string): Promise<string | undefined> {
  try {
    return await getToken(GITHUB_CONNECTOR, params(subject))
  } catch (error) {
    if (!(error instanceof ConnectError)) throw error
    console.error('[auth] Vercel Connect gave no GitHub token', { code: error.code, status: error.status })
    if (process.env.VERCEL_ENV === 'preview') await logTokenRequestVariants(subject)
    return undefined
  }
}

export function forgetGithubUserToken(subject: string): void {
  deleteTokenCacheEntry(GITHUB_CONNECTOR, params(subject))
}

/**
 * TEMPORARY, preview only: remove before merging. Finds which request matches the grant that sign-in stored.
 * Every variant names the same signed-in person. Tokens and subjects are never logged.
 */
async function logTokenRequestVariants(subject: string): Promise<void> {
  const signInScopes = ['openid', 'profile', 'email']
  const results: Record<string, string> = {}
  for (const issuer of [undefined, 'https://connect.vercel.com']) {
    for (const installationId of ['*', undefined]) {
      for (const scopes of [undefined, signInScopes, [...signInScopes, 'offline_access'], []]) {
        const name = [issuer ? 'issuer' : 'no issuer', installationId ? 'all installations' : 'default installation', `scopes ${scopes ? scopes.length : '*'}`].join(', ')
        try {
          await getToken(GITHUB_CONNECTOR, {
            subject: { type: 'user', id: subject, ...(issuer && { issuer }) },
            ...(installationId && { installationId }),
            ...(scopes && { scopes }),
          })
          results[name] = 'ok'
        } catch (error) {
          results[name] = error instanceof ConnectError ? `${error.code} ${error.status}` : 'other error'
        }
      }
    }
  }
  console.info('[auth] token request variants', JSON.stringify({ subjectIsOauthId: subject.startsWith('oauth_'), results }))
}
