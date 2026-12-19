---
vscode: patch
desktop: patch
---

`execute_command` no longer rejects a read-only `sed -n` pipeline as `sed -i` because a later command in the pipe has a flag such as `swiftc -swift-version`. Sandboxed `swiftc` typechecks that fail because Swift's macro plugins cannot start their own nested sandbox, and Terraform runs whose provider plugin cannot bind its Unix socket, now return the reviewed native retry option instead of only cascaded compiler or plugin errors.
