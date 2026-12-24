# State, evidence and failure boundaries

## One sticky note

The GitHub adapter pages issue comments, filters to the configured author, and requires at most one matching first line. A PR author pasting a green marker under their own login has no influence. The controller renders a canonical review and accepts it only if it can reproduce the stored text from the new snapshot. The optional state section survives review replacement.

```text
<!-- agent-pr-loop:review -->
<!-- head=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb base=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa version=v1.0.0 -->
<!-- verdict:p0=1 p1=0 p2=0 -->
- P0 math.js:1 Result is wrong for odd inputs
```

A separate section in that same note records the count, fingerprints, recovery cycles and latest gate reason. Each repair reserves a slot before requesting edits. Its key covers sorted failed job names or sorted P0 paths and messages, independent of the head and line drift. A label count above the persisted count stops the worker. A lost response after a reservation can cost an attempt. A failed repair requests a blocking label. There is no automatic budget reset.

## Review inputs

PR files come from paged patches. The controller compares the file count and per-file change counts, rejects missing patches, renames and unsupported path characters, and scans additions before provider dispatch. Each file gets a share of the character budget. Short files return unused capacity to larger files. Prefixes can omit important hunks, so a patch over budget holds a clean verdict for manual inspection. The controller loads head text separately by commit ID to check claims. API errors can leave some findings unverified.

The scanner masks common credentials and personal data, including addresses, phone-like sequences and IPv4 literals. It exempts selected environment references, hash forms, UUIDs, paths and the loopback literal. It cannot identify every secret or determine the sensitivity of proprietary logic. Do not forward a private repository to a provider without authorization.

## Gate and evidence

1. Require a current review, no P0, a complete safe patch, every configured check present and all observed checks and latest status contexts successful. Pending, skipped and cancelled checks hold. Require a clean merge state.
2. Check protected paths and labels. A human override only clears the path-risk hold. It cannot authorize a repair to those files. The controller trusts repository label permissions.
3. Re-read the PR, CI and trusted comment. Supply the approved head to [the CLI merge operation](https://cli.github.com/manual/gh_pr_merge). Never fall back to an unconditional merge. The remote head condition protects the final head race even without branch protection. Base, labels and check results can change in the last interval. Use server rules for stronger enforcement.
4. Read back the merged flag and compare refs. Optional receipts require an observed merge commit ID. A complete temporary file is hard-linked into a persistent directory under the repository, PR and reviewed head identity. Existing records win. Run audit with the expected head after a delayed merge. A receipt establishes observed merge identity, not deployment or branch deletion.

## Repair and recovery

The provider has no Git interface in its protocol. The trusted controller fetches into a temporary checkout, checks regular tracked files and compares originals with the API. It enforces size, path, syntax, staged line and secret gates, executes the test wrapper, and checks the index and working tree again. The lease on the destination ref rejects concurrent pushes. Fresh CI and a new review are required on the resulting head.

Recovery reads current mergeability. Unknown waits. A clean retry reruns the gate and can merge. An enabled rebase uses the current base and a head lease. Text conflicts and unsafe changes require manual work. A successful rebase requires fresh CI and review. Recovery is bounded across heads. Optional inactivity closure uses the PR update time, so bot activity can postpone closure.
