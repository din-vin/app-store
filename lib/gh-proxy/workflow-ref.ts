const patternCache = new Map<string, RegExp>()

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Matches a `job_workflow_ref` such as
 * `acme/infra/.github/workflows/deploy.yml@refs/heads/main`.
 * `*` stays within one path segment (no `/` or `@`); `**` matches anything,
 * e.g. `refs/heads/release/**`.
 */
export function matchesWorkflowRef(jobWorkflowRef: string, pattern: string): boolean {
  let re = patternCache.get(pattern)
  if (!re) {
    const body = pattern
      .split('**')
      .map((part) => part.split('*').map(escape).join('[^/@]*'))
      .join('.*')
    re = new RegExp(`^${body}$`)
    patternCache.set(pattern, re)
  }
  return re.test(jobWorkflowRef)
}
