---
sdk: minor
desktop: patch
cli: patch
assistant: patch
---

New ChatGPT/Codex browser sign-ins now also request the `api.connectors.read` and `api.connectors.invoke` permissions, matching Codex, so features that use ChatGPT's hosted tools can work. Existing sign-ins keep working and do not need to be replaced.
