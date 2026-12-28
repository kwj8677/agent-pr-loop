import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import childProcess, { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { provide, providerFailureCode } from '../lib/provider.mjs'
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

function hasFailure(code) {
  return (error) => {
    assert.equal(providerFailureCode(error), code)
    assert.equal(error.message, code)
    assert.equal(error.cause, undefined)
    return true
  }
}

test('command timeout wins over auth noise on stderr', async (t) => {
  const exec = childProcess.execFileSync
  let originalError
  const mock = t.mock.method(childProcess, 'execFileSync', (bin, args, options) => {
    assert.equal(options.timeout, 90000)
    try {
      return exec(bin, args, { ...options, timeout: 1500 })
    } catch (error) {
      originalError = error
      throw error
    }
  })
  syncBuiltinESMExports()
  try {
    const reviewer = [process.execPath, '-e',
      'process.stderr.write("auth warning: synthetic marker"); setInterval(() => {}, 1000)']
    await assert.rejects(provide('review', {}, { reviewer }), hasFailure('provider-timeout'))
    assert.equal(originalError.code, 'ETIMEDOUT')
    assert.match(originalError.stderr, /auth warning: synthetic marker/)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('HTTP statuses map from the response and ignore its body', async (t) => {
  const cases = [
    [401, 'provider-http-401'],
    [403, 'provider-http-403'],
    [429, 'provider-http-429'],
    [502, 'provider-http-5xx'],
    [400, 'provider-failed'],
  ]
  let response
  const fetch = t.mock.method(globalThis, 'fetch', async () => response)
  for (const [status, code] of cases) {
    response = Response.json({ error: 'auth warning: synthetic marker' }, { status })
    await assert.rejects(provide('review', {}, { url: 'https://example.com', model: 'test' }),
      hasFailure(code))
    assert.equal(response.bodyUsed, false)
  }
  assert.equal(fetch.mock.callCount(), cases.length)
})

test('HTTP transport errors and invalid success responses report fixed codes', async (t) => {
  const config = { url: 'https://example.com', model: 'test' }
  const cases = [
    [() => { throw new DOMException('auth warning', 'TimeoutError') }, 'provider-timeout'],
    [() => { throw new DOMException('auth warning', 'AbortError') }, 'provider-timeout'],
    [() => { throw new TypeError('401 auth warning') }, 'provider-failed'],
    [() => new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException('auth warning', 'AbortError')) },
    })), 'provider-timeout'],
    [() => new Response('auth warning'), 'provider-invalid-response'],
    [() => Response.json({ choices: [] }), 'provider-invalid-response'],
    [() => Response.json({ choices: [{ message: { content: 'auth warning' } }] }),
      'provider-invalid-response'],
  ]
  let next
  const fetch = t.mock.method(globalThis, 'fetch', async () => next())
  for (const [fixture, code] of cases) {
    next = fixture
    await assert.rejects(provide('review', {}, config), hasFailure(code))
  }
  assert.equal(fetch.mock.callCount(), cases.length)
})

test('CLI review prints one fixed failure message and never writes a review', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'provider-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const marker = join(dir, 'mutation')
  const gh = join(dir, 'gh')
  const config = join(dir, 'config.json')
  writeFileSync(gh, `#!${process.execPath}
const [, , , url, , method] = process.argv
const endpoint = url.split('?')[0].split('/').slice(3).join('/')
if (method !== 'GET') {
  require('node:fs').writeFileSync(${JSON.stringify(marker)}, method)
  process.exit(1)
}
const responses = {
  'pulls/7': {
    state: 'open', changed_files: 1, labels: [],
    head: { sha: 'b'.repeat(40) },
    base: { sha: 'a'.repeat(40) },
  },
  'issues/7/comments': [],
  'pulls/7/files': [{ filename: 'main.js', changes: 1, patch: '@@ -0,0 +1 @@\\n+ok' }],
  'contents/main.js': { type: 'file', encoding: 'base64', content: Buffer.from('ok').toString('base64') },
}
console.log(JSON.stringify(responses[endpoint]))
`, { mode: 0o700 })
  for (const [body, code] of [
    ['console.error("401 auth warning: synthetic marker"); process.exit(1)', 'provider-failed'],
    ['console.log("auth warning: synthetic marker")', 'provider-invalid-response'],
  ]) {
    writeFileSync(config, JSON.stringify({
      bot: 'loop', checks: ['unit'], reviewer: [process.execPath, '-e', body],
    }))
    const result = spawnSync(process.execPath, ['cli.mjs', 'review', 'octo-org/demo', '7', config], {
      encoding: 'utf8',
      env: { PATH: dir },
    })
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, 'Stopped (' + code + ').\n')
    assert.throws(() => readFileSync(marker), { code: 'ENOENT' })
  }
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
