import { getToken } from '@vercel/connect'
import { signMessage } from '@vercel/kms'
import { getVercelOidcToken } from '@vercel/oidc'

export class KmsError extends Error {}

const VERCEL_API = 'https://api.vercel.com'

/**
 * Vercel Connect connector whose token may create KMS keys, such as `vercel/kms`.
 * Unset means new keys are kept encrypted in the database.
 */
const connector = () => process.env.VERCEL_KMS_CONNECTOR?.trim()

export const kmsEnabled = () => Boolean(connector())

/** The name of an app's key in Vercel KMS. */
export const kmsKeyName = (appId: string) => `github-app-${appId}`

/** The team and project this deployment runs as, from its own identity token. */
function deploymentIdentity(oidcToken: string): { teamId: string; projectId: string } {
  const claims = JSON.parse(Buffer.from(oidcToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
    owner_id?: string
    project_id?: string
  }
  if (!claims.owner_id || !claims.project_id) throw new KmsError('The Vercel identity token names no team or project')
  return { teamId: claims.owner_id, projectId: claims.project_id }
}

/** Imports a GitHub App key into Vercel KMS, usable only by this project. Returns the KMS issuer ID. */
export async function importGitHubAppKey(appId: string, pem: string): Promise<string> {
  const uid = connector()
  if (!uid) throw new KmsError('VERCEL_KMS_CONNECTOR is not configured')

  const [token, oidcToken] = await Promise.all([getToken(uid, { subject: { type: 'app' } }), getVercelOidcToken()])
  const { teamId, projectId } = deploymentIdentity(oidcToken)
  const res = await fetch(`${VERCEL_API}/v1/kms/issuers?teamId=${encodeURIComponent(teamId)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: kmsKeyName(appId),
      algorithm: 'RS256',
      importKey: pem,
      policy: { kind: 'project-grant', teamId, projectId, environments: ['production', 'preview'] },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  // The response body is not logged: the request carried the key.
  if (!res.ok) throw new KmsError(`Vercel KMS import failed with ${res.status}`)
  const { id } = (await res.json()) as { id?: string }
  if (!id) throw new KmsError('Vercel KMS import returned no issuer ID')
  return id
}

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString('base64url')

/** Signs an RS256 JWT with a key in Vercel KMS, as this deployment. The key never leaves KMS. */
export async function signJwtWithKms(issuerId: string, claims: Record<string, unknown>): Promise<string> {
  const input = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`
  const { signature } = await signMessage({ issuerId, message: input })
  return `${input}.${base64url(signature)}`
}
