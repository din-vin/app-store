import assert from 'node:assert/strict'
import { createHash, createSign, generateKeyPairSync, type KeyPairKeyObjectResult } from 'node:crypto'
import { after, before, test } from 'node:test'

// Runs the real endpoints against an empty scratch database:
//   TEST_DATABASE_URL=postgres://... pnpm test
// The database must hold the `github_apps` and `workflow_rules` tables. Their rows are deleted.
const url = process.env.TEST_DATABASE_URL
const options = { skip: !url && 'TEST_DATABASE_URL is not set' }

const REF = 'acme/tools/.github/workflows/v.yml@refs/heads/main'
const [idp, appKey, readerKey] = [0, 1, 2].map(() => generateKeyPairSync('rsa', { modulusLength: 2048 }))
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const sign = (key: KeyPairKeyObjectResult, data: string | Buffer) => createSign('RSA-SHA256').update(data).sign(key.privateKey)
const now = Math.floor(Date.now() / 1000)

const signingInput = `${part({ alg: 'RS256', typ: 'JWT', kid: 'k' })}.${part({
  iss: 'https://idp.test',
  aud: 'https://svc.test',
  iat: now,
  exp: now + 600,
  repository: 'partner/caller',
  repository_owner: 'partner',
  repository_id: '42',
  job_workflow_ref: REF,
})}`
const oidcToken = `${signingInput}.${sign(idp, signingInput).toString('base64url')}`

let files: Record<string, string> = {}
let appOwner = 'acme'
let requested: unknown

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const { pathname } = new URL(request.url)
  if (pathname.endsWith('/jwks')) {
    return Response.json({ keys: [{ ...idp.publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] })
  }
  if (pathname.endsWith('/sign/message')) {
    const message = Buffer.from((await request.json()).message, 'base64')
    const signature = sign(appKey, message).toString('base64')
    return Response.json({ signature, keyId: 'k', algorithm: 'RS256', fingerprint: 'f' })
  }
  if (pathname === '/app') {
    return Response.json({ owner: { login: appOwner, type: 'User' }, permissions: { metadata: 'read' } })
  }
  if (pathname.endsWith('/installation')) return Response.json({ id: 1 })
  const installation = { id: 5, account: { login: 'acme', type: 'User' }, repository_selection: 'all', permissions: {} }
  if (pathname === '/app/installations') return Response.json([installation])
  if (/^\/app\/installations\/\d+$/.test(pathname)) return Response.json({ ...installation, id: Number(pathname.split('/')[3]) })
  if (pathname.endsWith('/access_tokens')) {
    if (pathname.includes('/5/')) requested = await request.json()
    return Response.json({ token: 'issued', expires_at: new Date(Date.now() + 3_600_000).toISOString() })
  }
  const sha = (text: string) => createHash('sha1').update(text).digest('hex')
  if (pathname.includes('/contents/')) {
    return Response.json(Object.entries(files).map(([name, text]) => ({ name, type: 'file', sha: sha(text) })))
  }
  const text = Object.values(files).find((value) => pathname.endsWith(sha(value)))
  return text ? Response.json({ content: Buffer.from(text).toString('base64') }) : new Response('', { status: 404 })
}

const rules = (repositoryId: string) => `
owner: acme
workflows:
  ${REF}:
    repositoryIds: ["${repositoryId}"]
    callers: [partner/caller]
    installations: "*"
    repositories: ["*"]
    permissions: { metadata: read }
`

const realNow = Date.now
let skew = 0
/** Changes the repository and lets the cached listing expire. */
function commit(next: Record<string, string>) {
  files = next
  skew += 31_000
}

async function exchange() {
  const { POST } = await import('@/app/api/token/route')
  const res = await POST(
    new Request('https://svc.test/api/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: oidcToken,
        subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
        app_id: '7',
        installation_id: '5',
      }),
    }),
  )
  return res.status
}

async function listed() {
  const { GET } = await import('@/app/api/installations/route')
  const res = await GET(new Request('https://svc.test/api/installations', { headers: { authorization: `Bearer ${oidcToken}` } }))
  return ((await res.json()) as unknown[]).length
}

before(async () => {
  if (!url) return
  Object.assign(process.env, {
    DATABASE_URL: url,
    CREDENTIALS_ENCRYPTION_KEY: 'test'.repeat(10),
    OIDC_AUDIENCE: 'https://svc.test',
    OIDC_ISSUER: 'https://idp.test',
    VERCEL_OIDC_TOKEN: `${part({ alg: 'none' })}.${part({ owner_id: 't', project_id: 'p', iat: now, exp: now + 3600 })}.x`,
    RULES_REPO: 'acme/rules',
    RULES_APP_ID: '9',
  })
  globalThis.fetch = fakeFetch as typeof fetch
  Date.now = () => realNow() + skew

  const { db, ensureSchema } = await import('@/lib/db')
  const { githubApps, workflowRules } = await import('@/lib/db/schema')
  const { encryptSecret, secretContext } = await import('@/lib/crypto')
  await ensureSchema()
  await db.delete(githubApps)
  await db.delete(workflowRules)
  const app = {
    slug: 's', name: 'n', ownerLogin: 'acme', ownerType: 'User', htmlUrl: 'h', clientId: 'c', clientSecretEnc: 'x',
    permissions: { metadata: 'read' as const }, presets: [], createdBy: 'u',
  }
  const pem = readerKey.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
  await db.insert(githubApps).values([
    { ...app, appId: '7', privateKeyEnc: '', kmsIssuerId: 'iss_1' },
    { ...app, appId: '9', privateKeyEnc: encryptSecret(pem, secretContext('9', 'private_key')) },
  ])
  // A database rule that allows everything, so a denial below can only come from the file.
  await db.insert(workflowRules).values({
    appId: '7', jobWorkflowRef: REF, repositoryIds: ['42'], repositories: ['*'], permissions: {}, allPermissions: true,
    installations: '*', callers: '*', createdBy: 'u',
  })
})

after(async () => {
  Date.now = realNow
  if (url) await (await import('@/lib/db')).pool.end()
})

test('rules files decide, and never fall back when they are wrong', options, async (t) => {
  await t.test('the file grants exactly what it lists, with the key in KMS', async () => {
    commit({ '7.yaml': rules('42') })
    assert.equal(await exchange(), 200)
    assert.deepEqual(requested, { permissions: { metadata: 'read' } })
    assert.equal(await listed(), 1)
  })
  await t.test('the file denies what the database would allow', async () => {
    commit({ '7.yaml': rules('43') })
    assert.equal(await exchange(), 403)
    assert.equal(await listed(), 0)
  })
  await t.test('a broken file denies', async () => {
    commit({ '7.yaml': 'owner: [' })
    assert.equal(await exchange(), 500)
    assert.equal(await listed(), 0)
  })
  await t.test('an app without a file keeps its database rules', async () => {
    commit({ 'README.md': 'x' })
    assert.equal(await exchange(), 200)
    assert.deepEqual(requested, {})
  })
  await t.test('a transferred app is denied until its file names the new owner', async () => {
    commit({ '7.yaml': rules('42') })
    appOwner = 'buyer'
    assert.equal(await exchange(), 500)
  })
})
