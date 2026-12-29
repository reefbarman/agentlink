---
cli: minor
---

Use MCP servers from a project's root `.mcp.json`. `agentlink mcp status` lists them, `agentlink mcp review NAME` approves or ignores one, and `agentlink mcp revoke NAME` withdraws that decision. Approved servers start when an agent first uses them, and a changed definition asks again. If a project's `.agentlink/mcp.json` is only a link to `.mcp.json`, its servers now need this approval too. Set `readProjectMcpConfig` to `false` in the CLI config to stop reading the file.
