---
desktop: patch
---

Fixed a plain HTTP MCP server blocking chat requests and retries with `mcp_oauth_serverUrl_invalid`. Desktop now connects without attempting OAuth on those servers.
