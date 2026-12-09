---
vscode: patch
---

Steering an ACP-backed background agent now fails with a clear explanation instead of appearing to succeed. Before, `steer_background_agent` reported the message as accepted, but ACP agents run a single prompt per process and never received it. ACP agents now report `canSteer: false` in their status, and the Agent Fleet steering control follows that. To change direction, wait for the result or kill the agent and start a replacement.
