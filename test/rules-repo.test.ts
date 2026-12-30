import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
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

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** A GitHub that serves `files` from the rules repository, or refuses to list it with `status`. */
function fakeGithub(files: Record<string, string>, status = 200) {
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
      if (status !== 200) return new Response('', { status })
      return Response.json(Object.keys(files).map((name) => ({ name, type: 'file', sha: `${pathname}-${name}`.replaceAll('/', '_') })))
    }
    const name = Object.keys(files).find((file) => pathname.endsWith(file))
    return name ? Response.json({ content: Buffer.from(files[name]).toString('base64') }) : new Response('', { status: 404 })
  }) as typeof fetch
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
