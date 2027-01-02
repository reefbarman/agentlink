---
assistant: minor
---

Automatic work on code review findings no longer opens a pull request for every small improvement. Bugs, and performance problems and missing tests with high impact, still get their own. Smaller findings are held in the improvement backlog and done together with other work on the same files, or as one clean-up once an area has enough of them. Larger refactors start with a plan that you are asked to agree to. Ask your code review job to add `"impact"` and `"large"` to its findings; without them, everything except bugs is held.
