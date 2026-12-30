---
vscode: patch
desktop: patch
---

Background agents can now restore their own approved edits after formatting changes an owned file. Previously, AgentLink mistook the temporary proposal for a second write destination and blocked the restore.
