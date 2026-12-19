---
vscode: patch
desktop: patch
assistant: patch
---

`web_fetch` again passes URLs to the Codex page reader as written. The percent-encoding added in 1.129.0 did not fix the `not_accessible` failures on query-string API URLs. The reader only serves pages it has already crawled, so for those URLs use an MCP page reader.
