---
vscode: patch
desktop: patch
---

Fixed sign-in to MCP servers that require OAuth `state`. AgentLink now sends a fresh value for each sign-in and ignores callbacks that don't match.
