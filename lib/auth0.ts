import { Auth0Client } from '@auth0/nextjs-auth0/server'

export const AUTH0_GITHUB_CONNECTION = process.env.AUTH0_GITHUB_CONNECTION ?? 'github'

// Domain, client ID/secret, secret, and APP_BASE_URL are read from AUTH0_* / APP_BASE_URL env vars.
// Without APP_BASE_URL the SDK infers the base URL from the request host (Vercel previews).
export const auth0 = new Auth0Client({
  signInReturnToPath: '/apps',
  authorizationParameters: {
    // Skip Auth0's login picker and go straight to the GitHub social connection.
    connection: AUTH0_GITHUB_CONNECTION,
    // offline_access gives the session the refresh token that Token Vault exchanges for the GitHub token.
    scope: 'openid profile email offline_access',
    // Ask GitHub for private org membership so current org admins stay visible after sign-in.
    // `read:user` and `user:email` stay included in case this replaces the connection's scopes.
    connection_scope: 'read:user user:email read:org',
  },
  ...(process.env.NODE_ENV === 'development'
    ? {
        // The v0 preview renders the app in a cross-site iframe.
        session: { cookie: { sameSite: 'none' as const, secure: true } },
      }
    : {}),
})
