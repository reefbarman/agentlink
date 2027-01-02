---
vscode: patch
assistant: patch
---

Feedback forwarded to Assistant is now sent as written, with the suspected cause and workaround, so a fix has the paths, commands and settings it depends on. Before, those were replaced with `[removed]`, and a report that started with a file name could be dropped without a message. Only recognisable credentials, such as API keys, are still removed, and raw tool inputs and results still stay on your machine. Agents are told to leave credentials and confidential content out of reports, and Assistant's reviewer blocks a fix that reveals the private project a report came from. A report that cannot be sent is marked **Not sent to Assistant** in the VS Code sidebar.
