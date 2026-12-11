---
vscode: minor
desktop: minor
---

Native background runs in VS Code sessions can now continue on another signed-in provider when a usage limit blocks a response, including reviews with a configured target. Set `agentlink.background.preferredFallbacks` to choose substitutes before same-tier routing, or turn off `agentlink.background.usageFallback` to prevent automatic switching to a potentially metered provider.
