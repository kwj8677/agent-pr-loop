# agent-pr-loop

![version](https://img.shields.io/badge/version-v1.0.1-126555) ![runtime](https://img.shields.io/badge/Node.js-22%2B-354858) ![dependencies](https://img.shields.io/badge/runtime_dependencies-0-126555) ![license](https://img.shields.io/badge/license-MIT-354858)

**Review the diff, bound every repair, and squash only the commit that earned the verdict.** [한국어](README.ko.md)

Unofficial community tool; not affiliated with GitHub or Linear.

A passing review goes stale as soon as another commit lands. This CLI stamps the exact head, base and review version in one bot comment. It checks that evidence again at the gate and sends the expected head to GitHub. Even without paid branch protection, a late push invalidates the merge request. The repair budget survives that push.

```mermaid
flowchart TD
    A[Review head + base] --> B{P0 or failed CI?}
    B -->|Yes| C[Fix within budget]
    C -->|New head| A
    C -->|Repeat or cap| H[Human review]
    B -->|No| D[Gate merge]
    D -->|Clean + matching SHA| E[Squash and verify]
    D -->|Conflict or failed merge| F[Recover]
    F -->|Rebased| A
    F -->|Retry| D
    F -->|Unknown| G[Wait for event]
    F -->|Exhausted| H
```

## Why this exists

A reviewer clears commit A. A contributor pushes B after the final read. Passing A to `--match-head-commit` lets GitHub reject that merge when the head has moved to B. This works on a free repository without branch protection. The condition applies only to this request. Enforce direct push restrictions, approvals and required checks with repository rules. The base, labels and checks can still change during the final interval.

## Repository map

| File | Role |
| --- | --- |
| [cli.mjs](cli.mjs) | Arguments and exit codes |
| [loop.mjs](lib/loop.mjs) | Sticky state and reservations |
| [policy.mjs](lib/policy.mjs) | Verdicts and recovery decisions |
| [github.mjs](lib/github.mjs) | Remote reads, conditional merge and receipts |
| [provider.mjs](lib/provider.mjs) | Command and HTTP adapters |
| [safety.mjs](lib/safety.mjs) · [repair.mjs](lib/repair.mjs) | Scanning, change budgets and publication |

## Invariants

- Trust one marked note by the configured bot. Stop on duplicates.
- Bind the verdict to head, base and version. Refresh PR, checks and comment before merge.
- Repair only eligible files changed by the PR. Spend the attempt before publishing.
- Request a blocking label on repair failure or exhausted budget. Wait on pending checks and skip repeated causes.

## Try it offline

From the project root with Node.js 22 or later, run the following. No install, credentials or network required.

```sh
npm run demo
npm test
node cli.mjs scan fixtures/change.diff
```

The [fixture](fixtures/change.diff) changes multiplication to addition. An offline reviewer catches it. The demo compares the entire preview with [expected output](fixtures/expected.txt) and fails on drift. A hold is the correct result.

### Local verification evidence

```text
$ npm run demo

> agent-pr-loop@1.0.1 demo
> node cli.mjs demo

Review · math.js
Sticky preview
<!-- agent-pr-loop:review -->
<!-- head=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb base=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa version=v1.0.0 -->
<!-- verdict:p0=1 p1=0 p2=0 -->
- P0 math.js:1 double(3) returns 5 instead of 6
Gate · HOLD (p0)
```

```text
$ npm test | tail -9 | sed '/duration_ms/d'
1..61
# tests 61
# suites 0
# pass 61
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

```sh
$ find . -name '*.mjs' -print0 | xargs -0 -n1 node --check
$ echo $?
0
```

## Connect one PR

Use a trusted checkout and an authenticated `gh`. The included command catches a standalone debugger statement. Use it to exercise the comment integration only. Replace it before enabling writes to branches or merge requests.

```sh
node cli.mjs review octo-org/demo 7 examples/review.json
node cli.mjs verify octo-org/demo 7 examples/review.json
```

Replace the repository and PR, set the exact bot login and required job names in [review.json](examples/review.json), and grant the bot comment access. The first command posts a public PR comment. The second reads the gate and exits 1 on hold. For event-driven reviews, copy the [workflow](examples/workflows/review.yml) using the [installation steps](docs/configuration.md).

For a full loop, invoke `node cli.mjs run OWNER/REPO PR CONFIG HEAD` once per trusted event under a per-PR lock. This authorizes the configured mutations including squash merge. Pass a full event SHA. A pushed repair ends the invocation. Let the next CI event supply new evidence. Use `fix`, `merge`, `recover` or `audit` for individual stages. Recovery can retry a merge. The [CLI reference](docs/configuration.md) lists exact effects and exit codes.

## What stops the loop?

| Situation | Detection | Action | Exit condition |
| --- | --- | --- | --- |
| Old verdict | Head, base or version mismatch | Hold and refresh the same note | Current stamped review |
| Late push | Refetch and `--match-head-commit` | Reject the old merge | Review the new SHA |
| Critical finding or failed job | P0 count or failed check names | Persist reason and attempt before repair | New head or manual intervention |
| Repeated failure | Same reason fingerprint across heads | Skip that repair | Different cause within budget |
| Budget exhausted or unsafe repair | Count, attempt labels or validation failure | Apply `auto-merge-blocked` | Maintainer intervention |
| Missing CI or unknown mergeability | Required name absent, pending result or null state | Wait | Fresh successful checks and clean state |
| Sensitive or incomplete diff | Added-line scan, patch counts or review limit | Hold | Safe complete input or manual review |
| Risky file | Protected path | Require `auto-merge-override` for merge only | Human label and all other checks |
| Conflict or stale PR | Merge state, recovery count and optional idle threshold | Manual handling, opt-in rebase or opt-in close | Fresh head, cycle cap or closure |

Drafts and `hold`, `wip`, `do-not-merge`, `no-auto-merge` or `auto-merge-blocked` stop every active stage except explicit review. P1 and P2 are advisory. One bot-authored note carries the verdict, findings, counters and gate decision. An override cannot clear a P0 or waive CI.

## Case studies

- [Provider timeout with an auth warning](docs/providers.md#example-command-timeout-with-an-auth-warning) shows how a fixed failure code makes the next check clear without exposing provider output.

## Configuration and providers

| Input | Use |
| --- | --- |
| `bot`, `checks`, `version` | Trusted login, required job names, policy stamp. Bump the stamp whenever review settings change. |
| `reviewer`, `fixer`, `tests` | Command arrays. Repairs require a test wrapper and same-repository branch. |
| `url`, `model`, `verify` | Your HTTPS chat-completions endpoint, model and optional second pass. |
| `GH_TOKEN`, `LOOP_KEY` | GitHub authentication and optional provider secret, supplied by the operator. |
| `maxFixes`, `maxCycles`, `staleDays`, `rebase`, `audit` | Two repair attempts, three recovery cycles, closure and rebase disabled, optional create-only receipts. |

A command reads JSON from stdin and returns JSON on stdout. A review returns `{"findings":[]}` or findings with level, path, line and message. A fixer returns full replacements in `edits`. The HTTP adapter sends a system instruction and JSON user payload. Both use the [provider contract](docs/providers.md). See [all limits and permissions](docs/configuration.md).

## Security boundaries

- Only tracked regular files already changed by the PR qualify for repair. Workflows, lockfiles, deployment manifests and sensitive paths are excluded. Defaults allow three files, 64,000 bytes each and 80 added plus removed lines total.
- Additions and staged edits pass a heuristic scanner. The diff budget is shared across files. Location, declaration and runtime checks can dismiss unfounded P0/P1 claims. Treat model verdicts and redaction as fallible.
- Before commit, the worker checks JavaScript syntax, parses JSON and runs the configured test wrapper. Isolate untrusted tests outside the privileged worker. Never load a PR's configuration or commands into a privileged job.
- Serialize writers, restrict label access and trust the bot identity and CI producers. Head matching protects the head. A last-moment change to the base or labels still needs server policy. [Gate and receipt details](docs/architecture.md)

## Limitations

Local tests and the demo ran on Node 22. The suite uses REST fixtures, simulated publication and a mocked HTTP adapter. GitHub-hosted Actions CI passed on both Node 22 and 24 at the v1.0.0 commit. Live GitHub API operations, real branch pushes, rebases, merges, branch deletion, paid providers and Mermaid rendering were not exercised. The project does not request branch deletion. Private hosted instances, merge queues, multi-process locking and sandbox provisioning are outside this release. Missing patches, renames and nonstandard paths need human review.

[MIT](LICENSE) · [Changelog](CHANGELOG.md)
