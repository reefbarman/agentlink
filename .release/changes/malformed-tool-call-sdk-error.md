---
sdk: patch
---

OpenAI-compatible request errors now carry the provider's `reason` as `providerReason`, and a `malformed_tool_call` reason (sent by Meridian when Claude writes a tool call with invalid JSON arguments) is marked `retryable`. Previously it looked like any other permanent provider error. The SDK still does not repeat a request by itself once output has started.
