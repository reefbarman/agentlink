---
assistant: patch
---

Pausing or deleting a watch now cancels an in-progress page fetch instead of waiting for the page to load or time out. Cancellation also works during DNS lookup, during a TLS handshake or while reading a compressed page.
