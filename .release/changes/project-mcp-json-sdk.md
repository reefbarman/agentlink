---
sdk: minor
---

Hosts can offer MCP servers from a project's root `.mcp.json` with approval for each server: `@agentlink/node-host` adds `resolveProjectMcpConfigs`, `decideProjectMcpServer`, `revokeProjectMcpServer` and `ProjectMcpApprovalStore`, and shared MCP tools accept `watchProjectFile`. Hosts that do not adopt it are unchanged.
