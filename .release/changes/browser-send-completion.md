---
vscode: patch
---

Browser chat no longer reports a successful send as failed when a connection interruption prevents delivery of the confirmation. If AgentLink reconnects while the send is still pending and before it times out, it retries the confirmation without sending the message again.
