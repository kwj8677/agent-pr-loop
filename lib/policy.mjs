import { forbidden, sensitive } from './safety.mjs'

export function verdict(findings) {
  const counts = [0, 0, 0]
  for (const f of findings) {
    if (
      ![0, 1, 2].includes(f.level) ||
      typeof f.path !== 'string' ||
      !Number.isSafeInteger(f.line) ||
      f.line < 1 ||
      typeof f.message !== 'string' ||
      !f.message.trim()
    )
      throw Error('invalid finding')
    counts[f.level]++
  }
  return `<!-- verdict:p0=${counts[0]} p1=${counts[1]} p2=${counts[2]} -->`
}

export function parse(text) {
  const matches = [...text.matchAll(/^<!-- verdict:p0=(\d+) p1=(\d+) p2=(\d+) -->$/gm)]
  if (matches.length !== 1) throw Error('missing or ambiguous verdict')
  return matches[0].slice(1).map(Number)
}

export function render(review) {
  return [
    '<!-- agent-pr-loop:review -->',
    `<!-- head=${review.head} base=${review.base} version=${review.version} -->`,
    verdict(review.findings),
    ...review.findings.map((f) => `- P${f.level} ${f.path}:${f.line} ${f.message}`),
  ].join('\n')
}

export function refuted(f, sources) {
  if (f.level > 1) return false
  if (!Object.hasOwn(sources, f.path)) return true
  const src = sources[f.path]
  if (src == null) return false
  const lines = src.replace(/\n$/, '').split('\n')
  if (!src || f.line > lines.length) return true
  const id = /^undefined: ([A-Za-z_]\w*)$/.exec(f.message)?.[1]
  if (
    id &&
    lines
      .slice(0, f.line)
      .some((line) =>
        new RegExp('^(?:export )?(?:let|const|var|function|class) ' + id + '\\b').test(line),
      )
  )
    return true
  const api =
    /^unsupported: (fetch|structuredClone|AbortController|URL|Object\.hasOwn|Array\.fromAsync)$/.exec(
      f.message,
    )?.[1]
  return !!api && typeof api.split('.').reduce((v, k) => v?.[k], globalThis) === 'function'
}

export function excluded(p) {
  return (
    !p.open ||
    p.draft ||
    p.labels.some((l) =>
      ['hold', 'wip', 'do-not-merge', 'no-auto-merge', 'auto-merge-blocked'].includes(l),
    )
  )
}

export function gate(p, review, config) {
  if (excluded(p)) return 'excluded'
  if (p.mergeable == null || p.status === 'unknown') return 'unknown'
  if (!p.mergeable || p.status === 'dirty') return 'conflict'
  if (review?.head !== p.head || review.base !== p.base || review.version !== config.version)
    return 'stale-review'
  if (p.incomplete || p.leak) return 'unsafe-diff'
  if (parse(render(review))[0]) return 'p0'
  if (p.diffSize > config.diff) return 'partial-review'
  if (p.ci !== 'green') return p.ci
  if (p.status !== 'clean') return 'merge-state'
  if (p.paths.some(forbidden) && !p.labels.includes('auto-merge-override')) return 'risk'
  return 'merge'
}

export function attempt(p, state, reason, limit) {
  if (excluded(p)) return 'excluded'
  if (state.count >= limit) return 'block'
  if (state.reasons.includes(reason)) return 'repeat'
  return 'fix'
}

export function recover(p, expected, cycles, config) {
  if (excluded(p)) return 'excluded'
  if (p.head !== expected) return 'head-changed'
  if (p.mergeable == null || p.status === 'unknown') return 'wait'
  if (p.age >= config.staleDays && config.staleDays > 0) return 'close'
  if (cycles >= config.maxCycles) return 'block'
  if (!p.mergeable || p.status === 'dirty') return 'rebase'
  return 'retry'
}

export function safeFinding(f) {
  return {
    level: f.level,
    path: f.path,
    line: f.line,
    message: sensitive(f.message)
      ? '[masked]'
      : f.message
          .replace(/[<>`@\r\n\[\]]/g, ' ')
          .slice(0, 500)
          .trim() || '[masked]',
  }
}
