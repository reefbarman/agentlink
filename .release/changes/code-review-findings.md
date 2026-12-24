---
assistant: minor
---

The improvement backlog can collect from several scheduled jobs instead of one, and from a code review job that reports findings about AgentLink's own code. A new setting, off by default, lets Assistant build findings that ask for tests or a small refactor without asking first. The server checks the size and files of each change before it opens a draft pull request, starts at most one a day and waits while one is open, separately from feedback. Feature ideas, bugs and performance findings still wait for your decision, and merging is always yours. The job you had already selected is kept.
