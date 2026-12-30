---
vscode: patch
---

Fixed AgentLink terminals failing to open with "Packaged node-pty metadata must be node-pty 1.2.0-beta.15". The bundled terminal library had been updated, but AgentLink still checked for the previous version and refused to load it.
