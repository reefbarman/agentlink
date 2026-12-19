---
vscode: patch
desktop: patch
assistant: patch
---

Speed up browser gateway startup and page loads by starting mDNS advertisement after the helper server is ready, avoiding full transcript serialization during `/api/instance-status` polling, and returning workspace tab summaries directly in the instance list instead of fetching every window's full snapshot on each poll.
