---
vscode: patch
desktop: patch
cli: patch
sdk: patch
assistant: patch
---

The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.
