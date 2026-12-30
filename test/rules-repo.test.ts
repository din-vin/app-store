import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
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
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
const app = { appId: '7', ownerLogin: 'acme' }

const realNow = Date.now
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  Date.now = realNow
})

/** A GitHub that serves `files` from the rules repository, or refuses to list it with `status`. */
function fakeGithub(files: Record<string, string>, status = 200, blobStatus = 200) {
  const requests = { listings: 0, blobs: 0, active: 0, maxActive: 0 }
  const sha = (text: string) => createHash('sha1').update(text).digest('hex')
  globalThis.fetch = (async (input: string | URL | Request) => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/installation')) return Response.json({ id: 1 })
    if (pathname === '/app/installations/1') {
      return Response.json({ id: 1, account: { login: 'acme', type: 'User' }, repository_selection: 'selected', permissions: {} })
    }
    if (pathname.endsWith('/access_tokens')) {
      return Response.json({ token: 't', expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    if (pathname.includes('/contents/')) {
      requests.listings++
      if (status !== 200) return new Response('', { status })
      return Response.json(Object.keys(files).map((name) => ({ name, type: 'file', sha: sha(files[name]) })))
    }
    requests.blobs++
    requests.maxActive = Math.max(requests.maxActive, ++requests.active)
    await new Promise<void>((resolve) => setImmediate(resolve))
    requests.active--
    if (blobStatus !== 200) return new Response('', { status: blobStatus })
    const text = Object.values(files).find((text) => pathname.endsWith(sha(text)))
    return text ? Response.json({ content: Buffer.from(text).toString('base64') }) : new Response('', { status: 404 })
  }) as typeof fetch
  return requests
}

const repo = (name: string) => ({ repository: `acme/${name}`, ref: 'main', appId: '9' })
const loadKey = async () => ({ pem })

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
  assert.equal((await loadRepoRules(repo('ok'), app, loadKey))?.length, 1)
  assert.equal(await loadRepoRules(repo('ok'), { ...app, appId: '8' }, loadKey), undefined)
})

test('an unreadable repository or a .yml file is an error, never "no rules file"', async () => {
  fakeGithub({}, 404)
  await assert.rejects(loadRepoRules(repo('missing'), app, loadKey), ConfigError)
  fakeGithub({ '7.yml': FILE })
  await assert.rejects(loadRepoRules(repo('yml'), app, loadKey), /ending in \.yaml/)
})

test('settings are checked', () => {
  assert.equal(rulesRepo({}), undefined)
  assert.throws(() => rulesRepo({ RULES_REPO: 'acme/rules' }), /RULES_APP_ID/)
  assert.throws(() => rulesRepo({ RULES_REPO: 'https://github.com/acme/rules', RULES_APP_ID: '9' }), /owner\/repo/)
})

test('a full admitted directory stays warm across concurrent scans and listing refreshes', async () => {
  const files = Object.fromEntries(Array.from({ length: 999 }, (_, id) => [`${id}.yaml`, `${FILE}# app ${id}\n`]))
  const requests = fakeGithub(files)
  const source = repo('full-snapshot')
  const scan = () => Promise.all(Object.keys(files).map((name) =>
    loadRepoRules(source, { appId: name.split('.')[0], ownerLogin: 'acme' }, loadKey),
  ))
  const results = await Promise.all([scan(), scan()])
  assert.ok(results.flat().every((rules) => rules?.length === 1))
  assert.equal(requests.listings, 1)
  assert.equal(requests.blobs, 999, 'overlapping scans share every in-flight blob')
  assert.ok(requests.maxActive <= 8, `at most eight blob reads, got ${requests.maxActive}`)
  await scan()
  assert.equal(requests.blobs, 999, 'warm scans do not evict each other')

  let now = realNow()
  Date.now = () => now
  now += 31_000
  await scan()
  assert.equal(requests.listings, 2)
  assert.equal(requests.blobs, 999, 'unchanged blobs survive a listing refresh')

  files['7.yaml'] = 'owner: acme\nworkflows: {}\n'
  delete files['8.yaml']
  now += 31_000
  assert.deepEqual(await loadRepoRules(source, app, loadKey), [])
  assert.equal(await loadRepoRules(source, { ...app, appId: '8' }, loadKey), undefined)
  assert.equal(requests.blobs, 1000, 'only the changed blob is fetched')

  files['7.yaml'] = 'owner: other\nworkflows: {}\n'
  now += 31_000
  await assert.rejects(loadRepoRules(source, app, loadKey), /belongs to acme/)
})

test('blob failures deny and are shared until the next listing refresh', async () => {
  const source = repo('failed-snapshot')
  const requests = fakeGithub({ '7.yaml': FILE }, 200, 403)
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => loadRepoRules(source, app, loadKey)))
  assert.ok(results.every((result) => result.status === 'rejected' && result.reason instanceof ConfigError))
  await assert.rejects(loadRepoRules(source, app, loadKey), ConfigError)
  assert.equal(requests.blobs, 1, 'failed reads do not retry on every request')
  const recovered = fakeGithub({ '7.yaml': FILE })
  Date.now = () => realNow() + 31_000
  assert.equal((await loadRepoRules(source, app, loadKey))?.length, 1)
  assert.equal(recovered.blobs, 1)
})

test('a truncated directory listing fails closed without reading blobs', async () => {
  const requests = fakeGithub(Object.fromEntries(Array.from({ length: 1000 }, (_, id) => [`${id}.yaml`, FILE])))
  await assert.rejects(loadRepoRules(repo('too-large'), app, loadKey), /too many files/)
  assert.equal(requests.blobs, 0)
})

test('a failed refresh denies instead of serving the previous rules snapshot', async () => {
  const source = repo('refresh-denied')
  fakeGithub({ '7.yaml': FILE })
  await loadRepoRules(source, app, loadKey)
  let now = realNow() + 31_000
  Date.now = () => now
  const denied = fakeGithub({}, 403)
  await assert.rejects(loadRepoRules(source, app, loadKey), ConfigError)
  await assert.rejects(loadRepoRules(source, app, loadKey), ConfigError)
  assert.equal(denied.listings, 1)
  assert.equal(denied.blobs, 0)

  now += 6_000
  const recovered = fakeGithub({ '7.yaml': FILE })
  assert.equal((await loadRepoRules(source, app, loadKey))?.length, 1)
  assert.equal(recovered.listings, 1)
  assert.equal(recovered.blobs, 0, 'recovery may reuse immutable blobs, but only after a successful listing')
})

test('a listing refresh remains shared even when GitHub takes longer than the TTL', async () => {
  const source = repo('slow-listing')
  const requests = fakeGithub({ '7.yaml': FILE })
  const fetch = globalThis.fetch
  let release!: () => void
  let started!: () => void
  const ready = new Promise<void>((resolve) => { started = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  let listings = 0
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/contents/')) {
      listings++
      started()
      await gate
    }
    return fetch(input)
  }) as typeof fetch
  const first = loadRepoRules(source, app, loadKey)
  await ready
  Date.now = () => realNow() + 31_000
  const second = loadRepoRules(source, app, loadKey)
  await new Promise<void>((resolve) => setImmediate(resolve))
  release()
  const results = await Promise.all([first, second])
  assert.ok(results.every((rules) => rules?.length === 1))
  assert.equal(listings, 1)
  assert.equal(requests.blobs, 1)
})
