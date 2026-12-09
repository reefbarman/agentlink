---
vscode: patch
desktop: patch
---

Codebase indexing no longer fails with "Staged chunk materialization verification failed" on files that contain very long lines of emoji or other characters outside the Basic Multilingual Plane. Previously, splitting such a line could cut a character in half, the stored text no longer matched what was written, and every following index run reported the same error without publishing that file or the rest of its batch.
