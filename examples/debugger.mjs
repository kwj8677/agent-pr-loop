// Narrow command example for review-only installations.
import { readFileSync } from 'node:fs'

const { task, data } = JSON.parse(readFileSync(0, 'utf8'))
if (task !== 'review') throw Error('review only')
const findings = []
let path
let line
for (const row of data.diff.split('\n')) {
  if (row.startsWith('diff --git ')) {
    path = row.split(' b/').at(-1)
    line = undefined
    continue
  }
  const hunk = /^@@ -[\d,]+ \+(\d+)/.exec(row)
  if (hunk) line = Number(hunk[1])
  else if (line && /^[+ ]/.test(row)) {
    if (/^\+\s*debugger\s*;?\s*$/.test(row) && /\.[cm]?js$/.test(path)) {
      findings.push({ level: 0, path, line, message: 'Remove the debugger statement.' })
    }
    line++
  }
}
console.log(JSON.stringify({ findings }))
