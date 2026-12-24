---
vscode: patch
desktop: patch
---

The command tool now allows `git revert --no-commit` and `git revert -n`, including grouped short flags, which were wrongly refused as potentially opening an editor even though they do not create a commit. Revert recovery commands `--abort` and `--quit` are also no longer wrongly refused.
