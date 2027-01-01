---
vscode: patch
---

Speech from `generate_audio` is now saved at a normal listening level. OpenAI's voices often came back so quiet that they were hard to hear. AgentLink now turns quiet speech up to about -16 LUFS, a common podcast level, without distorting it. OpenAI's untouched file is kept beside it as `<name>.original.wav`, and the result says how much the volume changed. Sound effects and music are saved as before. Agents are also now told to describe only the performance for speech, not the room or studio.
