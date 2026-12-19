---
vscode: minor
desktop: minor
---

ChatGPT/Codex web tools now make more of the provider API: `web_search` can run up to four extra `queries` in one call, each result shows a result id that `web_fetch` can open directly, searches can use your approximate location from the new `agentlink.webAccess.approximateLocation` setting, and searches on a Codex model include a short slice of the conversation to improve ranking. All web calls in a chat now share one provider request instead of starting a new one each time.
