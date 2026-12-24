---
vscode: patch
desktop: patch
---

When Claude through Meridian writes a tool call with invalid arguments, AgentLink now retries the response once automatically. The broken call never runs. Previously the turn stopped with "Reached maximum number of turns (1)" and you had to click **Retry**, and background agents failed. If the retry fails too, the error now says what went wrong. This needs a Meridian version that labels these errors.
