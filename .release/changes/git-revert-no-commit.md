---
vscode: patch
desktop: patch
---

The command tool now allows `git revert --no-commit` and `git revert -n`, which were wrongly refused as potentially opening an editor even though they do not create a commit.
