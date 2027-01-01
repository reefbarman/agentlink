---
vscode: patch
desktop: patch
cli: patch
sdk: patch
assistant: patch
---

Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.
