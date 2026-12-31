import {
  deleteTokenCacheEntry,
  getToken,
  startAuthorization,
  UserAuthorizationRequiredError,
  NoValidTokenError,
  type ConnectTokenParams,
} from '@vercel/connect'
import { githubConnector } from '@/lib/auth'

/** `*` because a person's token is not tied to one organization's installation. */
const params = (subject: string): ConnectTokenParams => ({
  subject: { type: 'user', id: subject },
  installationId: '*',
})

/** The signed-in person's GitHub token from Vercel Connect, or `undefined` until they allow it. */
export async function getGithubUserToken(subject: string): Promise<string | undefined> {
  try {
    return await getToken(githubConnector(), params(subject))
  } catch (error) {
    if (error instanceof UserAuthorizationRequiredError || error instanceof NoValidTokenError) return undefined
    throw error
  }
}

export function forgetGithubUserToken(subject: string): void {
  deleteTokenCacheEntry(githubConnector(), params(subject))
}

/** GitHub page where the person allows this service to read their organizations. */
export async function startGithubAuthorization(subject: string, callbackUrl: string): Promise<string> {
  const { url } = await startAuthorization(githubConnector(), params(subject), { callbackUrl })
  return url
}

/**
 * Whether a GitHub account is the one that signed in. The consent link is an ordinary URL that could be
 * sent to someone else, and their token would then be stored for the sender. Never act on such a token.
 */
export function isSameGithubUser(subject: string, githubUserId: number): boolean {
  return Number.isSafeInteger(githubUserId) && githubUserId > 0 && subject === String(githubUserId)
}
