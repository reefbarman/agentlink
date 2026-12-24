---
cli: patch
---

Cancelling an MCP server sign-in while the browser is still opening no longer crashes the CLI. The same crash could happen when the sign-in timed out or the CLI shut down at that moment. The sign-in now fails with its normal error straight away.
