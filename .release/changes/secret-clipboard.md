---
vscode: minor
---

The agent can now move API keys and passwords without seeing them. It can generate a value, ask you for one in a private input box, or hold a command's output, then send it to commands you approve, such as your password manager or cloud CLI. Held values are masked in tool results and expire after 24 hours. Use **AgentLink: Manage Held Secrets** to review them, or turn this off with `agentlink.secrets.enabled`.
