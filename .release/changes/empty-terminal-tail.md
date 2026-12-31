---
vscode: patch
desktop: patch
---

`get_terminal_output` now returns streamed matches and the capture warning even when the retained output contains only terminal formatting codes. Previously it returned an empty result.
