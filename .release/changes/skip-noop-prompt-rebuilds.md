---
vscode: patch
---

Editing skills, instruction files or MCP servers no longer forces open chats to resend their whole conversation when the rebuilt system prompt hasn't actually changed. Before, every file-watcher event (an editor save can fire several) rebuilt every chat's prompt and reset its provider state, which made Codex sessions resend the full history on their next request. Bursts of skill and instruction file events are now grouped into one rebuild, and the output log records what triggered each rebuild and how many prompts changed.
