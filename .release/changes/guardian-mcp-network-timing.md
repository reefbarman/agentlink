---
vscode: patch
desktop: patch
---

Local telemetry now records how long the Guardian takes to review each MCP call and network connection, and whether the optional TypeSafe Jev first pass ran beforehand. Previously only Jev's time was recorded, so you could not tell whether it saved time or just added a delay. Run `npm run telemetry:sessions` in the AgentLink repository to see both, with an estimate of the time saved or added. Request contents are never recorded, and approval decisions are unchanged.
