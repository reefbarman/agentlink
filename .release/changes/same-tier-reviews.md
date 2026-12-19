---
vscode: minor
desktop: minor
---

Automatic code and plan reviews now run at the same model tier as the foreground model, on the opposite provider when one is available. An Opus 5.5 session is now reviewed by GPT-6.3 Astra, and a GPT-6.3 Astra session by a deep-reasoning Claude model. Previously reviews ran one tier lower, so Opus 5.5 work was reviewed by GPT-6.2 Sol. An explicit `modelTier`, `model` or `agentlink.background.reviewTarget` still takes precedence.
