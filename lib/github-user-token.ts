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
    return undefined
  }
}

export function forgetGithubUserToken(subject: string): void {
  deleteTokenCacheEntry(GITHUB_CONNECTOR, params(subject))
}
