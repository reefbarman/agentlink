---
vscode: minor
desktop: minor
---

The codebase index now skips files marked `linguist-generated` in `.gitattributes`. Generated code (API clients, SQL bindings, protobuf output) can make up a large share of a repository and was bloating indexes and crowding search results. Skipped files are still found by exact-text search. Set `agentlink.indexGeneratedFiles` to `true` to index them again.
