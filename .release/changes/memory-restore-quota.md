---
vscode: patch
desktop: patch
cli: patch
sdk: patch
assistant: patch
---

Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.
