---
vscode: patch
desktop: patch
---

AgentLink no longer asks you to approve a mistyped path to one of its own temporary output files. When an agent miscopied the random temp folder name, you got an outside-workspace approval for a file that did not exist. The agent now gets a "file not found" error straight away, with the correct path when the output exists.
