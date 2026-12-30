---
vscode: patch
---

VS Code now rejects regex replacements if a target file changed after the preview. Previously, a change next to a match could invalidate a word boundary but still let the replacement through.
