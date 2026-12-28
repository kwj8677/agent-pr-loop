import { createHash } from 'node:crypto'
import { distribute, forbidden, redact, sensitive } from './safety.mjs'
import { attempt, excluded, gate, recover, refuted, render, safeFinding, verdict } from './policy.mjs'
import { receipt } from './github.mjs'
import { invalidProviderResponse, provide, providerFailureCode } from './provider.mjs'
import { publish } from './repair.mjs'

export const defaults = {
  version: 'v1.0.0',
  files: 3,
  bytes: 64000,
  lines: 80,
  diff: 24000,
  maxFixes: 2,
  maxCycles: 3,
  staleDays: 0,
  checks: [],
  verify: false,
  rebase: false,
}

export function sticky(rows, kind) {
  const found = rows.filter((r) => r.body.startsWith(`<!-- agent-pr-loop:${kind} -->\n`))
  if (found.length > 1) throw Error('duplicate marker')
  return found[0]
}

export async function reviewDiff(snapshot, diff, sources, config, ask = provide) {
  const answer = await ask('review', { diff: distribute(diff, config.diff) }, config)
  const findings = answer?.findings
  if (!Array.isArray(findings) || findings.length > 50) throw invalidProviderResponse()
  try {
    verdict(findings)
  } catch {
    throw invalidProviderResponse()
  }
  const kept = []
  for (const f of findings) {
    if (refuted(f, sources)) continue
    if (config.verify && f.level < 2 && sources[f.path]) {
      const answer = await ask(
        'verify',
        { finding: safeFinding(f), source: redact(sources[f.path]).slice(0, config.diff) },
        config,
      )
      if (typeof answer?.confirmed !== 'boolean') throw invalidProviderResponse()
      if (!answer.confirmed) continue
    }
    if (!snapshot.paths.includes(f.path) || sensitive(f.path)) throw invalidProviderResponse()
    kept.push(safeFinding(f))
  }
  return { head: snapshot.head, base: snapshot.base, version: config.version, findings: kept }
}

function readReview(body, p, c) {
  if (!body) return
  const findings = body
    .split('\n')
    .slice(3)
    .map((line) => {
      const m = /^- P([012]) (.+):(\d+) (.+)$/.exec(line)
      if (!m) throw Error('invalid marker')
      return { level: Number(m[1]), path: m[2], line: Number(m[3]), message: m[4] }
    })
  const review = { head: p.head, base: p.base, version: c.version, findings }
  if (body === render(review)) return review
}

function inspect(p, api) {
  const files = api.files()
  p.paths = files.map((f) => f.filename)
  p.incomplete =
    files.length !== p.total ||
    !files.length ||
    files.some(
      (f) =>
        !f.patch ||
        f.patch.split('\n').filter((s) => /^[+-]/.test(s)).length !== f.changes ||
        !/^[\w./-]+$/.test(f.filename) ||
        sensitive(f.filename) ||
        f.previous_filename,
    )
  const diff = files
    .map(
      (f) =>
        `diff --git a/${f.filename} b/${f.filename}\n--- a/${f.filename}\n+++ b/${f.filename}\n${f.patch}\n`,
    )
    .join('')
  p.leak =
    files.some((f) =>
      /(^|\/)(\.env[^/]*|.*(?:credential|secret).*|.*\.(key|pem|p12|pfx)|id_rsa|id_ed25519)$/i.test(
        f.filename,
      ),
    ) ||
    sensitive(
      files
        .flatMap((f) =>
          (f.patch || '')
            .split('\n')
            .filter((l) => l.startsWith('+'))
            .map((l) => l.slice(1)),
        )
        .join('\n'),
    )
  p.diffSize = diff.length
  return diff
}

export async function loop(task, c, api, ask = provide, push = publish) {
  const p = api.read()
  const same = (q) =>
    p.head === q.head &&
    p.base === q.base &&
    p.target === q.target &&
    p.branch === q.branch &&
    p.same === q.same
  if (task === 'audit') {
    if (!c.audit || c.head !== p.head) return 'missing evidence'
    receipt(c.audit, c, p)
    return 'recorded'
  }
  if (!p.open || (c.head && p.head !== c.head)) return 'skip'
  if (task !== 'review' && excluded(p)) return 'excluded'
  const rows = api.comments()
  let note = sticky(rows, 'review')
  const divider = '\n<!-- agent-pr-loop:state -->\n'
  const [summary, history] = note?.body.split(divider) || []
  let review = readReview(summary, p, c)
  const state = history ? JSON.parse(history.split('\n')[0]) : { count: 0, reasons: [], cycles: 0 }
  function save(body) {
    if (note?.body === body) return
    note = api.save(note?.id, body)
    if (note.body !== body) throw Error('comment write failed')
  }
  if (
    !Number.isSafeInteger(state.count) ||
    state.count < 0 ||
    state.reasons.length !== state.count ||
    !Number.isSafeInteger(state.cycles) ||
    state.cycles < 0
  )
    throw Error('invalid state')
  for (const label of p.labels) {
    const n = /^auto-fix-(\d+)$/.exec(label)?.[1]
    if (n && Number(n) > state.count) return 'missing history'
  }
  const current = () => {
    const q = api.read()
    return (
      same(q) &&
      q.open &&
      !excluded(q) &&
      q.labels.slice().sort().join() === p.labels.slice().sort().join()
    )
  }
  if (task === 'review' || task === 'run') {
    if (!review) {
      const diff = inspect(p, api)
      if (p.incomplete || p.leak || !same(api.read())) return 'incomplete or changed'
      const sources = Object.create(null)
      for (const path of p.paths) {
        try {
          sources[path] = api.source(path, p.head)
        } catch {
          sources[path] = null
        }
      }
      review = await reviewDiff(p, diff, sources, c, ask)
      if (!same(api.read())) return 'head-changed'
      save(render(review) + (history ? divider + history : ''))
    }
    if (task === 'review') return 'reviewed'
    if (excluded(p)) return 'excluded'
  }

  function record(reason) {
    if (!current()) return 'head-changed'
    const header = review ? render(review) : summary || '<!-- agent-pr-loop:review -->\nPending review'
    save(header + divider + JSON.stringify(state) + '\nGate ' + p.head + ' · ' + reason)
    if (reason === 'block') api.label('auto-merge-blocked')
    return reason
  }

  if (task === 'recover' || (task === 'run' && (p.mergeable === false || p.status === 'dirty'))) {
    const plan = recover(p, c.head || p.head, state.cycles, c)
    if (plan === 'wait') return plan
    if (plan === 'close') {
      if (current()) api.close()
      else return 'head-changed'
      return plan
    }
    if (plan === 'block') return record(plan)
    if (plan === 'rebase' && (!c.rebase || !p.same)) return record('manual')
    state.cycles++
    if (record(plan) !== plan) return 'head-changed'
    if (plan === 'rebase') {
      inspect(p, api)
      if (p.incomplete || p.leak || !current()) return 'manual'
      try {
        push(p, c, null, null, current)
      } catch {
        if (!current()) return 'head-changed'
        return record(state.cycles >= c.maxCycles ? 'block' : 'manual conflict')
      }
      return 'rebased'
    }
  }

  if (!p.paths) inspect(p, api)
  Object.assign(p, api.ci(p.head))
  const reason = gate(p, review, c)
  if (task === 'verify') return current() ? reason : 'head-changed'
  if (['fix', 'run'].includes(task) && ['p0', 'failed'].includes(reason)) {
    if (!p.same || (!c.fixer && !c.url) || !c.tests) return record(reason)
    const details = reason === 'p0' ? review.findings.filter((f) => !f.level) : p.failed
    const signature = reason === 'p0' ? details.map((f) => f.path + ':' + f.message).sort() : details
    const key =
      reason + '-' + createHash('sha256').update(JSON.stringify(signature)).digest('hex').slice(0, 16)
    const plan = attempt(p, state, key, c.maxFixes)
    if (plan !== 'fix') return record(plan)
    state.count++
    state.reasons.push(key)
    if (record(key) !== key) return 'head-changed'
    api.label('auto-fix-' + state.count)
    p.labels.push('auto-fix-' + state.count)
    try {
      const sources = Object.create(null)
      let left = c.diff
      for (const path of p.paths.filter((path) => !forbidden(path))) {
        const src = api.source(path, p.head)
        if (sensitive(src) || Buffer.byteLength(src) > c.bytes || src.length > left) continue
        sources[path] = src
        left -= src.length
      }
      if (!Object.keys(sources).length || !same(api.read())) throw Error('no targets')
      const answer = await ask(
        'fix',
        { reason, details: reason === 'failed' ? details.map(redact) : details, sources },
        c,
      )
      if (!current()) return 'head-changed'
      const edits = answer?.edits
      if (!Array.isArray(edits) || !edits.length || edits.some(
        (edit) => typeof edit?.path !== 'string' || typeof edit.content !== 'string',
      )) throw invalidProviderResponse()
      push(p, c, edits, sources, current)
      return 'pushed'
    } catch (error) {
      const q = api.read()
      if (same(q) && !excluded(q)) api.label('auto-merge-blocked')
      const code = providerFailureCode(error)
      return code ? 'repair stopped (' + code + ')' : 'repair stopped'
    }
  }
  if (reason !== 'merge' || task === 'fix') return record(reason)
  if (!current()) return 'head-changed'
  const q = api.read()
  Object.assign(q, api.ci(q.head), { paths: p.paths, incomplete: p.incomplete, leak: p.leak, diffSize: p.diffSize })
  const latest = readReview(sticky(api.comments(), 'review')?.body.split(divider)[0], q, c)
  if (!same(q) || gate(q, latest, c) !== 'merge' || !current()) return 'changed'
  try {
    api.merge(p.head)
  } catch {
    const remote = api.read()
    if (!same(remote)) return 'head-changed'
    if (!remote.merged) return record('merge unconfirmed')
  }
  const result = api.read()
  if (!same(result) || !result.merged) return 'unconfirmed'
  if (c.audit) receipt(c.audit, c, result)
  return 'merged'
}
