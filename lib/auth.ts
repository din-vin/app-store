import { betterAuth } from 'better-auth'
import { auth0, genericOAuth } from 'better-auth/plugins/generic-oauth'
import { pool } from '@/lib/db'

export const AUTH0_GITHUB_CONNECTION = process.env.AUTH0_GITHUB_CONNECTION ?? 'github'

export const auth = betterAuth({
  database: pool,
  baseURL:
    process.env.BETTER_AUTH_URL ??
    (process.env.NODE_ENV === 'development'
      ? {
          // The preview proxy forwards the public host; derive callbacks from it.
          allowedHosts: ['localhost:3000', '*.v0.build', '*.vusercontent.net'],
          protocol: 'auto' as const,
          fallback: 'http://localhost:3000',
        }
      : process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : process.env.VERCEL_URL
          ? `https://${process.env.VERCEL_URL}`
          : undefined),
  plugins: [
    genericOAuth({
      config: [
        {
          ...auth0({
            clientId: process.env.AUTH0_CLIENT_ID as string,
            clientSecret: process.env.AUTH0_CLIENT_SECRET as string,
            domain: process.env.AUTH0_DOMAIN as string,
          }),
          // Skip Auth0's login picker and go straight to the GitHub social connection.
          authorizationUrlParams: { connection: AUTH0_GITHUB_CONNECTION },
        },
      ],
    }),
  ],
  trustedOrigins: [
    ...(process.env.NODE_ENV === 'development'
      ? [
          'http://localhost:3000',
          // v0 preview hosts; the runtime does not always expose them as env vars.
          'https://*.v0.build',
          'https://*.vusercontent.net',
          ...(process.env.V0_RUNTIME_URL ? [process.env.V0_RUNTIME_URL] : []),
          ...(process.env.V0_DEV_APP_URL ? [process.env.V0_DEV_APP_URL] : []),
          ...(process.env.V0_BUILD_URL ? [process.env.V0_BUILD_URL] : []),
          ...(process.env.V0_SANDBOX_URL ? [process.env.V0_SANDBOX_URL] : []),
        ]
      : []),
    ...(process.env.NODE_ENV === 'production'
      ? [
          ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
          ...(process.env.VERCEL_PROJECT_PRODUCTION_URL
            ? [`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`]
            : []),
        ]
      : []),
  ],
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  ...(process.env.NODE_ENV === 'development'
    ? {
        advanced: {
          trustedProxyHeaders: true,
          // Required by the cross-site v0 preview iframe. Without these
          // attributes, login succeeds but the next request appears signed out.
          defaultCookieAttributes: {
            sameSite: 'none' as const,
            secure: true,
          },
        },
      }
    : {}),
})
