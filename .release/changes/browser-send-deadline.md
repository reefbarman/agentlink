---
vscode: patch
desktop: patch
assistant: patch
---

Fixed a delay that could cause a browser chat message to be sent after the request had already timed out. Sends cancelled before they start now report failure instead of leaving the outcome uncertain.
