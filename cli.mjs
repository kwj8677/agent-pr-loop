#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { github } from './lib/github.mjs'
import { defaults, loop, reviewDiff } from './lib/loop.mjs'
import { providerFailureCode } from './lib/provider.mjs'
import { gate, render } from './lib/policy.mjs'
import { redact } from './lib/safety.mjs'

const [task, repo, number, file, head, extra] = process.argv.slice(2)
const read = (path) => readFileSync(path, 'utf8')

async function demo() {
  const fixture = (name) => read(new URL('./fixtures/' + name, import.meta.url))
  const p = {
    head: 'b'.repeat(40),
    base: 'a'.repeat(40),
    paths: ['math.js'],
    open: true,
    labels: [],
    mergeable: true,
    status: 'clean',
    ci: 'green',
  }
  const diff = fixture('change.diff')
  const stub = async (_, data) => ({
    findings: data.diff.includes('+export const double = n => n + 2')
      ? [{ level: 0, path: 'math.js', line: 1, message: 'double(3) returns 5 instead of 6' }]
      : [],
  })
  const review = await reviewDiff(
    p,
    diff,
    { 'math.js': diff.split('\n').at(-2).slice(1) },
    defaults,
    stub,
  )
  const output = `Review · math.js\nSticky preview\n${render(review)}\nGate · HOLD (${gate(p, review, defaults)})\n`
  if (output !== fixture('expected.txt')) throw Error('demo mismatch')
  process.stdout.write(output)
}

function config() {
  const c = { ...defaults, ...JSON.parse(read(file)), repo, pr: Number(number), head }
  if (
    extra !== undefined ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !/^[1-9]\d*$/.test(number) ||
    !/^[\w.-]+(?:\[bot\])?$/.test(c.bot) ||
    typeof c.bot !== 'string' ||
    ['verify', 'rebase'].some((key) => typeof c[key] !== 'boolean') ||
    ['.', '..'].some((seg) => repo.split('/').includes(seg)) ||
    !/^[\w.-]{1,64}$/.test(c.version) ||
    !Array.isArray(c.checks) ||
    !c.checks.length ||
    c.checks.some((s) => typeof s !== 'string' || !s.trim()) ||
    (head && !/^[a-f0-9]{40}$/.test(head))
  )
    throw Error('invalid configuration')
  for (const k of ['files', 'bytes', 'lines', 'diff', 'maxFixes', 'maxCycles', 'staleDays']) {
    if (
      !Number.isSafeInteger(c[k]) ||
      c[k] < 0 ||
      (!c[k] && !['staleDays', 'maxFixes', 'maxCycles'].includes(k))
    )
      throw Error('invalid limit')
  }
  for (const cmd of [c.reviewer, c.fixer, c.tests]) {
    if (cmd && (!Array.isArray(cmd) || !cmd.length || cmd.some((s) => typeof s !== 'string' || !s)))
      throw Error('invalid command')
  }
  return c
}

try {
  if (task === 'demo') await demo()
  else if (task === 'scan') {
    const value = read(repo || 0)
    process.stdout.write(redact(value))
    if (value !== redact(value)) process.exitCode = 1
  } else if (['run', 'review', 'verify', 'merge', 'fix', 'recover', 'audit'].includes(task)) {
    const c = config()
    const result = await loop(task, c, github(c))
    console.log(result)
    if ((task === 'verify' && result !== 'merge') || (task === 'audit' && result !== 'recorded')) {
      process.exitCode = 1
    }
  } else {
    console.log(
      `Usage: agent-pr-loop COMMAND OWNER/REPO PR CONFIG.json [HEAD]
  HEAD     Full event SHA. Required for audit.
  review   Publish or reuse the trusted review
  verify   Read gate eligibility (exit 1 on hold)
  fix      Attempt a bounded repair
  merge    Gate and squash the reviewed head
  recover  Retry the gate or apply recovery policy
  run      Review and advance one step, including eligible merges
  audit    Record a confirmed merge

Offline:
  agent-pr-loop demo
  agent-pr-loop scan [FILE]   Read stdin by default (exit 1 on detection)`,
    )
    if (!['--help', '-h', undefined].includes(task)) process.exitCode = 2
  }
} catch (error) {
  const code = providerFailureCode(error)
  console.error(code ? 'Stopped (' + code + ').' :
    'Stopped. Check arguments, permissions, provider output and remote state before retrying.')
  process.exitCode = 2
}
