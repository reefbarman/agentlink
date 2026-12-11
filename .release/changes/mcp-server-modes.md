---
vscode: minor
---

MCP servers can now opt into modes that have no MCP access. Add `"modes": ["review"]` (or any mode slug) to a server in `mcp.json`, and that server's tools, discovery, resources and prompts become available in those modes, while other servers stay blocked. Normal MCP approval rules still apply. Before, MCP access was all or nothing per mode, so Review and Ask could not use any MCP server.
