import assert from 'node:assert/strict'
import { before, beforeEach, test } from 'node:test'

process.env.BETTER_AUTH_SECRET = 'test-only-9f3bA7xQ2mZr8LkV5tYw1NcE6uHs4JdP'
process.env.GITHUB_LOGIN_CONNECTOR = 'github/login'
process.env.VERCEL_ENV = 'preview'
process.env.VERCEL_OIDC_TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.x`

const SITE = 'https://store-preview.vercel.app'
let subject: string | undefined = '1001'

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url === 'https://connect.vercel.com/oauth/token') {
    return Response.json({ access_token: 'connect-token', token_type: 'bearer', expires_in: 3600 })
  }
  if (url === 'https://connect.vercel.com/oauth/userinfo') return Response.json({ sub: subject, name: 'Same Name' })
  throw new Error(`unexpected request to ${url}`)
}) as typeof fetch

let NextRequest: typeof import('next/server').NextRequest
let login: typeof import('../app/auth/login/route')
let callback: typeof import('../app/api/auth/[...all]/route')
let getAuth: typeof import('../lib/auth').getAuth
let isSameGithubUser: typeof import('../lib/github-user-token').isSameGithubUser

before(async () => {
  ;({ NextRequest } = await import('next/server'))
  login = await import('../app/auth/login/route')
  callback = await import('../app/api/auth/[...all]/route')
  ;({ getAuth } = await import('../lib/auth'))
  ;({ isSameGithubUser } = await import('../lib/github-user-token'))
})

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
const headers = (cookie = '') => ({ host: new URL(SITE).host, 'x-forwarded-proto': 'https', cookie })

async function startSignIn() {
  const res = await login.GET(new NextRequest(`${SITE}/auth/login`, { headers: headers() }))
  return { url: new URL(res.headers.get('location')!), cookie: cookiesOf(res) }
}
const finishSignIn = (url: URL, cookie: string) => {
  const back = new URL(url.searchParams.get('redirect_uri')!)
  back.searchParams.set('code', 'code')
  back.searchParams.set('state', url.searchParams.get('state')!)
  return callback.GET(new Request(back, { headers: headers(cookie) }))
}
const sessionOf = (cookie: string) => getAuth().api.getSession({ headers: new Headers(headers(cookie)) })

beforeEach(() => {
  subject = '1001'
})

test('signs in through Connect on the address the person opened', async () => {
  const { url, cookie } = await startSignIn()
  assert.equal(url.origin + url.pathname, 'https://connect.vercel.com/oauth/authorize')
  assert.equal(url.searchParams.get('client_id'), 'github/login')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(new URL(url.searchParams.get('redirect_uri')!).origin, SITE)

  const res = await finishSignIn(url, cookie)
  assert.match(res.headers.get('location')!, /\/apps$/)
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
    assert.equal((await callback.GET(new Request(`${SITE}/api/auth/${path}`))).status, 404)
  }
})

test('only accepts the GitHub token of the person who signed in', () => {
  assert.equal(isSameGithubUser('1001', 1001), true)
  assert.equal(isSameGithubUser('1001', 2002), false)
  assert.equal(isSameGithubUser('usr_1001', 1001), false)
  assert.equal(isSameGithubUser('NaN', Number.NaN), false)
})
