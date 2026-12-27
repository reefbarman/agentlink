---
assistant: minor
---

Coding tasks no longer stop to ask before running a command in the background, such as installing dependencies in their own clone. When a task the Assistant started by itself asks to change a protected file, the request is refused and the task carries on. Before, either one could wait up to 12 hours for you and hold up every task behind it. Automatic feedback triage now also follows the repository's own `triage` skill when deciding what is worth fixing.
