---
assistant: patch
---

A coding task whose check runs out of memory now stops and says so, and **Resume** runs the checks again. Before, it spent its fix rounds asking the model to repair code that was not the problem, and resuming reused the failed result.
