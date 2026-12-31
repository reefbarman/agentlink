---
vscode: patch
desktop: patch
sdk: patch
---

Sandboxed commands on macOS now accept common bash habits in zsh: `echo === name` and `[ "$a" == "$b" ]` work, and a glob that matches nothing is passed through as text. Before, zsh stopped with errors such as `== not found` or `no matches found` and could skip the rest of the command.
