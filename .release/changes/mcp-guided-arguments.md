---
vscode: patch
desktop: patch
assistant: patch
---

Editing a local MCP server in Guided setup now preserves its command arguments and leaves the Arguments field blank when there are none. Numeric arguments in hand-written configurations open as text. Previously, saving an unrelated change could split multiline arguments, trim spaces or drop empty arguments.
