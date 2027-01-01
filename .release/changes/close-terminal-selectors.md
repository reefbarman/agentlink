---
vscode: patch
desktop: patch
---

`close_terminals` now rejects unknown arguments. Previously, a misspelled `names` argument could close every managed terminal and interrupt running commands.
