import { run } from './provider.mjs'
import { linkSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export function github(c, gh = (args, data) => run('gh', args, { input: JSON.stringify(data) })) {
  const root = 'repos/' + c.repo
  const pr = 'pulls/' + c.pr
  const issue = 'issues/' + c.pr
  function api(path, method = 'GET', data) {
    const args = ['api', root + '/' + path, '-X', method]
    if (data) args.push('--input', '-')
    const output = gh(args, data)
    return output.trim() ? JSON.parse(output) : null
  }
  function pages(path, key) {
    const rows = []
    for (let page = 1; page <= 31; page++) {
      const result = api(path + '?per_page=100&page=' + page)
      const batch = key ? result[key] : result
      rows.push(...batch)
      if (batch.length < 100) return rows
    }
    throw Error('pagination limit')
  }
  return {
    read() {
      const item = api(pr)
      return {
        head: item.head.sha,
        base: item.base.sha,
        branch: item.head.ref,
        target: item.base.ref,
        same: item.head.repo?.full_name === c.repo,
        open: item.state === 'open',
        draft: item.draft,
        labels: item.labels.map((l) => l.name.toLowerCase()),
        mergeable: item.mergeable,
        status: item.mergeable_state,
        merged: item.merged,
        mergeSha: item.merge_commit_sha,
        age: (Date.now() - Date.parse(item.updated_at)) / 86400000,
        total: item.changed_files,
      }
    },
    files: () => pages(pr + '/files'),
    source(path, sha) {
      const file = api('contents/' + path + '?ref=' + sha)
      if (file.type !== 'file' || file.encoding !== 'base64') throw Error('missing source')
      return new TextDecoder('utf8', { fatal: true }).decode(Buffer.from(file.content, 'base64'))
    },
    ci(sha) {
      const checks = pages('commits/' + sha + '/check-runs', 'check_runs').map((r) => [
        r.name,
        r.conclusion,
      ])
      const statuses = pages('commits/' + sha + '/statuses')
      const latest = new Map()
      for (const s of statuses) if (!latest.has(s.context)) latest.set(s.context, s.state)
      const rows = [...checks, ...latest]
      const failed = rows.filter(([, v]) =>
        ['failure', 'error', 'timed_out', 'startup_failure'].includes(v),
      )
      if (failed.length) return { ci: 'failed', failed: failed.map(([name]) => name).sort() }
      const complete = c.checks.every((name) => rows.some(([n]) => name === n))
      return { ci: complete && rows.every(([, v]) => v === 'success') ? 'green' : 'pending' }
    },
    comments: () => pages(issue + '/comments').filter((row) => row.user.login === c.bot),
    save(id, body) {
      return id
        ? api('issues/comments/' + id, 'PATCH', { body })
        : api(issue + '/comments', 'POST', { body })
    },
    label: (name) => api(issue + '/labels', 'POST', { labels: [name] }),
    merge: (head) => {
      if (!/^[a-f0-9]{40}$/.test(head)) throw Error('missing reviewed head')
      return gh(['pr', 'merge', String(c.pr), '-R', c.repo, '--squash', '--match-head-commit', head])
    },
    close: () => api(pr, 'PATCH', { state: 'closed' }),
  }
}

export function receipt(dir, c, p) {
  if (!p.merged || !/^[a-f0-9]{40}$/.test(p.mergeSha)) throw Error('unverified merge')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, [c.repo.replace('/', '_'), c.pr, p.head].join('-') + '.json')
  const temp = join(dir, randomUUID())
  writeFileSync(
    temp,
    JSON.stringify({ repo: c.repo, pr: c.pr, head: p.head, merge: p.mergeSha }) + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  try {
    linkSync(temp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  } finally {
    unlinkSync(temp)
  }
}
