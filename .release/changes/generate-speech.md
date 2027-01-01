---
vscode: minor
---

Agents can now generate speech, such as narration and game dialogue, with `generate_audio`. They pick from OpenAI's ready-made voices with the new read-only `list_voices` tool, then pass the voice and a script, with optional timings and language. The approval card shows the voice and the full script before anything is generated. Like other clips, speech needs a ChatGPT/Codex sign-in and uses your plan's allowance. If any finished clip is almost silent, the agent is now told to warn you. Before, `generate_audio` made only sound effects, ambience and instrumental music.
