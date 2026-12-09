---
vscode: patch
desktop: patch
---

Codebase indexes take far less disk space. Each chunk's embedding was stored twice, once as a vector and again as text, and every maintenance pass rewrote the whole index while keeping old copies for an hour, so a large repository's index could reach tens of gigabytes (one reached 120 GB). Embeddings are now stored once, existing indexes are slimmed in place on their next maintenance pass, old copies are kept for 10 minutes, and small incremental updates no longer trigger a full rewrite. "Free up space" now reports the space actually freed on disk. Before, it often showed 0 B.
