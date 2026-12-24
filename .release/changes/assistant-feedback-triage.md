---
assistant: minor
---

Assistant can now triage and fix forwarded AgentLink feedback on its own. Turn on **Triage and fix feedback automatically** in the repository's GitHub settings: each report starts a task that checks it against the code, then opens a draft pull request once validation and another model's review pass, or records why no change is needed. It runs one task at a time, starts at most five a day, and waits while three pull requests are open. Off by default, and merging is still yours. Before, you had to record a decision, write an objective and publish each one yourself.
