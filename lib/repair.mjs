import { mkdtempSync, rmSync, writeFileSync, readFileSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from './provider.mjs'
import { validate, sensitive, forbidden } from './safety.mjs'

export function lineBudget(stats, paths, limit) {
  const rows = stats.trimEnd().split('\n')
  let count = 0
  for (const row of rows) {
    const [added, removed, path] = row.split('\t')
    if (!paths.includes(path) || !/^\d+$/.test(added) || !/^\d+$/.test(removed))
      throw Error('unexpected change')
    count += Number(added) + Number(removed)
  }
  if (!count || count > limit || rows.length !== paths.length) throw Error('line budget')
}

export function syntax(cwd, path) {
  if (/\.[cm]?js$/.test(path)) run(process.execPath, ['--check', path], { cwd })
  if (path.endsWith('.json')) JSON.parse(readFileSync(join(cwd, path), 'utf8'))
}

export function publish(p, c, edits, sources, current) {
  const cwd = mkdtempSync(join(tmpdir(), 'loop-'))
  const git = (...args) => run('git', args, { cwd }).trimEnd()
  try {
    if (!p.same || p.branch === p.target || !/^[\w./-]+$/.test(p.branch)) throw Error('branch')
    git('init', '-q')
    git('remote', 'add', 'origin', 'https://github.com/' + c.repo + '.git')
    const ref = 'refs/heads/' + p.branch
    git('fetch', '--no-tags', 'origin', ref, 'refs/heads/' + p.target)
    if (git('rev-parse', 'FETCH_HEAD') !== p.head) throw Error('head changed')
    git('checkout', '--detach', p.head)
    if (edits) {
      validate(edits, sources, c)
      const paths = edits.map((e) => e.path)
      for (const { path, content } of edits) {
        const file = join(cwd, path)
        if (
          !/^100(?:644|755) /.test(git('ls-files', '-s', '--', path)) ||
          !lstatSync(file).isFile() ||
          readFileSync(file, 'utf8') !== sources[path]
        )
          throw Error('file mismatch')
        writeFileSync(file, content)
        syntax(cwd, path)
      }
      git('add', '--', ...paths)
      lineBudget(git('diff', '--cached', '--numstat'), paths, c.lines)
      if (sensitive(git('diff', '--cached', '-U0'))) throw Error('scan failed')
      const tree = git('write-tree')
      // The trusted wrapper must isolate untrusted code, including its filesystem.
      run(c.tests[0], c.tests.slice(1), { cwd, env: { PATH: process.env.PATH } })
      if (
        git('write-tree') !== tree ||
        git('status', '--porcelain', '--untracked-files=no')
          .split('\n')
          .some((row) => row[1] !== ' ')
      )
        throw Error('test mutation')
      git('commit', '-m', 'Repair review or check failure')
    } else {
      if (p.paths.some(forbidden) || !git('merge-base', p.head, p.base)) throw Error('manual conflict')
      git('rebase', p.base)
      if (git('rev-parse', 'HEAD') === p.base) throw Error('empty rebase')
    }
    if (!current()) throw Error('snapshot changed')
    git('push', '--force-with-lease=' + ref + ':' + p.head, 'origin', 'HEAD:' + ref)
    return git('rev-parse', 'HEAD')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
