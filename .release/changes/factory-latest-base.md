---
assistant: minor
---

Coding tasks reach a pull request faster and no longer get stuck when the main branch moves on. Before the full checks, a task that has not been pushed yet is moved onto the latest base branch. Before, GitHub could refuse to accept a finished, approved task because a workflow file had changed on the main branch after the task started. A repository can now have quick checks (`quickValidation`) that run before each review, with the full checks run once at the end. The reviewer is also asked to list every blocking problem in its first review. The implementing model now sees the reviewer's suggestions as well as its blocking findings. It fixes the ones worth doing, and the pull request says which were fixed and why the others were not. Before, suggestions were only copied into the pull request. Update the publisher together with the server.
