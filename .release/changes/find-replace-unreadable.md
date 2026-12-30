---
vscode: patch
desktop: patch
---

In VS Code workspaces, `find_and_replace` now reports an error when it cannot open an explicit path instead of claiming it searched the file and found no matches. Glob searches count unreadable files separately.
