---
vscode: patch
---

`spawn_background_agent` now rejects a delegation before it starts when its message explicitly asks for something the background agent would not be able to do, such as `gh pr list`, `gh api` or `git fetch` from a read-only agent, or an MCP server that the agent's mode or profile cannot reach. The rejection names each item and suggests how to proceed. Previously the agent started anyway, every one of those calls was refused, and the coordinator only found out from a partial result.
