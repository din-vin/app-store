const patternCache = new Map<string, RegExp>()

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function compile(kind: 'sub' | 'ref', pattern: string): RegExp {
  const key = `${kind}\n${pattern}`
  let re = patternCache.get(key)
  if (!re) {
    const body =
      kind === 'sub'
        ? pattern.split('*').map(escape).join('[^:]*')
        : pattern
            .split('**')
            .map((part) => part.split('*').map(escape).join('[^/@]*'))
            .join('.*')
    re = new RegExp(`^${body}$`)
    patternCache.set(key, re)
  }
  return re
}

/**
 * `*` matches any characters except `:`, so a wildcard can never
 * span claim segments (e.g. `repo:acme/*:environment:prod`).
 */
export function isSubjectAllowed(subject: string, patterns: string[]): boolean {
  return patterns.some((pattern) => compile('sub', pattern).test(subject))
}

/**
 * Matches a `job_workflow_ref` such as
 * `acme/infra/.github/workflows/deploy.yml@refs/heads/main`.
 * `*` stays within one path segment (no `/` or `@`); `**` matches anything,
 * e.g. `refs/heads/release/**`.
 */
export function matchesWorkflowRef(jobWorkflowRef: string, pattern: string): boolean {
  return compile('ref', pattern).test(jobWorkflowRef)
}
