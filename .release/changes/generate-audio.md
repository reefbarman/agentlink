---
vscode: minor
---

Agents can generate sound effects, ambience and instrumental music with the new `generate_audio` tool, in Code and Architect modes. It uses your ChatGPT/Codex sign-in (OpenAI API keys are not supported), asks before generating, and saves a WAV of up to 180 seconds plus OpenAI's matching `.dat` file to your workspace. OpenAI may keep the clip and its description in your private Sound history. Each clip is submitted once. If you stop the agent or the wait runs out, it can fetch the clip later by task ID instead of generating another. If OpenAI refuses your existing login, run **AgentLink: Re-sign In / Replace ChatGPT/Codex Account** once.
