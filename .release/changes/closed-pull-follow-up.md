---
assistant: patch
---

Automatic pull request follow-ups no longer work on a pull request you have already merged or closed. Assistant now checks it again just before a waiting follow-up starts, drops the follow-up without using a model, and goes on to the next task. Previously it could spend a full attempt on the closed pull request, holding up everything behind it, before the push was refused.
