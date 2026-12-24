import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { provide } from '../lib/provider.mjs'
import { github } from '../lib/github.mjs'
import { defaults, loop } from '../lib/loop.mjs'

test('CLI demo matches bytes and scan returns a redacted failure', () => {
  const demo = spawnSync(process.execPath, ['cli.mjs', 'demo'], { encoding: 'utf8' })
  assert.equal(demo.status, 0)
  assert.equal(demo.stdout, readFileSync('fixtures/expected.txt', 'utf8'))
  const scan = spawnSync(process.execPath, ['cli.mjs', 'scan'], {
    encoding: 'utf8',
    input: 'X_SECRET=value',
  })
  assert.equal(scan.status, 1)
  assert.equal(scan.stdout, '[masked]')
})

test('HTTP adapter constructs a chat request without network', async (t) => {
  const config = { url: 'https://example.com', model: 'demo' }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, config.url)
    const payload = JSON.parse(options.body)
    assert.equal(payload.model, config.model)
    assert.equal(JSON.parse(payload.messages[1].content).diff, '')
    return Response.json({ choices: [{ message: { content: '{"findings":[]}' } }] })
  })
  assert.deepEqual(await provide('review', { diff: '' }, config), { findings: [] })
})

test('REST fixtures through the bundled command and sticky gate', async () => {
  const c = {
    ...defaults,
    ...JSON.parse(readFileSync('examples/review.json')),
    repo: 'octo-org/demo',
    pr: 1,
  }
  const rows = []
  const head = 'b'.repeat(40)
  const api = github(c, ([, url, , method], data) => {
    const endpoint = url.split('?')[0].split('/').slice(3).join('/')
    if (method === 'POST') {
      assert.equal(endpoint, 'issues/1/comments')
      rows.push({ id: 1, user: { login: c.bot }, body: data.body })
      return JSON.stringify(rows[0])
    }
    const results = {
      'pulls/1': {
        head: { sha: head, repo: { full_name: c.repo }, ref: 'topic' },
        base: { sha: 'a'.repeat(40), ref: 'main' },
        labels: [],
        state: 'open',
        mergeable: true,
        mergeable_state: 'clean',
        changed_files: 1,
      },
      'issues/1/comments': rows,
      'pulls/1/files': [{ filename: 'main.js', patch: '@@ -0,0 +1 @@\n+debugger;', changes: 1 }],
      'contents/main.js': {
        type: 'file',
        encoding: 'base64',
        content: Buffer.from('debugger;').toString('base64'),
      },
      ['commits/' + head + '/check-runs']: { check_runs: [{ name: 'unit', conclusion: 'success' }] },
      ['commits/' + head + '/statuses']: [],
    }
    assert.ok(Object.hasOwn(results, endpoint))
    return JSON.stringify(results[endpoint])
  })
  assert.equal(await loop('review', c, api), 'reviewed')
  assert.match(rows[0].body, /P0 main.js:1/)
  assert.equal(await loop('verify', c, api), 'p0')
  assert.equal(rows.length, 1)
})

test('pre-commit syntax gate accepts code and rejects invalid input', async () => {
  const { syntax } = await import('../lib/repair.mjs')
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'syntax-'))
  try {
    const path = join(dir, 'sample.mjs')
    writeFileSync(path, 'export const value = 1')
    syntax(dir, 'sample.mjs')
    writeFileSync(path, 'export const =')
    assert.throws(() => syntax(dir, 'sample.mjs'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI verify holds with exit 1 and invalid PR arguments return 2', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'verify-'))
  try {
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho \'{"state":"open","head":{},"base":{},"labels":[{"name":"hold"}]}\'\n', {mode:0o700})
    const invoke = pr => spawnSync(process.execPath,
      ['cli.mjs','verify','octo-org/demo',pr,'examples/review.json'],
      {encoding:'utf8',env:{PATH:dir}})
    assert.equal(invoke('bad').status, 2)
    const held = invoke('7')
    assert.equal(held.status, 1)
    assert.equal(held.stdout.trim(), 'excluded')
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})
