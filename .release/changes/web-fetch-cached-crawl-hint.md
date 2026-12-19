---
vscode: patch
desktop: patch
assistant: patch
---

When the Codex `web_fetch` reader reports a query-string or API URL as not accessible, the error now explains that this reader serves previously crawled pages rather than fetching live, and points straight to an MCP page reader. Previously the generic message left agents retrying or re-encoding the URL.
