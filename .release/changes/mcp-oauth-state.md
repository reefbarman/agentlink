---
vscode: patch
desktop: patch
---

Fixed MCP sign-in through VS Code for servers such as ElevenLabs that require OAuth `state`. Each attempt now accepts only its own browser callback, so an old or unrelated tab cannot interrupt sign-in.
