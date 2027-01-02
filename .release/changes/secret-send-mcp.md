---
vscode: minor
---

The agent can now send a held secret to an MCP tool, such as one that saves a key in a secrets manager, without seeing it. It writes `{{secret:name}}` where the value belongs, and you approve a card showing the exact server, tool and arguments before the value is filled in. Held values in the reply are masked. Before, held secrets could only be sent to commands.
