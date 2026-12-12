---
vscode: patch
desktop: patch
---

Saving MCP settings in a VS Code workspace no longer starts a second round of connections when the file watcher has already applied the save. Explicit refresh still reconnects.
