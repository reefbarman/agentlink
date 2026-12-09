---
vscode: patch
desktop: patch
cli: patch
sdk: patch
assistant: patch
---

Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
