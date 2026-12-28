# Changelog

## v1.0.1

- Report fixed provider failure codes for timeouts, selected HTTP statuses, invalid responses and other failures.
- Keep provider error text out of CLI diagnostics. Failed reviews stop, and failed repairs retain their spent reservation and blocking label.
- Cover command timeouts with auth text on stderr and HTTP failures with synthetic fixtures.

## v1.0.0

Initial release.

- Bind one bot-authored review to the PR head, base and policy version.
- Run command or chat-completions providers with optional second-pass review.
- Reserve repairs before work and enforce path, content and staged change limits.
- Gate squash merges on the verdict, check results, risk policy and expected head.
- Bound recovery attempts and optionally publish a create-only merge receipt.
- Ship an offline demo, a review-only workflow and a Node 22/24 CI definition.
- Reject missing or abbreviated merge heads before invoking the GitHub CLI.
- Clarify command effects in help and the branch protection boundary in both guides.
- Validate 55 local tests including label exclusions, persistent reservations and CLI holds.
- Limit each CI matrix job to ten minutes.
