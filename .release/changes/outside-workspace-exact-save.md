---
vscode: patch
---

`apply_diff`, `write_file`, and `find_and_replace` with an explicit path now skip formatters and other save participants by default outside all open workspace folders. If a save changes more lines than the reviewed edit, you can restore the approved text even below the previous 10× warning threshold.
