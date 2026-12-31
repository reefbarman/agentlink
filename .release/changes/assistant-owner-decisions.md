---
assistant: minor
---

When automatic improvement work needs a decision from you, it now asks a clear question with up to four proposals, the recommended one first. The question appears in **Inbox** as "Needs your decision" and in **Tasks → Improvement backlog**, where you can pick a proposal or write your own answer and have the item checked again. VS Code development builds that forward feedback can answer from their sidebar too; a relay between them must also allow `POST /api/feedback/decisions` and `POST /api/feedback/answer`. Before, such items were only put on hold with a reason, which was easy to miss.
