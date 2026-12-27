---
assistant: patch
---

An interrupted history write no longer hides the first scheduled job run after a restart. The server repairs the missing line break when saving that run, so the repair needs no free disk space at startup.
