---
assistant: patch
---

Pausing or deleting a watch now cancels an in-progress page fetch instead of waiting for the page to load or time out. Cancellation works during DNS lookup, TLS negotiation and compressed page reads. DNS and connection timeouts are reported separately from cancellations.
