---
vscode: patch
desktop: patch
---

Fixed direct file edits sometimes reporting a save failure even though the approved content was written to disk. If VS Code's clean editor still shows the pre-edit text, AgentLink verifies the disk write and warns that the editor has not reloaded yet. Unsaved or conflicting editor changes still surface as errors.
