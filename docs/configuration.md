# Operator reference

Run from a trusted checkout. Keep configuration, executable paths, reviewer login, version and labels under maintainer control. Allow a single writer per repository and PR across **all** tasks. The comment API has no transaction spanning label, comment and branch writes. Two concurrent workers can both spend a review or reserve the same attempt. Use one queue, one workflow concurrency group or an external lock.

## CLI

```text
agent-pr-loop demo
agent-pr-loop scan [file]
agent-pr-loop TASK OWNER/REPO PR CONFIG [HEAD]
```

Use `node cli.mjs` from source. CONFIG is a trusted JSON file. HEAD is an optional full lowercase commit ID from the event. Omission targets the current head. Pass HEAD to reject delayed deliveries. One invocation takes one step. Reinvoke on the next head, check completion or manual recovery. Avoid a tight polling loop.

| Task | Effects |
| --- | --- |
| review | Create or refresh a bot comment. Reuse an exact head, base and version match. Runs even on excluded open PRs. |
| verify | Read the gate. Prints `merge` on eligibility. Never supplies a missing review. |
| fix | Reserve and attempt a P0 or failed check repair when enabled. |
| merge | Recheck the stored review and CI, then request a squash. Can write a gate reason. |
| recover | Wait, retry the gate, rebase if enabled, block or close. A retry can merge. |
| run | Review, then recover on conflict, repair on P0 or failed CI, or gate the merge. |
| audit | Reconcile an already merged PR. Requires HEAD plus a configured receipt directory. |

Exit 2 means argument, transport, provider or execution failure. Scan exits 1 on a match, verify exits 1 on hold and audit exits 1 on missing evidence. Other successful commands return 0 for policy outcomes including holds and `unconfirmed`. Only `merged` reports observed merge completion. Inspect the remote after an interrupted write.

## Settings

| JSON field | Default | Interpretation |
| --- | --- | --- |
| bot | required | Exact trusted comment login. Prefer a dedicated app identity. |
| checks | required | Nonempty array of exact check names or commit status contexts. |
| version | v1.0.0 | Reviewer policy stamp. Change it with the prompt, model, command, runtime policy or verification rules. |
| reviewer, fixer | unset | Executable and literal arguments as string arrays. No shell interpolation. |
| url, model | unset | Full HTTPS chat-completions URL and user-selected model. Fallback per task when its command is absent. |
| verify | false | Request a second opinion on surviving P0/P1 findings with available source. |
| diff | 24000 | Review character allocation. Also caps verification excerpts and combined repair source characters. |
| files, bytes, lines | 3, 64000, 80 | Maximum unique files, UTF-8 bytes per file before and after, and total staged additions plus deletions. |
| tests | unset | Required trusted test wrapper command array for fixes. |
| maxFixes, maxCycles | 2, 3 | Lifetime repair reservations and recovery cycles per PR. Zero prevents that operation. |
| rebase | false | Permit a leased same-repository branch rewrite on recovery. |
| staleDays | 0 | Positive days since PR update enable closure on recovery, even for unmerged work. Keep disabled unless explicitly authorized. |
| audit | unset | Trusted persistent directory for verified merge receipts. |

Set `GH_TOKEN` for gh, or use its existing authentication. `LOOP_KEY` supplies optional HTTP bearer authentication and is also passed to command providers. Never put credentials in an argument or JSON file. Use a trusted working directory for relative paths. Commands run with PATH and the optional provider key. Tests receive PATH only. The parent process needs separate Git HTTPS credentials and commit identity for publication.

## Roles and rollout

1. Start with the [review workflow](../examples/workflows/review.yml). Copy this release into `tools/loop` on a protected trusted base. Copy the workflow into the consuming repository's workflow directory. Restrict allowed target branches. Never execute a checkout of the PR with privileged credentials. The example reviews only standalone debugger statements.
2. Configure a real reviewer and actual check names. Compare `verify` with human decisions over representative PRs. Read access covers PRs, contents, checks and statuses. Grant PR comment and label writes to the controller. Only trusted maintainers should be able to apply `auto-merge-override`, edit the bot note or change check producers.
3. Run a separate trusted controller on PR events and on completed CI. Filter out bot-comment events. When a check event lacks a PR number, resolve the PR externally and supply its head. A periodic serialized queue can revisit pending PRs. Avoid including the controller's own running job in the set of head checks.
4. Grant contents and PR write authority only for enabled mutations. Squash must be enabled. Use a dedicated bot whose pushes trigger fresh CI. Precreate `auto-fix-1` through the configured cap and `auto-merge-blocked`. Retain the note and labels across pushes. To intervene, apply `hold`, inspect the cause and clean up the branch manually before lifting a block. Removing a block preserves the budget.
5. Enable a fixer only with an external sandbox wrapper. It starts in a temporary checkout. Mount a copy in a disposable, unprivileged runner with no credentials, host mounts or network. Supply trusted syntax checks for additional languages and run the project's unit suite there. Return zero only when both pass. The wrapper itself must be trusted and installed outside the PR. Keep this feature off for untrusted repositories without isolation.

A command-only review configuration is in [review.json](../examples/review.json). For HTTP use, replace the reviewer entry with `url` and `model`. A configured HTTP service can also handle repairs once tests are configured. A fixer command takes precedence for repairs. The example sets maxFixes to zero, so use a positive budget to enable repairs.
