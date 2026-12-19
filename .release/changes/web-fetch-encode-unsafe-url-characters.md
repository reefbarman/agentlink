---
vscode: patch
desktop: patch
assistant: patch
---

`web_fetch` now percent-encodes characters such as `[`, `]`, `{` and `}` in a URL's path, query and fragment before opening it. Previously URLs like `?game_versions=["26.3"]` failed as not accessible with the Codex page reader.
