import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ConfigError, type WorkflowRule } from '@/lib/github-app'
import { loadRepoRules, parseRulesFile, rulesRepo, toRulesFile } from '@/lib/rules-repo'

const REF = 'acme/tools/.github/workflows/visibility.yml@refs/heads/main'
const FILE = `
owner: acme
workflows:
  ${REF}:
    repositoryIds: ["42"]
    callers: [partner/caller]
    installations: "*"
    repositories: ["*"]
    permissions: { metadata: read, administration: write }
`
const app = { appId: '7', ownerLogin: 'acme' }

process.env.VERCEL_OIDC_TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.x`
const tokenRequests: { connector: string; body: any }[] = []

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** A GitHub that serves `files` from the rules repository, or refuses to list it with `status`. */
function fakeGithub(files: Record<string, string>, status = 200) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    if (pathname.startsWith('/v1/connect/token/')) {
      tokenRequests.push({ connector: decodeURIComponent(pathname.split('/').pop()!), body: JSON.parse(String(init?.body)) })
      const connector = { id: 'c', uid: 'github/app-store', type: 'github' }
      return Response.json({ token: 't', expiresAt: Date.now() + 3_600_000, connector })
    }
    if (pathname.includes('/contents/')) {
      if (status !== 200) return new Response('', { status })
      return Response.json(Object.keys(files).map((name) => ({ name, type: 'file', sha: `${pathname}-${name}`.replaceAll('/', '_') })))
    }
    const name = Object.keys(files).find((file) => pathname.endsWith(file))
    return name ? Response.json({ content: Buffer.from(files[name]).toString('base64') }) : new Response('', { status: 404 })
  }) as typeof fetch
}

const repo = (name: string) => ({ repository: `acme/${name}`, ref: 'main'})

test('a rules file becomes workflow rules', () => {
  assert.deepEqual(parseRulesFile(FILE, '7', 'Acme'), [
    {
      jobWorkflowRef: REF,
      repositoryIds: ['42'],
      callers: ['partner/caller'],
      installations: '*',
      repositories: '*',
      permissions: { metadata: 'read', administration: 'write' },
    },
  ])
})

test('an empty workflow list denies everything', () => {
  assert.deepEqual(parseRulesFile('owner: acme\nworkflows: {}\n', '7', 'acme'), [])
})

test('unsafe or mistyped files are refused', () => {
  const bad: [string, RegExp][] = [
    ['workflows: {}', /owner/],
    ['owner: other\nworkflows: {}', /belongs to acme/],
    ['owner: acme', /must be an object/],
    ['owner: acme\nworkflow: {}', /unknown setting "workflow"/],
    [FILE.replace('repositoryIds: ["42"]', ''), /must list repositoryIds/],
    [FILE.replace('callers', 'caller'), /unknown setting "caller"/],
    [FILE.replace('administration: write', 'administration: all'), /administration/],
    [`${FILE}${FILE.split('workflows:\n')[1]}`, /not valid YAML/],
  ]
  for (const [text, message] of bad) {
    assert.throws(() => parseRulesFile(text, '7', 'acme'), (error: Error) => error instanceof ConfigError && message.test(error.message))
  }
})

test('exported rules read back unchanged', () => {
  const rules: WorkflowRule[] = [
    ...parseRulesFile(FILE, '7', 'acme'),
    { jobWorkflowRef: `${REF}-2`, repositoryIds: ['1'], callers: 'owner', installations: 'own', repositories: ['a'], permissions: '*' },
  ]
  assert.deepEqual(parseRulesFile(toRulesFile({ name: 'App', ownerLogin: 'acme' }, rules), '7', 'acme'), rules)
})

test('rules load from the repository, and only an app without a file gets none', async () => {
  fakeGithub({ '7.yaml': FILE, 'README.md': '' })
  assert.equal((await loadRepoRules(repo('ok'), app))?.length, 1)
  assert.equal(await loadRepoRules(repo('ok'), { ...app, appId: '8' }), undefined)
})

test('an unreadable repository or a .yml file is an error, never "no rules file"', async () => {
  fakeGithub({}, 404)
  await assert.rejects(loadRepoRules(repo('missing'), app), ConfigError)
  fakeGithub({ '7.yml': FILE })
  await assert.rejects(loadRepoRules(repo('yml'), app), /ending in \.yaml/)
})

test('many callers share one reading of every file, and an unchanged file is not read again', async () => {
  const ids = Array.from({ length: 900 }, (_, index) => String(index + 100))
  let pending = 0
  let mostPending = 0
  const seen = { lists: 0, blobs: 0 }
  fakeGithub(Object.fromEntries(ids.map((id) => [`${id}.yaml`, FILE])))
  const github = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/contents/')) seen.lists++
    if (!url.includes('/git/blobs/')) return github(input, init)
    seen.blobs++
    mostPending = Math.max(mostPending, ++pending)
    await new Promise((resolve) => setImmediate(resolve))
    pending--
    return github(input, init)
  }) as typeof fetch
  const scan = () => Promise.all(ids.map((appId) => loadRepoRules(repo('many'), { ...app, appId })))

  await Promise.all([scan(), scan()])
  await scan()
  assert.deepEqual(seen, { lists: 1, blobs: 900 })
  assert.ok(mostPending <= 10, `${mostPending} reads at once`)

  const realNow = Date.now
  Date.now = () => realNow() + 31_000
  try {
    await scan()
  } finally {
    Date.now = realNow
  }
  assert.deepEqual(seen, { lists: 2, blobs: 900 })
})

test('a file that could not be read is tried again later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  fakeGithub({ '7.yaml': FILE })
  const github = globalThis.fetch
  let down = true
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    down && String(input).includes('/git/blobs/') ? new Response('', { status: 502 }) : github(input, init)) as typeof fetch
  await assert.rejects(loadRepoRules(repo('flaky'), app), ConfigError)
  down = false
  // The snapshot is renewed while the failure is still remembered.
  t.mock.timers.setTime(Date.now() + 31_000)
  await assert.rejects(loadRepoRules(repo('flaky'), app), ConfigError)
  t.mock.timers.tick(5_000)
  assert.equal((await loadRepoRules(repo('flaky'), app))?.length, 1)
})

test('the token can only read the rules repository, and a refused one is not used again', async () => {
  tokenRequests.length = 0
  fakeGithub({}, 401)
  await assert.rejects(loadRepoRules(repo('refused'), app), ConfigError)
  await new Promise((resolve) => setImmediate(resolve))
  const realNow = Date.now
  Date.now = () => realNow() + 6_000
  try {
    fakeGithub({ '7.yaml': FILE })
    assert.equal((await loadRepoRules(repo('refused'), app))?.length, 1)
  } finally {
    Date.now = realNow
  }
  assert.equal(tokenRequests.length, 2)
  for (const { connector, body } of tokenRequests) {
    assert.equal(connector, 'github/app-store')
    assert.deepEqual(body.subject, { type: 'app' })
    assert.deepEqual(body.authorizationDetails, [
      { type: 'github_app_installation', permissions: ['contents:read'], repositories: ['acme/refused'] },
    ])
  }
})

test('settings are checked', () => {
  assert.equal(rulesRepo({}), undefined)
  assert.deepEqual(rulesRepo({ RULES_REPO: 'acme/rules' }), { repository: 'acme/rules', ref: 'main' })
  assert.throws(() => rulesRepo({ RULES_REPO: 'https://github.com/acme/rules' }), /owner\/repo/)
})
