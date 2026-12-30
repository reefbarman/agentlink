---
assistant: patch
---

A dropped connection to GitHub no longer ends a coding task before it starts. The publisher tries a failed download up to three times, unless GitHub refused it. If a task the Assistant started by itself still cannot download the repository, it is resumed after 5 minutes, 30 minutes and 2 hours, and reaches Inbox only if the last try fails. Before, one dropped connection left the task failed until you resumed it, and its report or finding was not picked up again. Dependabot reviews are not resumed this way.
