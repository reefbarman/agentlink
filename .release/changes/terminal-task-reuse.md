---
vscode: patch
---

Terminal **Tasks** now reuse any idle user terminal instead of only the active tab. Before, a task opened a new terminal whenever an agent terminal or a busy terminal was selected, even with an idle one in the background. Tasks in a reused terminal also always run from the project folder (or the task's `cwd`), wherever that terminal had been moved to.
