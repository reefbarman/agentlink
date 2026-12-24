---
vscode: minor
assistant: minor
---

Feedback sent from a development build to Assistant now includes what happened, the suggested change and the AgentLink version. File paths, addresses and other private-looking words are replaced with `[removed]`, and raw tool inputs and results stay on your machine. Before, one file name in a report was enough to drop its whole description, so automatic triage often saw only the impact line. **Configure Assistant Feedback Forwarding** can also send earlier reports you pick, including ones from other projects, without creating duplicates. In Assistant's improvement backlog you can reopen a decision with a reason, and automatic triage then checks that feedback again. Forwarding now uses a plain HTTP address on your local network instead of HTTPS certificates. Update Assistant before AgentLink: older servers reject the longer reports.
