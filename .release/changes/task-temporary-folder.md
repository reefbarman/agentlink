---
assistant: patch
---

Coding tasks can run a repository's full test suite without running out of temporary space. Each task's commands now keep temporary files in the task's own folder on disk, which is emptied between steps and deleted with the task. Before, they shared a 1 GB in-memory `/tmp`, so large test runs, such as those in Dependabot reviews, could fail with "no space left on device".
