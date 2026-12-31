---
vscode: patch
desktop: patch
---

Allowing an MCP tool or server globally from Ask Agent now works when the shared configuration uses `${workspaceFolder}` as the server's `cwd` and Ask Agent overrides it. Previously the approval failed to save.
