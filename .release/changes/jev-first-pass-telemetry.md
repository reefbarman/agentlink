---
vscode: patch
---

Local telemetry now shows what the optional TypeSafe Jev first pass did with each MCP and network approval: approved, not confident, skipped or failed, with the model, a fixed reason and the time taken. Previously, only its approvals left a trace, so you could not tell whether Jev had been tried before the Guardian took over. Run `npm run telemetry:sessions` in the AgentLink repository to see the summary. Request contents are never recorded, and approval decisions are unchanged.
