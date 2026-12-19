---
vscode: patch
desktop: patch
---

Fixes Ask Agent keeping your text and attachments in the composer after the first message of a new chat was sent. A live update could briefly report no current chat until that first message was saved, and the composer read that as switching chats, so it kept the draft even though the message had gone through. The live view now keeps a new chat in place, and a chat that briefly disappears and comes back no longer stops the composer from clearing.
