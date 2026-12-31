import assert from 'node:assert/strict'
import { createSign, generateKeyPairSync, createVerify } from 'node:crypto'
import { afterEach, test } from 'node:test'
import { createAppJwt } from '@/lib/github-app'
import { importGitHubAppKey } from '@/lib/vercel-kms'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
process.env.VERCEL_OIDC_TOKEN = `${part({ alg: 'none' })}.${part({ owner_id: 'team_1', project_id: 'prj_1', environment: 'production', iat: now, exp: now + 3600 })}.x`
delete process.env.VERCEL_KMS_CONNECTOR

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function fakeVercel(importStatus = 200) {
  const requests: { path: string; authorization: string | null; body: any }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const { pathname } = new URL(request.url)
    const body = JSON.parse((await request.text()) || '{}')
    requests.push({ path: pathname, authorization: request.headers.get('authorization'), body })
    if (pathname.startsWith('/v1/connect/token/')) {
      return Response.json({ token: 'connector-token', expiresAt: Date.now() + 3_600_000, connector: { id: 'c', uid: 'vercel/kms', type: 'vercel' } })
    }
    if (pathname === '/v1/kms/issuers') return Response.json({ id: 'iss_1' }, { status: importStatus })
    if (pathname === '/v1/kms/issuers/iss_1/sign/message') {
      const signature = createSign('RSA-SHA256').update(Buffer.from(body.message, 'base64')).sign(privateKey, 'base64')
      return Response.json({ signature, keyId: 'k', algorithm: 'RS256', fingerprint: 'f' })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
  return requests
}

test('a key is imported through vercel/kms without configuration and granted to this project alone', async () => {
  const requests = fakeVercel()
  assert.equal(await importGitHubAppKey('7', pem), 'iss_1')
  const tokenRequest = requests.find((request) => request.path.startsWith('/v1/connect/token/'))!
  assert.equal(decodeURIComponent(tokenRequest.path), '/v1/connect/token/vercel/kms')
  assert.deepEqual(tokenRequest.body.subject, { type: 'app' })
  const { authorization, body } = requests.find((request) => request.path === '/v1/kms/issuers')!
  assert.equal(authorization, 'Bearer connector-token')
  assert.equal(body.name, 'github-app-7')
  assert.equal(body.importKey, pem)
  assert.equal(body.policy.teamId, 'team_1')
  assert.equal(body.policy.projectId, 'prj_1')
  assert.deepEqual(body.policy.environments, ['production'])
})

test('a refused import is an error', async () => {
  fakeVercel(403)
  await assert.rejects(importGitHubAppKey('7', pem), /failed with 403/)
})

test('an app JWT signed in KMS verifies with the app key', async () => {
  const requests = fakeVercel()
  const jwt = await createAppJwt('7', { kmsIssuerId: 'iss_1' })
  const [header, payload, signature] = jwt.split('.')
  assert.ok(createVerify('RSA-SHA256').update(`${header}.${payload}`).verify(publicKey, signature, 'base64url'))
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  assert.equal(claims.iss, '7')
  assert.ok(claims.exp - claims.iat <= 600)
  assert.equal(requests[0].authorization, `Bearer ${process.env.VERCEL_OIDC_TOKEN}`)
})
