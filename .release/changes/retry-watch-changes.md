---
assistant: patch
---

Page watches now retry changes after a failed model turn, even after a restart, without repeating alerts for the same error or usage limit. Skipped checks do not reset this suppression. Previously, an unchanged page could cause the watch to miss the change permanently.
