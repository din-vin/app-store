const patternCache = new Map<string, RegExp>()

/**
 * `*` matches any characters except `:`, so a wildcard can never
 * span claim segments (e.g. `repo:acme/*:environment:prod`).
 */
function compile(pattern: string): RegExp {
  let re = patternCache.get(pattern)
  if (!re) {
    const body = pattern
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^:]*')
    re = new RegExp(`^${body}$`)
    patternCache.set(pattern, re)
  }
  return re
}

export function isSubjectAllowed(subject: string, patterns: string[]): boolean {
  return patterns.some((pattern) => compile(pattern).test(subject))
}
