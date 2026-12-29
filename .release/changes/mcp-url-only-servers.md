---
vscode: patch
desktop: patch
cli: patch
sdk: patch
assistant: patch
---

MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.
