#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2] || 'test-results/scenarios'
const outDir = process.argv[3] || 'test-results'
const catalogPath = process.env.OIDC_CATALOG || 'scenarios/catalog.json'
fs.mkdirSync(outDir, { recursive: true })
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'))
// OIDC_ONLY names the one scenario that runs against this target. Empty means all of them.
const expectedIds = (catalog.scenarios || []).map((s) => s.id).filter((id) => !process.env.OIDC_ONLY || id === process.env.OIDC_ONLY)
if (expectedIds.length === 0) {
  console.error(`catalog ${catalogPath} has no scenarios`)
  process.exit(1)
}
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []
const scenarios = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
const seen = new Set(scenarios.map((s) => s.id))
for (const id of expectedIds) {
  if (!seen.has(id)) {
    scenarios.push({
      id,
      name: id,
      status: 'failed',
      duration_ms: 0,
      assertions: [{ id: 'missing_result', status: 'failed', message: `missing result for required scenario ${id}` }],
    })
  }
}
const unexpected = scenarios.filter((s) => !expectedIds.includes(s.id)).map((s) => s.id)
scenarios.sort((a, b) => a.id.localeCompare(b.id))

const passed = scenarios.filter((s) => s.status === 'passed').length
const failed = scenarios.filter((s) => s.status === 'failed').length
const skipped = scenarios.filter((s) => s.status === 'skipped').length
const incomplete = expectedIds.some((id) => !seen.has(id)) || unexpected.length > 0
const report = {
  schema_version: 1,
  suite: 'oidc-exchange',
  suite_id: 'oidc-exchange',
  name: 'OIDC token exchange scenarios',
  status: failed || incomplete || scenarios.length === 0 ? 'failed' : 'passed',
  counts: { total: scenarios.length, passed, failed, skipped },
  scenarios,
  labels: {
    feature: 'oidc-token-exchange',
    layer: 'e2e',
    framework: 'github-actions',
  },
  artifacts: {
    junit: 'junit.xml',
    report: 'report.json',
  },
  generated_at: new Date().toISOString(),
  source: {
    repository: process.env.GITHUB_REPOSITORY || null,
    sha: process.env.GITHUB_SHA || null,
    run_id: process.env.GITHUB_RUN_ID || null,
    run_url: process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null,
    workflow: process.env.GITHUB_WORKFLOW || null,
  },
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2))

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const cases = scenarios
  .map((s) => {
    const asserts = (s.assertions || [])
      .map((a) => {
        if (a.status === 'failed') {
          return `<testcase classname="${esc(s.id)}" name="${esc(a.id)}" time="0"><failure message="${esc(a.message)}"/></testcase>`
        }
        if (a.status === 'skipped') {
          return `<testcase classname="${esc(s.id)}" name="${esc(a.id)}" time="0"><skipped/></testcase>`
        }
        return `<testcase classname="${esc(s.id)}" name="${esc(a.id)}" time="0"/>`
      })
      .join('\n')
    return asserts || `<testcase classname="${esc(s.id)}" name="${esc(s.id)}" time="${(s.duration_ms || 0) / 1000}"${s.status === 'failed' ? `><failure message="${esc(s.name)}"/></testcase>` : '/>'}`
  })
  .join('\n')

const junit = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="oidc-exchange" tests="${report.counts.total}" failures="${report.counts.failed}" skipped="${report.counts.skipped}" time="0" timestamp="${report.generated_at}">
${cases}
</testsuite>
`
fs.writeFileSync(path.join(outDir, 'junit.xml'), junit)

const lines = [
  `### OIDC exchange suite: **${report.status}**`,
  '',
  `| Scenario | Status | Duration |`,
  `| --- | --- | --- |`,
  ...scenarios.map((s) => `| \`${s.id}\` | ${s.status} | ${s.duration_ms ?? 0}ms |`),
  '',
  `Totals: ${passed} passed, ${failed} failed, ${skipped} skipped, ${report.counts.total} total.`,
  '',
  `Artifacts: \`report.json\` (schema_version=1), \`junit.xml\`.`,
]
const summary = process.env.GITHUB_STEP_SUMMARY
if (summary) fs.appendFileSync(summary, lines.join('\n') + '\n')
console.log(JSON.stringify({ status: report.status, counts: report.counts, source: report.source }, null, 2))
if (unexpected.length) console.error(`unexpected scenario results: ${unexpected.join(', ')}`)
if (failed || incomplete || scenarios.length === 0) process.exit(1)
