import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaults, loop, sticky } from '../lib/loop.mjs'
import { provide, providerFailureCode } from '../lib/provider.mjs'
import { github, receipt } from '../lib/github.mjs'

function setup() {
  const c = {
    ...defaults,
    rebase: true,
    repo: 'octo-org/demo',
    pr: 7,
    bot: 'loop',
    checks: ['unit'],
    tests: ['test'],
    fixer: ['repair'],
  }
  const p = {
    head: 'b'.repeat(40),
    base: 'a'.repeat(40),
    branch: 'topic',
    target: 'main',
    open: true,
    same: true,
    mergeable: true,
    status: 'clean',
    labels: [],
    total: 1,
  }
  const rows = []
  const events = []
  const api = {
    read: () => structuredClone(p),
    files: () => [{ filename: 'main.js', changes: 1, patch: '@@ -0,0 +1 @@\n+ok' }],
    ci: () => ({ ci: 'green' }),
    source: () => 'ok',
    comments: () => structuredClone(rows),
    save(id, body) {
      const row = { id: id || rows.length + 1, body }
      rows[row.id - 1] = row
      return row
    },
    label: (name) => p.labels.push(name),
    merge: (head) => {
      events.push(head)
      p.merged = true
      p.open = false
    },
    close: () => {
      p.open = false
    },
  }
  const ask = (task) => task === 'fix'
    ? { edits: [{ path: 'main.js', content: 'fixed' }] }
    : { findings: [] }
  const run = (task, provider = ask, push = () => events.push('push')) =>
    loop(task, c, api, provider, push)
  return { p, c, rows, events, api, run }
}

test('trusted author only, POST then PATCH, SHA guard on squash', () => {
  const { c, p } = setup()
  const commands = []
  const api = github(c, (args) => {
    commands.push(args)
    return args.at(-1) === 'GET'
      ? JSON.stringify(['other', c.bot].map((login) => ({ user: { login } })))
      : ''
  })
  assert.equal(api.comments().length, 1)
  api.save(undefined, 'new')
  api.save(9, 'edit')
  assert.ok(commands[1].includes('POST'))
  assert.ok(commands[2].includes('PATCH'))
  assert.ok(commands[2].includes('repos/octo-org/demo/issues/comments/9'))
  api.merge(p.head)
  assert.ok(!commands.at(-1).includes('--delete-branch'))
  assert.deepEqual(commands.at(-1), [
    'pr',
    'merge',
    '7',
    '-R',
    c.repo,
    '--squash',
    '--match-head-commit',
    p.head,
  ])
})

test('sticky reuse and version invalidation', async () => {
  const { run, rows, c, p } = setup()
  let calls = 0
  const ask = () => {
    calls++
    return { findings: [] }
  }
  await run('review', ask)
  await run('review', ask)
  assert.equal(calls, 1)
  c.version = 'next'
  assert.equal(await run('verify'), 'stale-review')
  await run('review', ask)
  assert.equal(calls, 2)
  assert.equal(rows.length, 1)
  assert.ok(sticky(rows, 'review').body.includes('version=next'))
  p.base = 'c'.repeat(40)
  assert.equal(await run('verify'), 'stale-review')
  assert.throws(() => sticky([...rows, ...rows], 'review'))
})

test('stale head and missing review cannot merge', async () => {
  const { run, p, events } = setup()
  assert.equal(await run('merge'), 'stale-review')
  await run('review')
  p.head = 'd'.repeat(40)
  assert.equal(await run('merge'), 'stale-review')
  assert.deepEqual(events, [])
})

test('change during provider or final CI prevents publication', async () => {
  const { run, p, api, rows, events } = setup()
  assert.equal(
    await run('review', () => {
      p.head = 'c'.repeat(40)
      return { findings: [] }
    }),
    'head-changed',
  )
  assert.equal(rows.length, 0)
  await run('review')
  let n = 0
  api.ci = () => {
    if (++n === 2) p.head = 'e'.repeat(40)
    return { ci: 'green' }
  }
  assert.equal(await run('merge'), 'changed')
  assert.deepEqual(events, [])
})

test('current clean head reaches merge, delayed confirmation stays pending', async () => {
  const { run, p, events, api } = setup()
  api.merge = () => {}
  assert.equal(await run('run'), 'unconfirmed')
  api.merge = (sha) => {
    events.push(sha)
    p.merged = true
  }
  assert.equal(await run('merge'), 'merged')
  assert.deepEqual(events, [p.head])
})

test('fix attempts persist across heads and failures deduplicate', async () => {
  const { run, api, p, events, rows } = setup()
  let job = 'unit'
  api.ci = () => ({ ci: 'failed', failed: [job] })
  assert.equal(await run('run'), 'pushed')
  assert.ok(p.labels.includes('auto-fix-1'))
  p.head = 'c'.repeat(40)
  assert.equal(await run('run'), 'repeat')
  job = 'integration'
  assert.equal(await run('run'), 'pushed')
  job = 'build'
  assert.equal(await run('run'), 'block')
  assert.ok(p.labels.includes('auto-merge-blocked'))
  assert.equal(await run('run'), 'excluded')
  assert.equal(await run('recover'), 'excluded')
  assert.deepEqual(events, ['push', 'push'])
  assert.equal(rows.length, 1)
})

test('failed repair consumes reservation and stops retries', async () => {
  const { run, api, p } = setup()
  await run('review')
  api.ci = () => ({ ci: 'failed', failed: ['unit'] })
  assert.equal(
    await run('fix', () => {
      throw Error('bad output')
    }),
    'repair stopped',
  )
  assert.ok(p.labels.includes('auto-merge-blocked'))
  assert.equal(await run('fix'), 'excluded')
})

test('invalid review or verification does not publish a verdict or merge', async () => {
  const { run, c, rows, events } = setup()
  c.verify = true
  const calls = []
  const ask = async (task) => {
    calls.push(task)
    return task === 'review'
      ? { findings: [{ level: 0, path: 'main.js', line: 1, message: 'Incorrect output' }] }
      : { confirmed: 'false' }
  }
  for (const provider of [() => null, () => ({ findings: [null] }), ask]) {
    await assert.rejects(run('run', provider), (error) =>
      providerFailureCode(error) === 'provider-invalid-response',
    )
  }
  assert.deepEqual(calls, ['review', 'verify'])
  assert.deepEqual(rows, [])
  assert.deepEqual(events, [])
})

test('provider repair failures keep the reservation and never publish', async () => {
  const cases = [
    [() => ({ edits: null }), 'provider-invalid-response'],
    [() => ({ edits: [null] }), 'provider-invalid-response'],
    [(task, data, config) => provide(task, data, {
      ...config,
      fixer: [process.execPath, '-e', 'console.error("auth warning"); process.exit(1)'],
    }), 'provider-failed'],
  ]
  for (const [ask, code] of cases) {
    const { run, api, p, rows, events } = setup()
    await run('review')
    api.ci = () => ({ ci: 'failed', failed: ['unit'] })
    assert.equal(await run('fix', ask), 'repair stopped (' + code + ')')
    assert.deepEqual(p.labels, ['auto-fix-1', 'auto-merge-blocked'])
    assert.match(rows[0].body, /"count":1/)
    assert.deepEqual(events, [])
    assert.equal(await run('fix', assert.fail), 'excluded')
  }
})

test('unknown mergeability consumes no cycles and conflicting head uses recovery', async () => {
  const { run, p, rows, events } = setup()
  p.mergeable = null
  assert.equal(await run('recover'), 'wait')
  assert.equal(rows.length, 0)
  p.mergeable = false
  assert.equal(await run('recover'), 'rebased')
  assert.deepEqual(events, ['push'])
})

test('partial or sensitive patches prevent provider calls', async () => {
  const { run, api } = setup()
  for (const patch of [undefined, '+KEY_SECRET=value', '+x\n+y']) {
    api.files = () => [{ filename: 'main.js', patch, changes: 1 }]
    assert.equal(await run('run', assert.fail), 'incomplete or changed')
  }
})

test('required checks include statuses and missing checks hold', () => {
  const { c, p } = setup()
  const api = github(c, (args) =>
    JSON.stringify(
      args[1].includes('check-runs')
        ? { check_runs: [{ name: 'unit', conclusion: 'success' }] }
        : [{ context: 'other', state: 'success' }],
    ),
  )
  assert.equal(api.ci(p.head).ci, 'green')
  c.checks.push('missing')
  assert.equal(api.ci(p.head).ci, 'pending')
})

test('audit create-only, merged evidence required', () => {
  const { c, p } = setup()
  const dir = mkdtempSync(join(tmpdir(), 'audit-'))
  try {
    assert.throws(() => receipt(dir, c, p))
    receipt(dir, c, { ...p, merged: true, mergeSha: p.base })
    receipt(dir, c, { ...p, merged: true, mergeSha: p.head })
    assert.equal(readdirSync(dir).length, 1)
    assert.equal(JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]))).merge, p.base)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('recovery reuses the same note, caps retries and skips moved refs', async () => {
  const { p, c, run, events, rows } = setup()
  c.maxCycles = 2
  c.head = 'f'.repeat(40)
  assert.equal(await run('recover'), 'skip')
  c.head = p.head
  p.mergeable = false
  const conflict = () => {
    throw Error('manual resolution')
  }
  assert.equal(await run('recover', undefined, conflict), 'manual conflict')
  assert.equal(await run('recover', undefined, conflict), 'block')
  assert.equal(await run('recover'), 'excluded')
  assert.equal(rows.length, 1)
  assert.deepEqual(events, [])
})

test('a new hold during repair cancels publication', async () => {
  const { p, api, run, events } = setup()
  api.ci = () => ({ ci: 'failed', failed: ['test'] })
  await run('review')
  assert.equal(
    await run('fix', () => {
      p.labels.push('hold')
      return { edits: [{ path: 'main.js', content: 'ok!' }] }
    }),
    'head-changed',
  )
  assert.equal(events.length, 0)
})

test('inconsistent counts invalidate the verdict', async () => {
  const { rows, run } = setup()
  await run('review')
  rows[0].body = rows[0].body.replace('p0=0', 'p0=1')
  assert.equal(await run('verify'), 'stale-review')
})

test('large patches receive a bounded review and cannot auto-merge', async () => {
  const { c, run, events } = setup()
  c.diff = 12
  const ask = (task, data) => {
    assert.equal(data.diff.length, c.diff)
    return { findings: [] }
  }
  assert.equal(await run('run', ask), 'partial-review')
  assert.deepEqual(events, [])
})

for (const label of ['hold','wip','do-not-merge','no-auto-merge','auto-merge-blocked']) {
  test(label + ' allows review only and prevents all mutation stages', async () => {
    const { p, run, events, rows } = setup()
    p.labels.push(label)
    assert.equal(await run('review'), 'reviewed')
    assert.equal(rows.length, 1)
    for (const task of ['fix','merge','run','recover']) {
      assert.equal(await run(task, assert.fail, assert.fail), 'excluded')
    }
    assert.deepEqual(events, [])
  })
}

test('unblocking preserves spent reservations across new heads', async () => {
  const { p, c, run, api, events } = setup()
  c.maxFixes = 1
  api.ci = () => ({ ci: 'failed', failed: [p.head] })
  assert.equal(await run('run'), 'pushed')
  p.head = 'e'.repeat(40)
  assert.equal(await run('run'), 'block')
  for (const task of ['fix','merge','run']) assert.equal(await run(task), 'excluded')
  p.labels = p.labels.filter(name => name !== 'auto-merge-blocked')
  assert.equal(await run('fix'), 'block')
  assert.deepEqual(events, ['push'])
})

test('default recovery never rewrites or closes an old conflicting branch', async () => {
  const { c, p, run, events } = setup()
  Object.assign(c, defaults)
  p.age = 365
  p.mergeable = false
  assert.equal(await run('recover'), 'manual')
  assert.ok(p.open)
  assert.deepEqual(events, [])
})

test('merge adapter refuses empty or abbreviated SHA before calling gh', () => {
  const { c } = setup()
  const api = github(c, () => { throw Error('unexpected invocation') })
  for (const value of [undefined, '', 'abc']) assert.throws(() => api.merge(value), /missing reviewed head/)
})
