---
vscode: patch
desktop: patch
---

`execute_command` and `get_terminal_output` now return streamed matches and the capture warning even when the retained output contains only terminal formatting codes. Previously they returned an empty result.
