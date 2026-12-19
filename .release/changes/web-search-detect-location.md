---
vscode: minor
desktop: minor
---

ChatGPT/Codex web searches now use your country and timezone, worked out locally from your computer's timezone, so searches like "weather this weekend" return local results instead of US ones. Nothing is looked up online, and nothing is sent when the country can't be worked out. Fields you set in `agentlink.webAccess.approximateLocation` take priority. Turn it off with `agentlink.webAccess.detectApproximateLocation`.
