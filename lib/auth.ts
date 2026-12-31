import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { genericOAuth } from 'better-auth/plugins/generic-oauth'
import { connect } from '@vercel/connect/betterauth'
import { logSignInTokenOptions } from '@/lib/connect-diagnostics'

/** Better Auth's name for the GitHub sign-in. It is part of the callback URL, so keep it stable. */
export const GITHUB_PROVIDER = 'github'

/** Project-linked Vercel Connect connector for GitHub. */
export const GITHUB_CONNECTOR = 'github/app-store'

export function isSignInConfigured(): boolean {
  return Boolean(process.env.SESSION_SECRET)
}

/** Hosts this deployment may be opened on. Vercel only routes a deployment's own hosts to it. */
function allowedHosts(): string[] {
  const hosts = [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]
  if (process.env.APP_BASE_URL) hosts.push(new URL(process.env.APP_BASE_URL).host)
  if (process.env.VERCEL_ENV === 'preview') hosts.push('*.vercel.app')
  if (process.env.NODE_ENV === 'development') hosts.push('localhost:*')
  return [...new Set(hosts.filter((host): host is string => Boolean(host)))]
}

function createAuth() {
  const connectProvider = connect({ providerId: GITHUB_PROVIDER, connector: GITHUB_CONNECTOR })
  return betterAuth({
    secret: process.env.SESSION_SECRET,
    baseURL: { allowedHosts: allowedHosts(), protocol: process.env.NODE_ENV === 'development' ? 'auto' : 'https' },
    // No database: the session is one encrypted cookie. What a person may manage is read from GitHub each time.
    session: { expiresIn: 60 * 60 * 24 * 7 },
    // Connect's sign-in tokens cannot call GitHub, so there is no reason to keep them.
    account: { storeAccountCookie: false },
    // Set only from Connect's reply: the endpoint that lets people edit their own fields is not served.
    user: { additionalFields: { connectSubject: { type: 'string', required: true } } },
    plugins: [
      genericOAuth({
        config: [
          {
            ...connectProvider,
            // TEMPORARY, preview only: remove with lib/connect-diagnostics.ts before merging.
            getUserInfo: async (tokens) => {
              await logSignInTokenOptions(GITHUB_CONNECTOR, tokens)
              return connectProvider.getUserInfo!(tokens)
            },
            // Better Auth matches people by email. Only the subject identifies someone here, so use it for both.
            mapProfileToUser: (profile) => {
              const subject = String(profile.id ?? '')
              if (!subject) throw new Error('Vercel Connect returned no subject')
              return { email: `${encodeURIComponent(subject)}@connect.invalid`, emailVerified: false, name: subject, connectSubject: subject }
            },
          },
        ],
      }),
    ],
    onAPIError: { errorURL: '/sign-in' },
  } satisfies BetterAuthOptions)
}

let instance: ReturnType<typeof createAuth> | undefined

/** Created on first use, so a build or an API-only deployment does not need the sign-in settings. */
export function getAuth() {
  return (instance ??= createAuth())
}
