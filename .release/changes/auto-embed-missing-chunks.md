---
vscode: patch
---

Semantic search now retries indexed chunks that are missing embeddings on its own, after 2, 8 and then 32 minutes, and stops when a retry embeds nothing new. Previously, chunks whose embedding requests failed (for example from rate limits or network errors) stayed unembedded until you clicked **Embed Missing Chunks**.
