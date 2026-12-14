/**
 * Glob matching for GitHub Actions `job_workflow_ref` values.
 *
 * `*` matches any run of characters except `/` and `@` (one path/ref segment).
 * `**` matches any run of characters, including `/` and `@`.
 *
 * Matching is a bounded DP walk over pattern tokens — not a backtracking RegExp —
 * so tenant-supplied wildcard rules cannot monopolize the worker.
 */

type Token = { type: 'lit'; value: string } | { type: 'star' } | { type: 'dstar' }

const tokenCache = new Map<string, Token[]>()

function tokenize(pattern: string): Token[] {
  let cached = tokenCache.get(pattern)
  if (cached) return cached

  const tokens: Token[] = []
  let lit = ''
  const flush = () => {
    if (!lit) return
    tokens.push({ type: 'lit', value: lit })
    lit = ''
  }

  for (let i = 0; i < pattern.length; ) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      flush()
      tokens.push({ type: 'dstar' })
      i += 2
      continue
    }
    if (pattern[i] === '*') {
      flush()
      tokens.push({ type: 'star' })
      i += 1
      continue
    }
    lit += pattern[i]
    i += 1
  }
  flush()

  tokenCache.set(pattern, tokens)
  return tokens
}

/** True when `subject` matches the whole `pattern` under the `*` / `**` rules above. */
export function matchesWorkflowRef(subject: string, pattern: string): boolean {
  if (subject === pattern) return true

  const tokens = tokenize(pattern)
  const m = subject.length
  // reachable[j] = tokens after the current step match subject[j..]
  let reachable = new Array<boolean>(m + 1).fill(false)
  reachable[m] = true

  for (let i = tokens.length - 1; i >= 0; i--) {
    const next = new Array<boolean>(m + 1).fill(false)
    const tok = tokens[i]

    if (tok.type === 'dstar') {
      // ** consumes any prefix; succeed if any later index is reachable.
      let any = false
      for (let j = m; j >= 0; j--) {
        any = any || reachable[j]
        next[j] = any
      }
    } else if (tok.type === 'star') {
      // * consumes [^/@]*; scan forward within the segment.
      for (let j = 0; j <= m; j++) {
        for (let k = j; ; k++) {
          if (reachable[k]) {
            next[j] = true
            break
          }
          if (k >= m) break
          const c = subject[k]
          if (c === '/' || c === '@') break
        }
      }
    } else {
      const lit = tok.value
      const len = lit.length
      for (let j = 0; j <= m - len; j++) {
        if (reachable[j + len] && subject.startsWith(lit, j)) next[j] = true
      }
    }

    reachable = next
  }

  return reachable[0] === true
}
