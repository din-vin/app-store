import assert from 'node:assert/strict'
import { before, beforeEach, test } from 'node:test'

process.env.SESSION_SECRET = 'test-only-9f3bA7xQ2mZr8LkV5tYw1NcE6uHs4JdP'
process.env.VERCEL_ENV = 'preview'
process.env.VERCEL_OIDC_TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.x`

const SITE = 'https://store-preview.vercel.app'
let subject: string | undefined = '1001'
/** GitHub user ID behind the token that Vercel Connect holds for a subject. */
let approvals: Record<string, number> = {}
let calls: { method: string; path: string; body: Record<string, any> }[] = []

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url === 'https://connect.vercel.com/oauth/token') {
    return Response.json({ access_token: 'connect-token', token_type: 'bearer', expires_in: 3600 })
  }
  if (url === 'https://connect.vercel.com/oauth/userinfo') return Response.json({ sub: subject, name: 'Same Name' })
  if (url === 'https://api.github.com/user') {
    const token = new Headers(init?.headers).get('authorization')!
    return Response.json({ id: Number(token.replace('Bearer token-of-', '')), login: 'someone', avatar_url: '' })
  }
  const { host, pathname } = new URL(url)
  if (host.endsWith('vercel.com') && pathname.startsWith('/v1/connect/')) {
    const body = JSON.parse(String(init?.body))
    calls.push({ method: init?.method ?? 'GET', path: decodeURIComponent(pathname), body })
    if (pathname.startsWith('/v1/connect/authorize/')) return Response.json({ url: 'https://connect.vercel.com/approve' })
    if (init?.method === 'DELETE') {
      delete approvals[body.subject.id]
      return new Response(null, { status: 204 })
    }
    const id = approvals[body.subject.id]
    if (id) return Response.json({ token: `token-of-${id}`, expiresAt: Date.now() + 3_600_000, connector: {} })
    return Response.json({ error: { code: 'user_authorization_required', message: 'no' } }, { status: 401 })
  }
  throw new Error(`unexpected request to ${url}`)
}) as typeof fetch

let NextRequest: typeof import('next/server').NextRequest
let route: typeof import('../app/api/auth/[...all]/route')
let getGithubUser: typeof import('../lib/github-identity').getGithubUser
let getAuth: typeof import('../lib/auth').getAuth

before(async () => {
  ;({ NextRequest } = await import('next/server'))
  route = await import('../app/api/auth/[...all]/route')
  ;({ getGithubUser } = await import('../lib/github-identity'))
  ;({ getAuth } = await import('../lib/auth'))
})

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
const headers = (cookie = '') => ({ host: new URL(SITE).host, 'x-forwarded-proto': 'https', cookie })

async function startSignIn() {
  const res = await route.GET(new NextRequest(`${SITE}/api/auth/login`, { headers: headers() }))
  return { url: new URL(res.headers.get('location')!), cookie: cookiesOf(res) }
}
const finishSignIn = (url: URL, cookie: string) => {
  const back = new URL(url.searchParams.get('redirect_uri')!)
  back.searchParams.set('code', 'code')
  back.searchParams.set('state', url.searchParams.get('state')!)
  return route.GET(new NextRequest(back, { headers: headers(cookie) }))
}
const sessionOf = (cookie: string) => getAuth().api.getSession({ headers: new Headers(headers(cookie)) })

beforeEach(() => {
  subject = '1001'
  approvals = {}
  calls = []
})

test('signs in through Connect on the address the person opened', async () => {
  const { url, cookie } = await startSignIn()
  assert.equal(url.origin + url.pathname, 'https://connect.vercel.com/oauth/authorize')
  assert.equal(url.searchParams.get('client_id'), 'github/app-store')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(new URL(url.searchParams.get('redirect_uri')!).origin, SITE)

  const res = await finishSignIn(url, cookie)
  assert.match(res.headers.get('location')!, /\/api\/auth\/authorize$/)
  assert.equal((await sessionOf(cookiesOf(res)))?.user.connectSubject, '1001')
})

test('keeps two people with the same name apart', async () => {
  const first = await startSignIn()
  const one = cookiesOf(await finishSignIn(first.url, first.cookie))
  subject = '2002'
  const second = await startSignIn()
  const two = cookiesOf(await finishSignIn(second.url, second.cookie))
  assert.equal((await sessionOf(one))?.user.connectSubject, '1001')
  assert.equal((await sessionOf(two))?.user.connectSubject, '2002')
})

test('refuses a callback from a browser that did not start the sign-in', async () => {
  const { url } = await startSignIn()
  const res = await finishSignIn(url, '')
  assert.match(res.headers.get('location')!, /error=/)
  assert.equal(await sessionOf(cookiesOf(res)), null)
})

test('refuses a sign-in without a subject', async () => {
  subject = undefined
  const { url, cookie } = await startSignIn()
  const res = await finishSignIn(url, cookie).catch(() => undefined)
  assert.equal(res ? await sessionOf(cookiesOf(res)) : null, null)
})

test('ignores a changed session cookie', async () => {
  const { url, cookie } = await startSignIn()
  const session = cookiesOf(await finishSignIn(url, cookie))
  assert.equal(await sessionOf(session.replace(/=[^;]{20}/g, '=AAAAAAAAAAAAAAAAAAAA')), null)
})

test('serves no other Better Auth endpoint', async () => {
  for (const path of ['get-session', 'list-accounts', 'callback/other']) {
    assert.equal((await route.GET(new NextRequest(`${SITE}/api/auth/${path}`))).status, 404)
  }
})

const authorize = async (cookie: string) =>
  (await route.GET(new NextRequest(`${SITE}/api/auth/authorize`, { headers: headers(cookie) }))).headers.get('location')
async function signInAs(id: string) {
  subject = id
  const { url, cookie } = await startSignIn()
  return cookiesOf(await finishSignIn(url, cookie))
}

test('asks for access to GitHub once, for the signed-in person', async () => {
  const cookie = await signInAs('3001')
  assert.equal(await authorize(cookie), 'https://connect.vercel.com/approve')
  const asked = calls.find((call) => call.path === '/v1/connect/authorize/github/app-store')!
  assert.deepEqual(asked.body.subject, { type: 'user', id: '3001' })
  assert.equal(asked.body.returnUrl, `${SITE}/apps`)

  approvals['3001'] = 3001
  assert.equal(await authorize(cookie), `${SITE}/apps`)
})

test("refuses and revokes a token when someone else opened the person's approval link", async () => {
  const cookie = await signInAs('3002')
  approvals['3002'] = 9999
  assert.equal(await getGithubUser('3002'), undefined)
  assert.equal(calls.filter((call) => call.method === 'DELETE').length, 1)
  assert.equal(await authorize(cookie), 'https://connect.vercel.com/approve')
})

test('refuses that token also when revoking it fails', async () => {
  approvals['3003'] = 9999
  const before = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    init?.method === 'DELETE' ? new Response(null, { status: 500 }) : before(input, init)) as typeof fetch
  try {
    assert.equal(await getGithubUser('3003'), undefined)
    assert.equal(await getGithubUser('3003'), undefined)
  } finally {
    globalThis.fetch = before
  }
})

test('asks nobody for access without a session', async () => {
  assert.equal(await authorize(''), `${SITE}/sign-in`)
  assert.equal(calls.length, 0)
})
