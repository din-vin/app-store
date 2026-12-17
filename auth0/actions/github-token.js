/**
 * Auth0 post-login Action: hands the signed-in user's own GitHub token to this app's session.
 * The app reads it from the ID token, so it needs no Management API credential at runtime.
 *
 * Secrets: APP_CLIENT_IDS (comma-separated client IDs of this app), GITHUB_CONNECTION (default "github").
 */
const CLAIM = 'https://github-app-store.vercel.app/claims/github_access_token'

exports.onExecutePostLogin = async (event, api) => {
  const appClientIds = (event.secrets.APP_CLIENT_IDS || '').split(',').map((id) => id.trim())
  if (!appClientIds.includes(event.client.client_id)) return

  const connection = event.secrets.GITHUB_CONNECTION || 'github'
  const identity = event.user.identities.find((i) => i.provider === 'github' && i.connection === connection)
  if (!identity?.access_token) return

  api.idToken.setCustomClaim(CLAIM, identity.access_token)
}
