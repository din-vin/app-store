import { decryptSecret, secretContext } from '@/lib/crypto'
import type { githubApps } from '@/lib/db/schema'

/** What signs as a GitHub App: a key held in Vercel KMS, or a PEM key. */
export type AppKey = { kmsIssuerId: string } | { pem: string }

/** The stored app's key. A PEM key is decrypted here, so call this only once the caller is authorized. */
export function storedAppKey(
  app: Pick<typeof githubApps.$inferSelect, 'appId' | 'kmsIssuerId' | 'privateKeyEnc'>,
): AppKey {
  if (app.kmsIssuerId) return { kmsIssuerId: app.kmsIssuerId }
  return { pem: decryptSecret(app.privateKeyEnc, secretContext(app.appId, 'private_key')) }
}
