---
vscode: patch
desktop: patch
assistant: patch
---

MCP JSON imports now keep excluded servers and conflict choices across status refreshes. Previously, a refresh could silently select excluded servers again and discard renames. After an import finishes, you can change your choices and apply another batch without pasting the JSON again.
