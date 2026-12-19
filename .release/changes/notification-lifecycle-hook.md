---
vscode: minor
---

Adds a `Notification` lifecycle hook so a local script can alert you when AgentLink needs you: `permission_prompt` when an approval is waiting, `elicitation_dialog` when a question is waiting, and `idle_prompt` when a chat has truly stopped (not while Auto Continue is still continuing, and never after you press Stop), with the final task status included. It uses the Claude Code-compatible event shape in `hooks.json`, so you can drive desktop alerts, lights or a webhook without anything device-specific in AgentLink.
