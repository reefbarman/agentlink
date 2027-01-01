---
vscode: patch
---

Browser chat no longer reports a successful send as failed when a connection interruption prevents delivery of the confirmation. On reconnect, AgentLink retries the confirmation without sending the message again.
