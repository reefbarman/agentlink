---
assistant: minor
---

Ask the Assistant to update its pull request or resolve a conflict with the base branch, in a comment or a follow-up, and it now can. The server fetches the latest base before each follow-up on a pull request, and the task merges it without rewriting the branch. Before, it only saw the base from when the task started, so it could reply that there was no conflict.
