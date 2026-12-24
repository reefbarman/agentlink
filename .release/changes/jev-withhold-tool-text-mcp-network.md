---
vscode: patch
---

The optional TypeSafe Jev first pass no longer receives earlier tool calls and tool output when it reviews MCP calls and network connections, matching its command reviews. Previously, secret-looking text in recent tool output meant Jev was skipped and you waited for the full Guardian. Jev is told that this context was withheld, and is still skipped when your own messages or the exact request look like they contain a secret. The Guardian's evidence, the confidence threshold and the fallback are unchanged.
