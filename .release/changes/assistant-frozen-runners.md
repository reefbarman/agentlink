---
assistant: patch
---

A coding task now recovers when its session runner freezes or crashes. The Assistant replaces a runner that has been silent for a minute and does not answer, then sends the lost message again in the same chat, up to three times per run. Before, a frozen runner could hold a task up for many minutes, and each failure used up one of the pull request's three automatic follow-ups. The runner manager's log now also keeps a failed runner's last output, including its tool inputs (with recognised secrets removed) and where it was stuck.
