---
vscode: patch
---

`generate_audio` sends each clip request to OpenAI only once, even after a misdirected-request response (HTTP 421), and reports that response clearly. Before, the network library sent a second, empty request by itself and the tool showed only "fetch failed".
