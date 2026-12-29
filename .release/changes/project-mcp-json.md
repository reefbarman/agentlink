---
vscode: minor
---

Use MCP servers from a project's root `.mcp.json` without copying them. They appear in `/mcp` as **Needs review** and start only after you approve them, and a changed definition asks again. Servers in your existing MCP files keep priority over the same name. If a project's `.agentlink/mcp.json` is only a link to `.mcp.json`, its servers now need this approval too. Turn off `agentlink.mcp.readProjectRootConfig` to stop reading the file.
