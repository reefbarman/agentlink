---
vscode: minor
---

When format-on-save or another save participant rewrites far more of a file than the reviewed edit, the edit result now includes `approved_proposal_file`, and `write_file` accepts it as `restore_file` to put back exactly the approved text in one reviewed step, saved without save participants. Previously only hashes of the approved text were returned, so undoing a large unintended reformat meant rebuilding the whole file by hand.
