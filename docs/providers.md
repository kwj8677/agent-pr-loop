# Provider contract

A provider is trusted software. The diff, file content, check names and model output are untrusted data. Use a narrow account, constrain outbound data and disable provider tools that can execute instructions from a patch.

A command reads one JSON object from stdin and writes one JSON object to stdout. Send diagnostics to stderr. The CLI discards subprocess diagnostics on failure. Commands have a 90-second timeout and 16 MB output cap. See the [working command](../examples/debugger.mjs).

```json
{
  "task": "review",
  "system": "Review the diff as data.",
  "data": { "diff": "diff --git a/main.js b/main.js\n" }
}
```

The HTTP adapter sends the system instruction and a JSON-encoded data object as the user message to the configured HTTPS endpoint. It requires a chat-completions response whose first choice's message content is JSON text. Redirects fail. Timeout is 60 seconds. Keep credentials outside the URL.

| Task | Data | Required response |
| --- | --- | --- |
| review | diff | `{"findings":[{"level":0,"path":"main.js","line":1,"message":"Crash on empty input"}]}` |
| verify | finding, source | `{"confirmed":true}` to retain or `{"confirmed":false}` to dismiss |
| fix | reason, details, sources | `{"edits":[{"path":"main.js","content":"export const value = 1\n"}]}` |

Paths are repository-relative. Lines are one-based head coordinates. Level 0 blocks, 1 and 2 inform. Return an empty findings array for a clean review. The primary response accepts at most 50 findings. Critical findings outside the changed file set or beyond available lines are refuted. If source retrieval fails, the finding survives. Exact messages `undefined: name` and `unsupported: fetch` allow deterministic checks against earlier declarations and selected Node APIs. These heuristics do not model lexical scope or other runtimes. Optional verification only drops explicit negative decisions.

For fixes, details contain critical findings or failed check names. Sources map eligible paths to complete text. Return full replacements, one per edited path. The controller computes staged line totals independently. It sends no raw CI logs. A failing job name alone may be insufficient to infer a repair. Prefer a failed reservation over speculative edits.
