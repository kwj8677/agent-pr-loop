import test from 'node:test'
import assert from 'node:assert/strict'
import { distribute, sensitive, redact, validate, forbidden } from '../lib/safety.mjs'
import { parse, verdict, refuted, gate, recover, attempt } from '../lib/policy.mjs'
import { defaults, reviewDiff } from '../lib/loop.mjs'
import { lineBudget } from '../lib/repair.mjs'
import { provide } from '../lib/provider.mjs'

const p = {
  head: 'h',
  base: 'b',
  open: true,
  mergeable: true,
  status: 'clean',
  labels: [],
  paths: ['main.js'],
  ci: 'green',
}
const review = { ...p, version: defaults.version, findings: [] }
const f = { level: 0, line: 1, path: 'main.js', message: 'failure' }
const repeat = (n) => 'aB3x'.repeat(n)
for (const [name, value] of Object.entries({
  private: ['-'.repeat(5), 'BEGIN RSA PRIVATE KEY', '-'.repeat(5)].join(''),
  github: 'gh' + 'p_' + repeat(9),
  fine: ['github', 'pat', repeat(9)].join('_'),
  ai: 'sk-' + repeat(8),
  slack: 'xox' + 'b-' + repeat(5),
  cloud: 'AK' + 'IA' + 'A'.repeat(16),
  google: 'AI' + 'za' + repeat(9),
  jwt: 'eyJ' + repeat(3) + '.' + repeat(3) + '.' + repeat(4),
  bearer: 'Bearer ' + repeat(3),
  assignment: 'BUILD_TOKEN = "sample"',
  password: 'DB_PASSWORD=value',
  secret: 'MY_SECRET: value',
  key: 'X_API_KEY=value',
  email: ['user', 'example.com'].join('@'),
  phone: '+' + '2'.repeat(11),
  ip: [8, 8, 8, 8].join('.'),
  hex: 'abcdef01'.repeat(8),
  base64: repeat(12) + '==',
})) {
  test('mask ' + name, () => {
    assert.ok(sensitive(value))
    assert.ok(!redact(value).includes(value))
  })
}

test('references and identifiers survive', () => {
  for (const value of [
    'X_TOKEN = process.env.X_TOKEN',
    'process.env.SECRET',
    'src/one/two/three/long/application.js',
    'ab12'.repeat(10),
    'sha256:' + 'ac12'.repeat(16),
    [8, 4, 4, 4, 12].map((n) => 'a'.repeat(n)).join('-'),
    '127.0.0.1',
  ]) {
    assert.equal(redact(value), value)
  }
})

test('file allocation redistributes spare capacity', () => {
  const files = ['x', 'y', 'z'].map(
    (name) => 'diff --git ' + name + '\n' + (name + ' ').repeat(name === 'y' ? 1 : 900) + '\n',
  )
  const result = distribute(files.join(''), 100)
  assert.equal(result.length, 100)
  assert.ok(files.every((file) => result.includes(file.slice(0, 13))))
})

test('verdict round trip rejects ambiguous input', () => {
  const marker = verdict([f, f, { ...f, level: 2 }])
  assert.equal(marker, '<!-- verdict:p0=2 p1=0 p2=1 -->')
  assert.deepEqual(parse(marker), [2, 0, 1])
  for (const bad of ['', 'p0=0', marker + '\n' + marker]) assert.throws(() => parse(bad))
})

test('override only unlocks risk', () => {
  const risky = { ...p, paths: ['.github/workflows/main.yml'] }
  assert.equal(gate(risky, review, defaults), 'risk')
  risky.labels = ['auto-merge-override']
  assert.equal(gate(risky, review, defaults), 'merge')
  assert.equal(gate({ ...risky, ci: 'failed' }, review, defaults), 'failed')
  assert.equal(gate(risky, { ...review, findings: [f] }, defaults), 'p0')
  for (const label of ['hold', 'wip', 'do-not-merge', 'no-auto-merge', 'auto-merge-blocked']) {
    const held = { ...risky, labels: [label, ...risky.labels] }
    assert.equal(gate(held, review, defaults), 'excluded')
    assert.equal(attempt(held, {}, 'x', 2), 'excluded')
    assert.equal(recover(held, 'h', 0, defaults), 'excluded')
  }
})

test('recovery waits on unknown, detects drift, caps cycles and opts into closure', () => {
  assert.equal(recover(p, 'old', 0, defaults), 'head-changed')
  assert.equal(
    recover({ ...p, mergeable: null, age: 99 }, 'h', 0, { ...defaults, staleDays: 7 }),
    'wait',
  )
  assert.equal(recover({ ...p, mergeable: false }, 'h', 0, defaults), 'rebase')
  assert.equal(recover(p, 'h', 3, defaults), 'block')
  assert.equal(recover({ ...p, age: 99 }, 'h', 0, { ...defaults, staleDays: 7 }), 'close')
  assert.equal(recover(p, 'h', 1, defaults), 'retry')
})

test('head evidence refutes only supported claims', () => {
  const files = { 'main.js': 'const value = 2\nprint(value)\n' }
  for (const change of [
    { path: 'absent' },
    { line: 3 },
    { message: 'undefined: value' },
    { message: 'unsupported: fetch' },
  ]) {
    assert.ok(refuted({ ...f, ...change }, files))
  }
  assert.ok(!refuted({ ...f, message: 'undefined: other' }, files))
  assert.ok(!refuted(f, { 'main.js': null }))
})

test('second pass sees remaining critical findings only', async () => {
  const calls = []
  const result = await reviewDiff(
    p,
    'text',
    { 'main.js': 'ok' },
    { ...defaults, verify: true },
    async (task) => {
      calls.push(task)
      return { findings: [f, { ...f, line: 9 }, { ...f, level: 2 }], confirmed: false }
    },
  )
  assert.deepEqual(calls, ['review', 'verify'])
  assert.deepEqual(
    result.findings.map((f) => f.level),
    [2],
  )
})

test('repair boundaries', () => {
  const edit = { path: 'main.js', content: 'a' }
  const files = { 'main.js': 'b' }
  validate([edit], files, defaults)
  for (const path of [
    '../a',
    '/a',
    '.github/actions/a',
    'pkg/yarn.lock',
    'pnpm-lock.yaml',
    'package-lock.json',
    'Cargo.lock',
    'deploy/prod.json',
    '.env.local',
    'private.pem',
    'k8s/service.yml',
    'secret.json',
    'work/key.key',
    'new.js',
  ]) {
    assert.throws(() =>
      validate(
        [{ ...edit, path }],
        { 'main.js': 'b', ...(path === 'new.js' ? {} : { [path]: 'b' }) },
        defaults,
      ),
    )
  }
  assert.ok(!forbidden('src/render.mjs'))
  for (const content of ['', 'b', 'a'.repeat(64001), 'APP_PASSWORD=value'])
    assert.throws(() => validate([{ ...edit, content }], files, defaults))
  assert.throws(() => validate([edit, edit], files, { ...defaults, files: 1 }))
  assert.throws(() => validate([edit, edit], files, defaults))
  lineBudget('1\t1\tmain.js', ['main.js'], 2)
  assert.throws(() => lineBudget('2\t1\tmain.js', ['main.js'], 2))
  assert.throws(() => lineBudget('-\t-\tmain.js', ['main.js'], 2))
})

test('command provider reads one JSON request', async () => {
  const reviewer = [
    process.execPath,
    '-e',
    "process.stdin.on('data', b => console.log(JSON.stringify({task:JSON.parse(b).task})))",
  ]
  assert.deepEqual(await provide('review', {}, { reviewer }), { task: 'review' })
})
