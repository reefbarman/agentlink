# Changelog

## Unreleased

## 1.161.0

- The agent can now take a key from a web page through Chrome DevTools MCP without seeing it. You approve a card showing the page and button, then AgentLink clicks, holds the value and hides it on the page. The agent cannot use that browser while this happens. If it fails, the browser stays paused until you confirm the page is clear. Before, you had to copy such keys into the private input box yourself.

## 1.160.0

- The agent can now fill a web page field with a held secret through Chrome DevTools MCP, without seeing it. You approve a card showing the exact site, page and field, and the field then shows dots. Page reads mask the value, and screenshots and recordings through Chrome DevTools MCP are refused while the page could show it. Before, you had to fill these fields yourself.

## 1.159.0

- The agent can now send a held secret to an MCP tool, such as one that saves a key in a secrets manager, without seeing it. It writes `{{secret:name}}` where the value belongs, and you approve a card showing the exact server, tool and arguments before the value is filled in. Held values in the reply are masked. Before, held secrets could only be sent to commands.

## 1.158.0

- Shared context above a question now appears while you answer, including when viewing a VS Code chat in the browser. Previously, short explanations and embedded audio players could stay hidden until you submitted your answer. Replies also stay separate from the question context when a background task finishes.
- You can now use comments and trailing commas in `.agentlink/tasks.json`, for example to comment out a terminal task you want to keep for later. Before, a single comment stopped every task in the file from loading.
- The agent can now hold a secret that an MCP tool returns, such as a new API key, without seeing it. It names the field to hold, you approve the exact call, and none of the result or error text is shown to the agent. Before, it could only hold generated values, ones you typed and command output.
- Editing `.agentlink/tasks.json` now has autocomplete and inline help. VS Code suggests every icon name for terminal task buttons, explains each field on hover, links to the icon gallery, and underlines unknown icons, misspelled fields and missing required fields. Before, a mistyped icon name left a blank icon with no warning.
- Automatic memory recall no longer loads the full edit and audit history before each turn, reducing delays in long-lived memory stores.

## 1.157.1

- Agent commands no longer switch the AgentLink Terminal away from a tab you are using. Your tab stays selected until 30 seconds after you last typed, pasted or switched tabs. Before, an agent command could take over while you were typing at an idle prompt or using an agent's terminal.

## 1.157.0

- The agent can now move API keys and passwords without seeing them. It can generate a value, ask you for one in a private input box, or hold a command's output, then send it to commands you approve, such as your password manager or cloud CLI. Held values are masked in tool results and expire after 24 hours. Use **AgentLink: Manage Held Secrets** to review them, or turn this off with `agentlink.secrets.enabled`.

## 1.156.3

- Sandboxed commands on macOS now prefer tools you put before `/usr/bin` on `PATH`. Previously, Xcode’s bundled tools could override your chosen versions.

## 1.156.2

- Feedback forwarded to Assistant is now sent as written, with the suspected cause and workaround, so a fix has the paths, commands and settings it depends on. Before, those were replaced with `[removed]`, and a report that started with a file name could be dropped without a message. Only recognisable credentials, such as API keys, are still removed, and raw tool inputs and results still stay on your machine. Agents are told to leave credentials and confidential content out of reports, and Assistant's reviewer blocks a fix that reveals the private project a report came from. A report that cannot be sent is marked **Not sent to Assistant** in the VS Code sidebar.

## 1.156.1

- Browser chat no longer reports a successful send as failed when a connection interruption prevents delivery of the confirmation. If AgentLink reconnects while the send is still pending and before it times out, it retries the confirmation without sending the message again.
- Chats that reuse the same screenshot or attachment reopen faster in VS Code because each attachment is read only once per restore.
- Fixed a delay that could cause a browser chat message to be sent after the request had already timed out. Sends cancelled before they start now report failure instead of leaving the outcome uncertain.

## 1.156.0

- The AgentLink Terminal toolbar can show one-click buttons for your project's own commands, such as Play, Test or Build. Ask your agent to set them up, or add `"pinned": true` and an optional `icon` to tasks in `.agentlink/tasks.json`. AgentLink shows the command and asks before a button runs it for the first time, and again if that command changes.

## 1.155.2

- Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.

## 1.155.1

- Speech from `generate_audio` is now saved at a normal listening level. OpenAI's voices often came back so quiet that they were hard to hear. AgentLink now turns quiet speech up to about -16 LUFS, a common podcast level, without distorting it. OpenAI's untouched file is kept beside it as `<name>.original.wav`, and the result says how much the volume changed. Sound effects and music are saved as before. Agents are also now told to describe only the performance for speech, not the room or studio.

## 1.155.0

- Agents can now generate speech, such as narration and game dialogue, with `generate_audio`. They pick from OpenAI's ready-made voices with the new read-only `list_voices` tool, then pass the voice and a script, with optional timings and language. The approval card shows the voice and the full script before anything is generated. Like other clips, speech needs a ChatGPT/Codex sign-in and uses your plan's allowance. If any finished clip is almost silent, the agent is now told to warn you. Before, `generate_audio` made only sound effects, ambience and instrumental music.

## 1.154.1

- Large web images, such as full-size Wikimedia originals, now show in replies. Images up to 20 MB and 64 megapixels are scaled to fit the chat, and opening or downloading one gives the original. Before, anything over 4 MB or 16 megapixels was not shown. Images sent to the model keep the smaller limit, and the agent is now told it can still show a larger one.

## 1.154.0

- Agents can now search the web for images by topic with `search_images`, then show them in the chat with a link to the page each one came from. It works in VS Code and Ask Agent when you are signed in with ChatGPT/Codex, including in chats that use another model. Your allowed and blocked domains apply to both the image and its source page.

## 1.153.2

- Terminal **Tasks** now reuse any idle user terminal instead of only the active tab. Before, a task opened a new terminal whenever an agent terminal or a busy terminal was selected, even with an idle one in the background. Tasks in a reused terminal also always run from the project folder (or the task's `cwd`), wherever that terminal had been moved to.
- "Context condensed" rows now stay where condensing happened when you reopen or switch back to a chat. Previously, rows from the middle of a turn could move to the end, making a finished chat look as if it had been condensed again.

## 1.153.1

- Switching between chat tabs while an agent is working no longer leaves the transcript out of date. Before, text that arrived just before a switch could go missing, and a command that finished as you switched back could stay shown as running after the chat had finished, until you reloaded the window.

## 1.153.0

- After a VS Code reload, the launching chat can recover recent background command exit codes and end times by terminal ID for Native Agent and sandbox terminals. VS Code compatibility terminals do not save this history. Add the command ID to select a specific command instead of the latest saved one. If no exit was observed, the outcome is unknown. The history stores no command or output text.

## 1.152.7

- `close_terminals` now rejects unknown arguments. Previously, a misspelled `names` argument could close every managed terminal and interrupt running commands.

## 1.152.6

- fix: show the CLI’s Code fallback after a custom mode is removed (#122)
- ci(release): retry the final publish call after a GitHub server error

## 1.152.5

- fix(assistant): drop a queued follow-up when its pull request has closed

## 1.152.4

- `execute_command` and `get_terminal_output` now return streamed matches and the capture warning even when the retained output contains only terminal formatting codes. Previously they returned an empty result.

## 1.152.3

- Memory searches now find forgotten records even when active memories match the same words. Automatic recall still excludes forgotten records.
- Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.

## 1.152.2

- Opening a transcript image or document that exceeds the browser's download limit now uses less memory and reports the size limit faster.

## 1.152.1

- The default Codex/OpenAI model is now GPT-6.2 Sol instead of GPT-6.1 Sol. It is used when no model is chosen, and in place of most retired models on ChatGPT/Codex sign-in. Where available, image generation and web tools lent to other providers' models use it too. Saved GPT-6.1 Sol selections are unchanged, and GPT-6.1 Sol stays in the model picker.

## 1.152.0

- Allowing an MCP tool or server globally from Ask Agent now works when the shared configuration uses `${workspaceFolder}` as the server's `cwd` and Ask Agent overrides it. Previously the approval failed to save.
- Set `"cwd": "${workspaceFolder}"` on a trusted stdio server in your global `mcp.json` to start it in each project's root. Sessions without a project skip that server.
- Code maps refresh faster in large workspaces where many files use only relative imports and re-exports.

## 1.151.1

- Sandboxed commands on macOS now accept common bash habits in zsh: `echo === name` and `[ "$a" == "$b" ]` work, and a glob that matches nothing is passed through as text. Before, zsh stopped with errors such as `== not found` or `no matches found` and could skip the rest of the command.
- Approval cards for files that always need approval, such as `AGENTS.md`, `CLAUDE.md` and skills, no longer show **Allow Folder for Session** or **Auto Approval Rules**. Before, choosing them saved a rule that never applied to those files, so the next write asked again.

## 1.151.0

- Development builds that forward feedback to AgentLink Assistant now show what it needs you to decide. The sidebar's **Feedback** section lists each question with its proposals, so you can pick one, add your thoughts or write your own answer. VS Code notifies you once about each new decision and the AgentLink icon shows how many are waiting. Feedback on hold now also shows why. Needs an Assistant with this feature.

## 1.150.5

- fix(assistant): recover coding tasks when a GitHub download drops

## 1.150.4

- Chat history searches are faster when many long messages match the query.
- Searching workspace history uses less CPU when results include long chats.

## 1.150.3

- Fixed AgentLink terminals failing to open with "Packaged node-pty metadata must be node-pty 1.2.0-beta.15". The bundled terminal library had been updated, but AgentLink still checked for the previous version and refused to load it.

## 1.150.2

- Collapsed tool calls and groups now show a speaker icon when they contain generated audio. Remote chat clients can request the audio count without loading the result or the clip.
- Fixed MCP sign-in through VS Code for servers such as ElevenLabs that require OAuth `state`. Each attempt now accepts only its own browser callback, so an old or unrelated tab cannot interrupt sign-in.

## 1.150.1

- Terminal results now warn when a line or byte limit shortens the preview and AgentLink cannot save the full output to a file. Previously, a failed save left capped previews without a warning.

## 1.150.0

- Play a saved clip directly from an expanded `generate_audio` result in a VS Code chat, including when viewing it remotely. Previously, you had to wait for the agent to include a player in its reply or open the WAV yourself.

## 1.149.0

- Setting `output_tail: 0` now shows no command output lines instead of returning the entire selection. The total line count is still reported.
- In VS Code workspaces, `find_and_replace` now reports an error when it cannot open an explicit path instead of claiming it searched the file and found no matches. Glob searches count unreadable files separately.
- MCP Manager now asks you to reopen a server editor if the configuration changed while you were editing. Previously, a background refresh could let an older draft overwrite newer settings.

## 1.148.1

- Editing a local MCP server in Guided setup now preserves its command arguments and leaves the Arguments field blank when there are none. Numeric arguments in hand-written configurations open as text. Previously, saving an unrelated change could split multiline arguments, trim spaces or drop empty arguments.
- MCP JSON imports now keep excluded servers and conflict choices across status refreshes. Previously, a refresh could silently select excluded servers again and discard renames. A successful rename no longer shows a duplicate-name error when the saved server appears. After an import finishes, you can change your choices and apply another batch without pasting the JSON again.
- VS Code now rejects regex replacements if a target file changed after the preview. Previously, a change next to a match could invalidate a word boundary but still let the replacement through.
- Background agents can now restore their own approved edits after formatting changes an owned file. Previously, AgentLink mistook the temporary proposal for a second write destination and blocked the restore.

## 1.148.0

- feat(assistant): pause and resume automatic work

## 1.147.0

- feat(assistant): let automatic improvement work do much more in a day
- build(deps): bump marked (#77)

## 1.146.1

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#75)

## 1.146.0

- Use MCP servers from a project's root `.mcp.json` without copying them. They appear in `/mcp` as **Needs review** and start only after you approve them, and a changed definition asks again. Servers in your existing MCP files keep priority over the same name. If a project's `.agentlink/mcp.json` is only a link to `.mcp.json`, its servers now need this approval too. Turn off `agentlink.mcp.readProjectRootConfig` to stop reading the file.
- VS Code chat now flags requests where retrieved memory did not fit in the remaining input space. Expand the request to see the estimated tokens omitted and how to free space with `/condense`.
- Diagrams in chat now use Mermaid 13. Entity relationship tables are readable: every other row used to be pale text on white. Gantt charts now use a fixed layout width, so their dates no longer overlap in a narrow chat, but their text is smaller there. Use **Pop Out** to see them larger. Mermaid 13 no longer includes some less common features by default: `$$` maths and Font Awesome icons in labels show as plain text, complex HTML such as tables in labels is not rendered, and the hand-drawn style and ELK layout fall back to the standard ones.
- MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.

## 1.145.0

- `generate_audio` sends each clip request to OpenAI only once, even after a misdirected-request response (HTTP 421), and reports that response clearly. Before, the network library sent a second, empty request by itself and the tool showed only "fetch failed".
- Agents can put sound files in the chat for you to play. Markdown such as `![Door slam](sfx/door.wav)` in a reply now shows an audio player with a download button, in the VS Code chat and its browser view. It works with WAV, MP3, Ogg, Opus and FLAC files up to 40 MiB in the workspace or the temporary folder, including clips made with `generate_audio`.
- Agents can generate sound effects, ambience and instrumental music with the new `generate_audio` tool, in Code and Architect modes. It uses your ChatGPT/Codex sign-in (OpenAI API keys are not supported), asks before generating, and saves a WAV of up to 180 seconds plus OpenAI's matching `.dat` file to your workspace. OpenAI may keep the clip and its description in your private Sound history. Each clip is submitted once. If you stop the agent or the wait runs out, it can fetch the clip later by task ID instead of generating another. If OpenAI refuses your existing login, run **AgentLink: Re-sign In / Replace ChatGPT/Codex Account** once.

## 1.144.0

- VS Code development builds can now send feedback from every project to Assistant automatically. Run **AgentLink: Configure Assistant Feedback Forwarding** and choose **Send reports from every project**. Before, reports from other projects stayed in the sidebar until you picked them one by one. The same privacy filter applies, and the project a report came from is not sent.

## 1.143.0

- VS Code development builds now show Assistant’s decisions and pull requests beside forwarded feedback. Reports clear automatically when the pull request merges or closes, even if the task has moved out of Published or is deleted after Assistant records the outcome. Reports filed after a pull request closed stay for review, even when Assistant learns about the closure later. Declined and already covered reports also stay visible. Assistant refreshes the Inbox when closing a pull request clears unread activity.

## 1.142.1

- fix(assistant): stop factory tasks waiting for approvals

## 1.142.0

- Set `"oauthForceDcr": true` on an MCP server to sign in with Dynamic Client Registration when the server advertises client metadata support but rejects AgentLink's client URL without redirecting back.
- `apply_diff`, `write_file`, and `find_and_replace` with an explicit path now skip formatters and other save participants by default outside all open workspace folders. If a save changes more lines than the reviewed edit, you can restore the approved text even below the previous 10× warning threshold. Save verification now uses the editor’s encoding so correctly saved non-UTF-8 text is not mistaken for a conflicting edit.

## 1.141.0

- feat(assistant): build bug and performance findings without asking

## 1.140.2

- fix(assistant): keep triaging feedback while its pull requests are open

## 1.140.1

- AgentLink no longer asks you to approve a mistyped path to one of its own temporary output files. When an agent miscopied the random temp folder name, you got an outside-workspace approval for a file that did not exist. The agent now gets a "file not found" error straight away, with the correct path when the output exists.

## 1.140.0

- feat(assistant): build code review findings within limits of their own

## 1.139.3

- Pressing Stop just as an Ask Agent approval appears no longer causes an unhandled error in the background helper.

## 1.139.2

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#55)

## 1.139.1

- build(deps-dev): bump jsdom from 30.1.3 to 31.3.0 (#48)
- build(deps): bump tar from 7.5.22 to 8.1.8 (#49)
- refactor: remove unused private class members

## 1.139.0

- Feedback sent from a development build to Assistant now includes what happened, the suggested change and the AgentLink version. File paths, addresses and other private-looking words are replaced with `[removed]`, and raw tool inputs and results stay on your machine. Before, one file name in a report was enough to drop its whole description, so automatic triage often saw only the impact line. **Configure Assistant Feedback Forwarding** can also send earlier reports you pick, including ones from other projects, without creating duplicates. In Assistant's improvement backlog you can reopen a decision with a reason, and automatic triage then checks that feedback again. Forwarding now uses a plain HTTP address on your local network instead of HTTPS certificates. Update Assistant before AgentLink: older servers reject the longer reports.
- The command tool now allows `git revert --no-commit` and `git revert -n`, including grouped short flags, which were wrongly refused as potentially opening an editor even though they do not create a commit. Revert recovery commands `--abort` and `--quit` are also no longer wrongly refused.
- Local telemetry now records how long the Guardian takes to review each MCP call and network connection, and whether the optional TypeSafe Jev first pass ran beforehand. Previously only Jev's time was recorded, so you could not tell whether it saved time or just added a delay. Run `npm run telemetry:sessions` in the AgentLink repository to see both, with an estimate of the time saved or added. Request contents are never recorded, and approval decisions are unchanged.

## 1.138.1

- When Claude through Meridian writes a tool call with invalid arguments, AgentLink now retries the response once automatically. The broken call never runs. Previously the turn stopped with "Reached maximum number of turns (1)" and you had to click **Retry**, and background agents failed. If the retry fails too, the error now says what went wrong. This needs a Meridian version that labels these errors.
- The optional TypeSafe Jev first pass no longer receives earlier tool calls and tool output when it reviews MCP calls and network connections, matching its command reviews. Previously, secret-looking text in recent tool output meant Jev was skipped and you waited for the full Guardian. Jev is told that this context was withheld, and is still skipped when your own messages or the exact request look like they contain a secret. The Guardian's evidence, the confidence threshold and the fallback are unchanged.
- The optional TypeSafe Jev first pass now sees as much of your earlier instructions and answers when it reviews MCP calls and network connections as it does for commands. Previously, one long question and answer (over 2,000 characters) was left out of its evidence, so Jev was skipped and you waited for the full Guardian. The Guardian's own evidence, the confidence threshold and the fallback are unchanged, and Jev is still skipped when any of your input is missing.

## 1.138.0

- Local telemetry now shows what the optional TypeSafe Jev first pass did with each MCP and network approval: approved, not confident, skipped or failed, with the model, a fixed reason and the time taken. Previously, only its approvals left a trace, so you could not tell whether Jev had been tried before the Guardian took over. Run `npm run telemetry:sessions` in the AgentLink repository to see the summary. Request contents are never recorded, and approval decisions are unchanged.
- The optional TypeSafe Jev reviewer now defaults to `jev-1.16.0` instead of `jev-1.14.0`, which TypeSafe plans to retire. In our replay of 118 labelled commands, it approved more routine commands without waiting for the Guardian, and none that should have been blocked. If you set `agentlink.guardian.typeSafeShadow.model` yourself, your choice is unchanged.
- Approve for Me no longer throws away a Guardian decision because its explanation is too long. Explanations over 500 characters are now shortened and the decision stands. Previously the Guardian retried up to five times, then asked you with "Command reviewer returned an invalid response", even when it had approved the command.

## 1.137.1

- fix(assistant): close the gaps the first factory trial exposed

## 1.137.0

- Each chat tab now keeps its own unsent message, including attached files and pasted images. Switching tabs shows that tab's draft. Previously one draft followed you from tab to tab.
- Partly completed question cards now keep your answers, notes, attachments and current step when you switch chat tabs. Previously, switching away before submitting could discard them.

## 1.136.2

- Development builds can retry feedback with a trusted standalone Node executable when VS Code cannot verify an Assistant CA’s name constraints. Certificate verification stays enabled.

## 1.136.1

- Feedback forwarding now tells you why delivery is pending, such as a certificate failure or HTTP status, without displaying credentials or report contents.

## 1.136.0

- feat(assistant): mark all project chats read from the sidebar

## 1.135.0

- Assistant's Tasks panel now has an improvement backlog for filtered feedback and suggestions from a selected scheduled job. Review the evidence, record a decision and explicitly approve one AgentLink coding task per candidate. Publishing stays manual.

## 1.134.0

- VS Code development builds can opt a trusted local folder into forwarding redacted feedback summaries to the Assistant Inbox. Feedback saves locally first, retries offline submissions and uses a separate submit-only token. Repeated deliveries produce one Inbox entry.

## 1.133.0

- The bundled Node and workspace hosts support opt-in per-session snapshots that keep approvals and turn ownership with each chat. Existing hosts keep their shared snapshot by default.

## 1.132.0

- Clicking any part of a URL that wraps across terminal rows now opens the full address instead of just the first row.
- Workspace hosts can report session storage usage and set a per-project byte limit. The default remains 16 MiB.

## 1.131.1

- Session storage limits now retain their specific error codes instead of appearing as a revision conflict when saving a turn or a generic failure when starting a scheduled job.

## 1.131.0

- Collapse the browser chat composer without losing your draft. On narrow screens, tapping the main area closes the sidebar. The gateway also transfers less data and saves only changed Ask Agent sessions.
- Editing one MCP server no longer restarts unrelated healthy connections in idle project hubs across VS Code windows.
- ChatGPT/Codex web searches now use your country and timezone, worked out locally from your computer's timezone, so searches like "weather this weekend" return local results instead of US ones. Nothing is looked up online, and nothing is sent when the country can't be worked out. Fields you set in `agentlink.webAccess.approximateLocation` take priority. Turn it off with `agentlink.webAccess.detectApproximateLocation`.

## 1.130.2

- When the Codex `web_fetch` reader reports a query-string or API URL as not accessible, the error now explains that this reader serves previously crawled pages rather than fetching live, and points straight to an MCP page reader. Previously the generic message left agents retrying or re-encoding the URL.
- ChatGPT/Codex `web_search` with extra `queries` now shows results for every query. Previously the first query's results filled every slot, so a search for two topics could return nothing about the second.
- `web_fetch` again passes URLs to the Codex page reader as written. The percent-encoding added in 1.129.0 did not fix the `not_accessible` failures on query-string API URLs. The reader only serves pages it has already crawled, so for those URLs use an MCP page reader.

## 1.130.1

- build: move to Node 24
- build(deps): bump unpdf from 1.9.1 to 3.1.0 (#34)

## 1.130.0

- ChatGPT/Codex web tools now make more of the provider API: `web_search` can run up to four extra `queries` in one call, each result shows a result id that `web_fetch` can open directly, searches can use your approximate location from the new `agentlink.webAccess.approximateLocation` setting, and searches on a Codex model include a short slice of the conversation to improve ranking. All web calls in a chat now share one provider request instead of starting a new one each time.

## 1.129.2

- build(deps-dev): bump node-pty from 1.2.0-beta.15 to 1.2.0-beta.19 (#31)

## 1.129.1

- build(deps-dev): bump electron from 44.7.0 to 45.6.0 (#33)

## 1.129.0

- `execute_command` no longer rejects a read-only `sed -n` pipeline as `sed -i` because a later command in the pipe has a flag such as `swiftc -swift-version`. Sandboxed `swiftc` typechecks that fail because Swift's macro plugins cannot start their own nested sandbox, and Terraform runs whose provider plugin cannot bind its Unix socket, now return the reviewed native retry option instead of only cascaded compiler or plugin errors.
- `web_fetch` now percent-encodes characters such as `[`, `]`, `{` and `}` in a URL's path, query and fragment before opening it. Previously URLs like `?game_versions=["26.3"]` failed as not accessible with the Codex page reader.

## 1.128.0

- `Notification` lifecycle hooks now receive an `open_url` link. Opening it focuses the chat that raised the notification and its pending approval or question, even when that chat is in a different VS Code window, so a notification can take you straight back to the right session.
- Adds a `Notification` lifecycle hook so a local script can alert you when AgentLink needs you: `permission_prompt` when an approval is waiting, `elicitation_dialog` when a question is waiting, and `idle_prompt` when a chat has truly stopped (not while Auto Continue is still continuing, and never after you press Stop), with the final task status included. It uses the Claude Code-compatible event shape in `hooks.json`, so you can drive desktop alerts, lights or a webhook without anything device-specific in AgentLink.

## 1.127.1

- Fixes Ask Agent keeping your text and attachments in the composer after the first message of a new chat was sent. A live update could briefly report no current chat until that first message was saved, and the composer read that as switching chats, so it kept the draft even though the message had gone through. The live view now keeps a new chat in place, and a chat that briefly disappears and comes back no longer stops the composer from clearing.

## 1.127.0

- Speed up browser gateway startup and page loads by starting mDNS advertisement after the helper server is ready, avoiding full transcript serialization during `/api/instance-status` polling, and returning workspace tab summaries directly in the instance list instead of fetching every window's full snapshot on each poll.

## 1.126.0

- Automatic code and plan reviews now run at the same model tier as the foreground model, on the opposite provider when one is available. An Opus 5.5 session is now reviewed by GPT-6.3 Astra, and a GPT-6.3 Astra session by a deep-reasoning Claude model. Previously reviews ran one tier lower, so Opus 5.5 work was reviewed by GPT-6.2 Sol. An explicit `modelTier`, `model` or `agentlink.background.reviewTarget` still takes precedence.

## 1.125.0

- Use **AgentLink: Manage MCP Skills** to choose skills from connected MCP servers for a trusted workspace. Chat loads instructions and supporting text on demand and checks that the files still match the version you approved.

## 1.124.0

- Review and import MCP servers from a project's `.mcp.json` or Copilot's global configuration with **AgentLink: Review and Import MCP Servers**. In VS Code 1.145 and later, compare file snapshots from AgentLink checkpoints in Explorer's Timeline without restoring the workspace.

## 1.123.2

- The shared MCP client now lets hosts skip OAuth setup for servers that support direct connections but not OAuth. Existing hosts keep their default behavior.

## 1.123.1

- `/review` now explicitly asks the agent to submit GitHub approvals, comments or change requests for relevant PRs, including those found through Linear, Slack or a mixed brief. Previously Guardian could interpret the launch prompt as requesting only a report. Include `report only` to keep findings in chat.

## 1.123.0

- `spawn_background_agent` now rejects a delegation before it starts when its message explicitly asks for something the background agent would not be able to do, such as `gh pr list`, `gh api` or `git fetch` from a read-only agent, or an MCP server that the agent's mode or profile cannot reach. The rejection names each item and suggests how to proceed. Previously the agent started anyway, every one of those calls was refused, and the coordinator only found out from a partial result.
- Global AgentLink instructions can now live in `~/.agentlink/AGENTS.md`, the standard filename. It takes priority over `~/.agentlink/CLAUDE.md`, which is still read when `AGENTS.md` is missing or empty, so existing setups keep working. Approved global instruction proposals edit whichever of the two is loaded and create `~/.agentlink/AGENTS.md` when neither exists. Previously AgentLink read and wrote only `~/.agentlink/CLAUDE.md`.
- When format-on-save or another save participant rewrites far more of a file than the reviewed edit, the edit result now includes `approved_proposal_file`, and `write_file` accepts it as `restore_file` to put back exactly the approved text in one reviewed step, saved without save participants. Previously only hashes of the approved text were returned, so undoing a large unintended reformat meant rebuilding the whole file by hand.

## 1.122.0

- Sandboxed commands now flag possible Git HTTPS-to-SSH rewrites instead of suggesting the same HTTPS retry. On macOS, completed commands also explain blocked Node uptime queries and Gradle native cache locks, including in background output.
- `/review` in VS Code now accepts a Linear issue, project or other web link on its own. The reviewer can check linked PRs together against the requirements. A GitHub PR URL still checks out the PR head.
- New scheduled fleet workflows can wake the creating chat with each result so the agent can follow up or stop recurring checks. Where fleet scheduling is available, set `wakeOnResult: false` to keep runs unattended.

## 1.121.0

- Workspace agents can now request local listener binding without public network access for sandboxed tests. Command guidance also covers macOS UDP binds and explains how to pass inline files to scripts that need shell expansions.

## 1.120.1

- Saving MCP settings in a VS Code workspace no longer starts a second round of connections when the file watcher has already applied the save. Explicit refresh still reconnects.
- `execute_command` now lets `node --test` discover tests without a file list instead of rejecting it as an interactive Node session.
- When a sandboxed `xcodebuild` reports missing Swift macros and a malformed plugin response, AgentLink explains the possible sandbox conflict and offers a reviewed retry without changing compiler flags.

## 1.120.0

- Fixed direct file edits sometimes reporting a save failure even though the approved content was written to disk. If VS Code's clean editor still shows the pre-edit text, AgentLink verifies the disk write and warns that the editor has not reloaded yet. Unsaved or conflicting editor changes still surface as errors.
- `execute_command` now warns about shell syntax that conflicts with inline files before the agent runs a command and shows how to pass files to an inline script instead.
- Repeated startup and file notifications no longer restart a VS Code workspace's MCP connections when the effective configuration hasn't changed. Explicit refresh still reconnects.
- `/review` now accepts free-form instructions, so you can ask for related PRs to be reviewed together. A GitHub PR URL on its own still checks out that PR's head.

## 1.119.0

- Ask Agent now clears sent text and attachments when the live transcript or queue confirms delivery, even if the send response stalls.
- Native background reviewers and read-only researchers in VS Code sessions can now fetch metadata and diffs for GitHub pull requests explicitly named in your request and in their assignment under Approve for Me. Normal command approval rules still apply. Turn off `agentlink.background.githubPrReads` to keep remote PR reads with the foreground coordinator.
- In VS Code-backed chats, `find_mcp_tools` now reports a stale connection instead of listing a named server's old tools after its configuration changes. `/mcp-refresh` warns when a project fails to reload.

## 1.118.1

- `git merge --ff-only <ref>` now requests review before launch when the sandbox protects Git metadata. `call_mcp_tool` now reports a disconnected server’s connection error instead of saying the tool was not found.

## 1.118.0

- Native background runs in VS Code sessions can now continue on another signed-in provider when a usage limit blocks a response, including reviews with a configured target. Set `agentlink.background.preferredFallbacks` to choose substitutes before same-tier routing, or turn off `agentlink.background.usageFallback` to prevent automatic switching to a potentially metered provider.
- GPT-6.3 Astra replaces GPT-6.2 Astra in the first-party model list and takes over saved GPT-6.2 Astra selections. GPT-6.2 Sol remains available. Since GPT-6.3 Astra does not support Ultrafast, sessions with that speed selected run at Standard.

## 1.117.0

- GPT-6.3 Astra is available through ChatGPT/Codex sign-in and OpenAI API keys, with Fast mode where eligible. AgentLink prefers it for deep-reasoning Codex tasks. Your default model and saved selections stay the same.

## 1.116.0

- MCP servers can now opt into modes that have no MCP access. Add `"modes": ["review"]` (or any mode slug) to a server in `mcp.json`, and that server's tools, discovery, resources and prompts become available in those modes, while other servers stay blocked. Normal MCP approval rules still apply. Before, MCP access was all or nothing per mode, so Review and Ask could not use any MCP server.

## 1.115.0

- The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.

## 1.114.0

- The sidebar's **Codebase Index** section now shows how much disk space the current window's index uses, updated after each indexing run or **Free Up Space**. **AgentLink: Manage Index Storage** > **Compact and prune** now also removes the duplicate embedding copies that indexes built by older versions still carry. Before, only the open workspace's index was slimmed, so other workspaces stayed at their full size until they were opened again.

## 1.113.0

- The codebase index now skips files marked `linguist-generated` in `.gitattributes`. Generated code (API clients, SQL bindings, protobuf output) can make up a large share of a repository and was bloating indexes and crowding search results. Skipped files are still found by exact-text search. Set `agentlink.indexGeneratedFiles` to `true` to index them again.

## 1.112.5

- Codebase indexes take far less disk space. Each chunk's embedding was stored twice, once as a vector and again as text, and every maintenance pass rewrote the whole index while keeping old copies for an hour, so a large repository's index could reach tens of gigabytes (one reached 120 GB). Embeddings are now stored once, existing indexes are slimmed in place on their next maintenance pass, old copies are kept for 10 minutes, and small incremental updates no longer trigger a full rewrite. "Free up space" now reports the space actually freed on disk. Before, it often showed 0 B.

## 1.112.4

- More context-window rejections now trigger the automatic condense-and-retry instead of failing the turn. AgentLink now recognises llama.cpp ("exceeds the available context size"), LM Studio ("greater than the context length") and Gemini OpenAI-compatible ("exceeds the maximum number of tokens") errors, the `context_length_exceeded` error code, and these messages in any letter case. Before, those errors ended the turn even though condensing could have fixed them. Rate-limit and `max_tokens` output-limit errors are unaffected.

## 1.112.3

- Steering an ACP-backed background agent now fails with a clear explanation instead of appearing to succeed. Before, `steer_background_agent` reported the message as accepted, but ACP agents run a single prompt per process and never received it. ACP agents now report `canSteer: false` in their status, and the Agent Fleet steering control follows that. To change direction, wait for the result or kill the agent and start a replacement.

## 1.112.2

- Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
- Codebase indexing no longer fails with "Staged chunk materialization verification failed" on files that contain very long lines of emoji or other characters outside the Basic Multilingual Plane. Previously, splitting such a line could cut a character in half, the stored text no longer matched what was written, and every following index run reported the same error without publishing that file or the rest of its batch.
- Editing skills, instruction files or MCP servers no longer forces open chats to resend their whole conversation when the rebuilt system prompt hasn't actually changed. Before, every file-watcher event (an editor save can fire several) rebuilt every chat's prompt and reset its provider state, which made Codex sessions resend the full history on their next request. Bursts of skill and instruction file events are now grouped into one rebuild, and the output log records what triggered each rebuild and how many prompts changed.
- Semantic search now retries indexed chunks that are missing embeddings on its own, after 2, 8 and then 32 minutes, and stops when a retry embeds nothing new. Previously, chunks whose embedding requests failed (for example from rate limits or network errors) stayed unembedded until you clicked **Embed Missing Chunks**.
- Context condensing now sends the conversation to the summarising model as one quoted, labelled transcript instead of replaying it as real chat turns. Before, tool output reached the summariser as if the user had said it, so text planted in a file or web page could pose as a user instruction while the checkpoint was being written.

## 1.112.1

- Context condensing now produces a checkpoint with fixed sections (objective, user directives, important details, work state, next steps and relevant files) and frames it as historical context that later messages override. Re-condensing merges the previous checkpoint with an explicit rule so unfinished work isn't silently dropped. Before, a "User Corrections" section written by the summarising model was copied into a standing system reminder, so text planted in a tool result could survive a condense as a permanent instruction.

## 1.112.0

- The README, the website and the bundled documentation now lead with installing AgentLink from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlink.agentlink) (`code --install-extension agentlink.agentlink`), which picks the right build for your extension host and keeps it updated. The GitHub install script and manual VSIX download remain documented as alternatives.
- **AgentLink: Manage Index Storage** can now remove every orphaned index in one step. When some caches belong to workspace folders that no longer exist, the list starts with **Remove N orphaned indexes** and marks those caches **workspace folder missing**. Before, each one had to be selected and removed separately.
- An MCP server whose sign-in never returns to AgentLink (for example, when the authorization server shows an error page) now shows **connecting** with "Waiting for browser sign-in. Reauthenticate to start again." in the MCP Manager, and **Reauthenticate** starts a fresh sign-in. Before, the server looked like it had never started for up to 10 minutes, and both its Connect button and **Reauthenticate** silently did nothing.
- MCP sign-in now works on authorization servers that have turned off Dynamic Client Registration, such as Speakeasy-hosted MCP servers. When a server supports Client ID Metadata Documents, VS Code, Desktop and the CLI identify AgentLink with `https://reefbarman.github.io/agentlink/oauth-client.json` instead of registering a new client. Servers without that support still register as before. Desktop and the CLI now use one fixed sign-in callback address and match each callback to its sign-in by its OAuth state, so the published document can list it. A Desktop or CLI client registered by an earlier version is replaced at the next browser sign-in.
- The **Codebase Index** sidebar now offers **Embed Missing Chunks** (also **AgentLink: Embed Missing Codebase Index Chunks**) when some indexed code has no embedding. It keeps the index and re-embeds only the files with missing vectors, plus any changed files. Before, the only fix was **Rebuild to Embed**, which wiped the index and re-embedded the whole workspace.
- Codebase indexing now stops sending embedding requests as soon as OpenAI rejects the API key, the key cannot use the embedding model, or the account can't be billed (no quota left or billing not active), and the **Semantic search** section of the sidebar shows the API's error with **Set API Key** and **Open Output**. Before, every batch was still sent (and quota errors were retried), the run finished with nothing embedded, and the only clue was an error count pointing at the output channel. **Embed Missing Chunks** also no longer replaces a file's existing embeddings when the run could not add more.
- Ask Agent in AgentLink Desktop and the browser now shows the model's reasoning as **Thinking** blocks, like VS Code chat. Before, reasoning was dropped, so completed thinking and tool runs never folded into **Activity** groups either. Reasoning is display-only and is not sent back to the model.
- Ask Agent can now ask for **read-only commands** in a folder (`request_folder_access` with `access: "read_commands"`). Commands there can read but cannot change anything inside the folder, so a folder holding several Git repositories, such as `~/workspace`, can be audited with `git status` and `git log`. Before, asking for commands in such a folder failed with `commands_grant_contains_repositories`, because the sandbox only protects Git metadata at the top of a granted folder. File edits and running outside the sandbox are refused in a read-only folder, and the command card says **Read-only folder**.
- **Reauthenticate** and **Reconnect** on an MCP server no longer wait behind automatic connection attempts to the same server from other workspace folders. Before, a sign-in could wait over a minute for a background attempt to time out, and a background attempt still running during the sign-in could lose the new tokens, so the browser login opened a second time. Background attempts now pause, show "Waiting for a sign-in … to finish", and retry once the sign-in is done.
- One slow MCP server no longer hides every other server in its project. When a window loads or MCP config changes, AgentLink now switches to the reconnected servers after at most 5 seconds, and a slower server finishes connecting in the background. Before, the switch waited for the slowest server, so a server that took a minute to connect left the MCP Manager at **0 Connected**, and **Reconnect** or **Reauthenticate** failed with "server is not available" because they went to the previous, empty connection set.
- A message sent to Ask Agent while it is working now goes straight into the queue. Before, it was drawn in the transcript below the still-running tool, then vanished into the queue and reappeared later when the turn took it in.

## 1.111.3

- Updates the VSIX packaging tool @vscode/vsce from 4.1.0 to 4.1.1, a build-time dependency bump for the VS Code extension package.

## 1.111.2

- The chat question card is now capped at half the viewport height and scrolls internally, so a tall card no longer pushes the transcript off screen, especially on small screens.'

## 1.111.1

- The `protected_git_metadata` reviewed native retry option now says to omit `terminal_id`, `terminal_name` and `split_from`. Before, retrying a command such as `npm run preflight` with the same `terminal_name` it first ran under was rejected, because that terminal belongs to the sandbox.

## 1.111.0

- A `/btw` thread sent to the main chat now shows as a **/btw thread** card on your message instead of a `[/btw thread attached: …]` text marker. Expand it to read the side questions and answers that went with the message. Queued `/btw` messages show a compact thread chip, and editing one changes only your message while keeping the thread attached.
- `web_search` and `web_fetch` results no longer repeat each source. Citations are listed once at the top level instead of also under every activity, and ChatGPT/Codex search citations drop the snippet that is already in the result text, which makes search results roughly half the size.
- A `taskClass: "research"` background agent with no `ownedPaths` no longer fails while the parent turn can edit files. It now runs read-only, as `readonly-research` does, and the spawn result's `routingReason` says so. Explicit writable requests are still rejected.
- `generate_image` now warns when an image comes back with a transparent background that was not requested, and suggests retrying with `background: "opaque"`.
- Spawning a background agent that can only run read-only commands now returns `commandPolicy: "read-only"` and a note that scripts, builds, tests and project binaries will be refused, so the coordinator can run them itself before delegating. The standalone CLI and Assistant report the same for their read-only task classes.

## 1.110.0

- Test-only helper now refuses to run Vitest if home directory isolation is unsafe (e.g. threads pool), with no change to shipped extension or desktop behaviour.
- Deleting development feedback now permanently removes the report, its full-content file and triage history from disk (with locking and index renumbering), and purges entries older builds only hid.

## 1.109.0

- The browser gateway now reopens the last VS Code workspace and chat tab you viewed, alongside remembering whether you were in Ask Agent or VS Code. The selection stays in that browser across reloads and new visits.
- The browser gateway uses the extra screen width on iPhone for the transcript and composer, not just the background. The gateway header and VS Code History and New Chat controls stay clear of cutouts. The VS Code chat panel paints behind the home indicator without adding a separate strip below the composer, and the update check shares the toolbar rather than taking up its own row.

## 1.108.0

- Approval rules now work the same way on every file card (outside-workspace reads, writes inside and outside the workspace, and renames): one editor with **Prefix**, **Exact** and **Glob**, defaulting to a prefix on the file's folder. Switching mode swaps an untouched pattern to the full path or a glob for that folder, picking a match mode switches the rule on at Session scope (command rules too), and the pattern field wraps so long paths stay readable in a narrow panel. **All files** is still offered for writes inside the workspace; **This file only** is now **Exact**.
- Added **Allow Folder for Session** to file approval cards: one click accepts the request and trusts the file's folder for the session.
- Approve for Me asks you less often when the agent reverts a file to undo unwanted formatting. For `git checkout` and `git restore` of files, Guardian now receives the diff that would be discarded plus AgentLink's own record of whether this session edited the file, whether it was clean before that, and whether anything else changed it since. A revert that only discards the session's own edits can be approved without a prompt; files with earlier or outside changes, and directory-wide restores, still come to you.
- Fixed write approvals in the chat for files outside the workspace showing the in-workspace rule options (All files, This file only, Custom pattern) with a glob on the full path, instead of a prefix on the file's folder.

## 1.107.0

- `/btw` is now a proper side discussion. You can ask follow-up questions in the panel and it remembers the earlier side exchanges. **Send to chat** replaces **Add to conversation**: it sends your message to the main agent along with the side thread, instead of only adding the exchange to the transcript, and queues it if the agent is busy. Each `/btw` question can now use up to 25 turns and 50 tool calls (was 5 and 10), with a ten-minute deadline (was two).
- Fixed background agents that were spawned together with overlapping `ownedPaths` all being accepted, after which all but one sat idle indefinitely. The later spawns are now rejected immediately with `workspace_conflict`, the same as when they are spawned one after another.
- A background writer waiting for another agent to release workspace write access now reports `phase: "queued"` and `Waiting for workspace write access (held by agent …)` in its status, instead of looking like a stalled provider request.
- When a read-only agent's command is refused, the result now says that interpreters, scripts, builds and tests never run in a read-only session, and tells the agent to ask its coordinator for the exact command instead of reproducing the result by hand.

## 1.106.0

- Semantic search can now be turned on and off from the sidebar's **Codebase Index** section, with a review of what is sent to OpenAI, an approximate size, a choice of scope, API key setup and a rebuild. It stays off by default. **Learn More** opens a new bundled guide, and **Set Up Semantic Search** now includes the same step; before, it stored a key but never turned embeddings on.
- Context health has a new **Embeddings** section showing whether semantic search is off, missing a key, partly embedded or ready. Vector retrieval no longer shows as ready when embeddings are off or nothing is embedded.
- Fixed VS Code windows freezing or crashing with out-of-memory errors when an image-heavy chat was open while Desktop or a browser was connected. Remote views now load large images and attached result files on demand instead of receiving every image in every update, and status checks no longer re-read every attachment from disk.
- Fixed model setup staying on "Checking model setup" for up to five minutes in every window after one window crashed while reading credentials. The shared credentials queue now recovers as soon as the crashed window's helper has exited.
- Codebase index updates after small edits are much faster and write far less to disk. New text is searchable immediately, and is folded into the search index once enough has changed or during regular maintenance instead of rewriting that index after every edit.
- Fixed misleading `retrieval_store_lock_busy` and `code_index_writer_fenced` indexer messages during normal long-running work, and closed a gap where a second window on the same project could take over indexing from a window that was still working.

## 1.105.2

- An auto-approved edit no longer fails with "Edit document changed while preparing diagnostics" when VS Code reloads the file to the exact content the edit was based on during that wait (for example right after a previous edit to the same file). Real unsaved or concurrent changes still stop the edit.
- `execute_command` inline `files` now work alongside simple shell variables such as a loop counter (`$i`) or `$HOME`. Previously any `$name` anywhere in the command rejected the inline file. Braced expansions, substitutions, heredocs, and expansions touching the `$AL_FILE(name)` token are still rejected.

## 1.105.1

- Auto-approved `apply_diff` and `write_file` edits to a file that is already open and quiet no longer wait for VS Code's error list to settle before writing. That wait used to add between 0.3 and 1.5 seconds to every such edit. Back-to-back edits to the same file are also less likely to fail with "Edit document changed while preparing diagnostics".
- `npm run telemetry:tools` now shows how long each step of an auto-approved edit takes (lock wait, prepare, pre-edit diagnostics, editor catch-up, save, post-edit diagnostics) and which step was slowest, so delay tuning can be based on measurements. Timings are recorded only in local telemetry and are never shown to the model.

## 1.105.0

- Renaming or moving a project folder no longer strands its chat history. AgentLink now records each folder's location in `.agentlink/location.json` (Git-ignored) and, when a folder opens at a new path, offers to migrate sessions saved under the old one. **AgentLink: Migrate Session History from a Previous Folder** does the same on demand: it backs up the history to `.agentlink/backups/`, updates each session's project record, moves workspace-keyed history when needed, verifies the result, and restores the backup if anything fails. Previously old sessions pointed at the old path and could not be resumed.

## 1.104.0

- Read-only agents can run a TypeScript type check with bare `tsc` or `tsgo` when it passes both `--noEmit` and `--incremental false`, so nothing (including `.tsbuildinfo`) is written. Build, watch and trace modes and path-qualified compilers still need normal approval.
- Background agents, including read-only research agents, can now search and read earlier sessions in the same project with `search_workspace_sessions` and `read_workspace_session_excerpt`, so a delegated history-mining task no longer has to fall back to reading code.
- `git rm -n`/`--dry-run` is now recognised as a protected Git metadata writer, because Git takes the index lock even for a dry run. Sandboxed calls get the reviewed native retry guidance before launch instead of failing on `.git/index.lock` first.

## 1.103.0

- Go repo maps now read real import declarations, resolve packages in the nearest workspace Go module, and label exported Go symbols without implying Go has an `export` keyword.
- Native terminal failures before shell startup now distinguish a missing shell, a missing working directory, and an unresolved launch failure, with guidance to repair the host configuration before retrying.
- VSIX verification now rejects extension packages that omit the native terminal runtime for their target platform, alongside the existing check for the compose runtime.

## 1.102.3

- VS Code reference lookups return a timeout after 15 seconds instead of blocking the agent indefinitely when a language provider stalls.
- Reviewed edits now request a reread when ordinary save participants change more than line endings, even when the change fits in the returned diff.
- Metal Toolchain retry guidance for commands with inline files uses the original command template and asks for the original files, rather than pointing at deleted temporary paths.

## 1.102.2

- The browser gateway now distinguishes local `+dev` builds of the same release version. Older VS Code windows running this fix cannot restart a newer helper, and automatic startup waits for an in-progress restart before deciding which helper to use.

## 1.102.1

- Restores the original execute_command tool description wording about piped grep/head/tail being rejected and preferring output_grep, output_head, or output_tail.
- Local VSIX builds now get a unique +dev.<build-id> version suffix without changing the tracked release version, and the bundled documentation describes the local build and install workflow.

## 1.102.0

- `apply_diff` now accepts Codex `apply_patch`-style hunks (space/-/+ prefixed lines separated by bare `@@` lines, optionally wrapped in `*** Begin Patch`/`*** End Patch`), as whole input or inside a SEARCH block that has no divider. These hunks must match exactly. When a block fails because its lines kept patch prefixes, the error now includes `patch_syntax` with a converted SEARCH/REPLACE diff to retry. MAI Code 2 failed about a third of its edits by mixing these formats.
- With Approve for Me on, `execute_command` now runs piped `head`/`tail`/`grep` filters and terminal file reads (`cat`, `head`, `tail`, `grep`, `sed -n`, PDF tools) instead of rejecting them and telling the agent to use `output_*` parameters or `read_file`/`search_files`. These rejections existed so you could see full output in the terminal, which matters less when you are not approving each step. Reads still require the matching reader tool to be available to that agent, and file-write checks (`sed -i`, `tee`, redirection, inline-script writes) are unchanged.

## 1.101.1

- The todo_write tool now shows as complete immediately instead of appearing to spin until long-running sibling tool calls in the same batch finish.

## 1.101.0

- Adds a bench:compare developer task and per-request stats to the model-bench evaluation scripts; this is internal tooling that does not affect shipped products.
- write_file and apply_diff now warn, without blocking the edit, when a saved .md, .mdx or .txt file introduces new backslash-quote sequences, listing the affected line numbers.

## 1.100.0

- Restored prompt caching for GPT-6.2 Sol and GPT-6.2 Astra over ChatGPT/Codex sign-in. With separate `tools` and `instructions` fields, the backend reused only about half of the fixed prompt for these models (about 55% of input cached against about 92% for GPT-6.1 Sol), so every turn re-read the tool definitions. They now send tools and instructions at the start of the conversation, as Responses Lite does, while staying on full Responses with parallel tool calls. Hosted web search turns and API-key requests are unchanged.
- Tightened TODO guidance in the `todo_write` tool description, the full system prompt and the short reasoning prompt: skip the list for small, well-specified tasks, never send `todo_write` alone (pair it with the next real action), update only when an item finishes or the plan changes, and finish with `set_task_status` `completeTodos=true` instead of a final `todo_write`. GPT models previously spent several replies per task on TODO updates alone.
- Added a live TODO decision-point eval (`npm run eval:todos`, `mise run bench:todos`) and TODO metrics in the model bench report, including replies spent only on `todo_write`.

## 1.99.1

- GPT-6.2 Astra, GPT-6.2 Sol, GPT-6 Astra and GPT-6.1 Sol now use the full Responses API over ChatGPT/Codex sign-in instead of Responses Lite, so they can call several tools in one reply instead of one per request. Lite forces `parallel_tool_calls: false` and is now kept only for models the backend requires it for (none currently). The `ultra` preset still maps to `xhigh`, and API-key requests are unchanged.

## 1.99.0

- The routing eval harness now answers a todo-only reply with a stub result and grades the following reply, so single-call Codex models are scored fairly; it also ships the 1.97.1 dogfood version bump.

## 1.98.0

- Adds a developer-only model bench script and mise task that automates benchmark runs through VS Code chat tabs, with no change to shipped products.

## 1.97.0

- Adds Codex subscription transport and session auto-detection to the internal model benchmark and routing eval tooling; no shipped product behaviour changes.

## 1.96.0

- Adds a developer-only model bench (scripts, fixtures, mise tasks) and extra metadata and report-dir options for the routing eval; none of it ships in the product.

## 1.95.0

- GPT-6.2 Astra (`gpt-6.2-astra`) and GPT-6.2 Sol (`gpt-6.2-sol`) are now in the Codex/OpenAI model picker for both ChatGPT sign-in and API keys, at the top of the list. GPT-6 Astra and GPT-6.1 Sol stay available and the default model is unchanged, because OpenAI's launch covers Plus, Pro, Enterprise and Edu plans but not Business. With an API key both use OpenAI's documented 1.05M window, 922K input cap, 128K output, `low` through `max` reasoning (default `medium`), and Fast and Ultrafast. With ChatGPT sign-in they follow Codex's catalog: Responses Lite, the `ultra` preset, a `low` default effort and an 872K window, with GPT-6.2 Sol condensing at Codex's 500K default like GPT-6.1 Sol. Background agents now prefer GPT-6.2 Astra for deep reasoning and GPT-6.2 Sol for balanced work.

- `generate_image` now defaults to GPT-Image-2.6 Flare, and `image_model` accepts `gpt-image-2.6-flare` and `gpt-image-2.6-sunburst`. The GPT-Image-2.5 models are still available. This only changes which model runs with an OpenAI API key: on the ChatGPT/Codex login the backend serves its own image model. GPT-Image-2.6's SVG, GIF and markup options aren't available through `generate_image` yet. This applies in VS Code and Browser Ask Agent.
- `generate_image` has a new `complexity` option (`low`, `medium` or `high`) for the GPT-Image-2.6 models, which sets how much work the image model puts in. Leave it out to get the model's default. It's rejected before approval for the 2.5 models and `gpt-image-2`. It only takes effect with an OpenAI API key: on the ChatGPT/Codex login the result's warning says it had no effect.

- `generate_image` results now include `served_image_tool`: the image model, size and quality the backend reported running. On the ChatGPT/Codex login the backend replaces the request with `gpt-image-2-codex` at automatic size and quality and ignores masks, whatever `image_model`, `output_size`, `quality` or mask was asked for. The result now says so in a `warning` instead of implying the request was honoured. Those options only take effect with an OpenAI API key. Applies in VS Code and Browser Ask Agent.

- New setting `agentlink.imageGeneration.credential`. Set it to `openaiApiKey` to generate images with your OpenAI API key (billed to the key) while chat keeps using the ChatGPT/Codex login. A key saved as embeddings only works too. If no key is available, `generate_image` fails instead of falling back to the ChatGPT login. The default, `auto`, keeps today's behaviour. VS Code only for now; Browser Ask Agent still uses its shared chat credential.

- `generate_image` now rejects `input_fidelity` before approval with an OpenAI API key too, not only on the ChatGPT/Codex login. None of the GPT-Image 2.5 or 2.6 models accept it, so the call used to fail at OpenAI with `invalid_input_fidelity_model`.
- `generate_image` accepts `image_model: "gpt-image-2"` again for anyone who wants the older model. It only takes effect with an OpenAI API key, and `xhigh` or `max` quality is rejected before approval because that model stops at `high`.

- `generate_image` approval cards for `xhigh`/`max` quality or output sizes above 2560x1440 now offer **Generate for Session** too. Before, those calls only had **Generate** and asked every time. Choosing it on one of those cards approves all later image generations in that chat, costly ones included. A session approval from an ordinary card still covers only ordinary calls, so costly calls keep asking until you approve one for the session. This applies in VS Code and Browser Ask Agent.

## 1.94.1

- The command approval reviewer now sees the whole of an inline script the command runs, such as `python3 "$AL_FILE(check.py)"` or `node $AL_FILE(stage.mjs)`, up to 64 KB. Before, only scripts given mode `755` were shown in full and everything else was cut to 40 lines, so the reviewer often refused to judge a script it could only partly see and asked you instead. Data files such as commit messages or PR bodies still show a 40-line excerpt.

- A sandboxed script that writes Git objects (for example `git hash-object -w`) and is refused now gets the same `protected_git_metadata` reviewed native retry option as Git lock-file denials. Before, Git's error named no path, so the denial wasn't recognised.

## 1.94.0

- A sandboxed foreground command that reaches its `timeout` and keeps running in the background now keeps its managed network access. Before, every later connection was refused, so a watcher such as `gh pr checks --watch` failed with `Forbidden` right after the handoff. Closing the terminal or the command ending still cuts access off.

- `close_terminals` now documents that `names` also takes terminal IDs, and the inactive-terminal warning from `execute_command` points the agent at the IDs it lists. Use IDs to close one idle terminal when several share a name, such as the pooled `AgentLink` terminals, without closing a busy one.

- `list_mcp_resources` and `list_mcp_prompts` take an optional `server` to list one server's entries instead of every connected server's. This applies in VS Code, Browser Ask Agent, the CLI and the Assistant.

- Stdio servers in `mcp.json` can set `cwd`. A relative path resolves against the folder that holds the config's `.agentlink`, `.claude` or `.agents` directory (the project root for project configs), so `"args": ["scripts/server.sh"]` with `"cwd": "."` works no matter where VS Code was started. `~` expands to your home folder. Import JSON no longer drops it, and saving the server from the MCP Manager keeps it. Without `cwd`, servers start where they always did.

## 1.93.0

- CLI and Assistant background agents now recheck elapsed-time deadlines before stopping. A timer notification arriving one clock tick early is rescheduled instead of prematurely reporting `budget_exhausted`; the configured limits and hard-limit multipliers are unchanged.

- Desktop and Browser Ask Agent no longer label pending messages as **Remote**. Sends now acknowledge acceptance without waiting for the agent to finish, retry stalled delivery with the same message ID, and keep an unconfirmed draft available for a safe retry instead of leaving the composer waiting indefinitely. Healthy long-running turns are not cancelled or restarted.

- Image-heavy chats use less temporary memory: Codex reuses full-history translations, oversized WebSocket continuation snapshots are rejected before serializing their image data, and tool-result accounting no longer builds arrays of individual characters. VS Code chat panes receive background-agent images and documents only while viewing that agent's full transcript, and release their copy when it is closed. Reopening loads the latest history. Saved images and model-visible context are unchanged. This reduces extension-host out-of-memory risk, including when several background agents work with images, but does not cap total image-history memory.

- `get_terminal_output` now returns the `protected_git_metadata` reviewed native retry guidance when a sandboxed background command (such as `npm run preflight`) fails on a write inside `.git`. Before, only foreground `execute_command` results carried it, so agents had to recognise the denial themselves.

- `respond_to_background_question` accepts `"Yes"`/`"No"` (any case) for yes/no questions instead of rejecting everything but `true`/`false`.

- `generate_image` results now flag when the image backend returns a different size or quality than requested, with `option_mismatches` and a `warning`. Before, the result echoed the requested options without saying they were not met. This applies in VS Code and Browser Ask Agent.

- Delegated background agents can use `generate_image` with edit targets, masks and reference images outside their `ownedPaths`; ownership now applies only to `output_path`, so parallel workers can share a style reference.

- `present_images` shows local images from `/tmp` on macOS and Linux, not only the per-user temporary folder.

- Background agents can now choose `reasoningEffort` explicitly, such as Opus on `medium`, independently of the model tier. Omission keeps existing defaults; unsupported levels fail instead of silently changing effort. The CLI and Assistant accept the same field, with the older `reasoning_effort` alias retained. ACP agents still control their own reasoning.

## 1.92.0

- You can now edit a past message in the current chat, not only in a fork. The pencil on your messages opens a menu: **Edit here** rewinds this chat to before the message (your files stay as they are), **Edit here and restore files** also rolls files back to that message's checkpoint (VS Code only), and **Edit in new fork** keeps the old behaviour. Each option puts the message text and attached files back in the composer. Before, rewinding the chat always reverted files, only worked where a checkpoint existed, and dropped attachments. Works in VS Code chat and browser workspace tabs.

## 1.91.1

- The chat activity shelf now releases temporary growth when switching tabs or when its content shrinks, instead of staying oversized.
- The chat activity shelf now measures its chrome directly so it can shrink back after growing for taller content.

## 1.91.0

- Background agent status is easier to act on when a worker seems stuck. `get_background_status` now shows:
  - The real running tool when several run in parallel. Before, the first one to finish cleared the name and input, so a stuck tool showed as `Running…` with nothing to inspect.
  - The command an `execute_command` is running, with likely secrets redacted, plus `currentToolTerminalId` and `currentToolCommandId` for `get_terminal_output`.
  - Approval waits. A tool waiting on an approval card or a human answer now shows `phase: "awaiting_approval"` and a `pendingApprovals` list instead of `executing_tool`.
  - Neutral labels such as `Running watch_mcp_resource` instead of "Running tests" guessed from earlier narration.

  `get_background_result` waits that expire now include `streamingPreview`, `currentToolInput` and `pendingApprovals`. A worker that stops with `blocked` but hit no permission denial, policy block or user rejection, and asked the user nothing, now ends with `terminalReason: "technical_blocker"`, so the coordinator can take over the work instead of being told to stop and ask the user.

## 1.90.0

- **Generate for Session** is back on `generate_image` approval cards for edits, masks and most image options. Before, setting any option such as quality, size, format, an edit image or a mask hid the button, which became common once ChatGPT/Codex login supported those options. A session approval now covers those calls too. Calls using `xhigh`/`max` quality or output sizes above 2560x1440 still ask each time, because they cost much more. This applies in VS Code and Browser Ask Agent.
- Masked `generate_image` edits now come back at the edit target's exact size, with the pixels outside the mask unchanged. Before, the provider's own size was returned (for example 1254x1254 for a 512x512 tile) and the whole image was re-rendered, so colours outside the mask drifted. AgentLink now resizes PNG results to the target, restores the original pixels wherever the mask is opaque, and blends the seam. Results report `provider_size` and `mask_composite`. Set `mask_composite: false` to get the raw provider output. JPEG and WebP output is returned unchanged.

## 1.89.0

- After a session is condensed or resumed, the reattached **Resume Anchor** and **Pending Tasks** no longer list background agents' questions or approval requests as your latest message or the task to continue. Before, an already-answered question was replayed as pending work, so the agent called `respond_to_background_question` again and got `background_question_not_found_or_already_answered`. Only your own messages are used now. This also applies to sessions saved before the fix. A question that is still waiting stays visible on its **Agent communication** card and in the background agent's status.

## 1.88.0

- `find_and_replace` globs no longer edit files ignored by `.gitignore`. Before, a glob such as `compiler/**/*.py` could change ignored build or snapshot copies while missing the tracked sources it was meant for. Ignored matches are now skipped and counted in `ignored_files_skipped`, a glob whose matches are all ignored returns `glob_matched_only_ignored_files`, and `include_ignored: true` restores the old behaviour. The 500-file limit now applies after ignored files are removed. In the standalone CLI and Assistant, a glob over the file limit is now refused instead of silently editing only the first 500 files.
- `generate_image` now supports masked edits and the advanced image controls (`output_size`, `quality`, `background`, `output_format`, `output_compression`, `action`, edit targets and `mask_image_*`) when signed in with ChatGPT/Codex OAuth. Before, these failed before generation with "Codex OAuth support is not yet verified". They were checked against the live ChatGPT backend. `input_fidelity` still needs an OpenAI API key because the backend rejects it.

## 1.87.2

- Git commands that write to the repository now get the "run natively" guidance before they start more often, instead of failing in the sandbox on `.git/index.lock`. Any steps after the first Git write are accepted, so chains such as `git add … && git commit -m … && npm run preflight` or `git commit … && git show -s --format=fuller HEAD` are recognised, and `git pull --ff-only`/`--rebase`/`--no-edit` counts as a Git write. Steps before the first write still have to be recognised read-only checks. When a script such as `npm run preflight` is denied a write inside `.git` (for example a Node `EPERM`), the result now includes the same `protected_git_metadata` recovery.
- Background `research` tasks spawned from Code mode with non-empty `ownedPaths` now start in Code mode instead of Ask, so they can save results to the paths they were given. This matches the existing `debug` behaviour. An explicit `mode` or `permissionProfile: "review-only"` still wins, research without `ownedPaths` stays in Ask, and `readonly-research` is unchanged.
- The browser remote view now shows **Agent communication** cards, matching VS Code. Before, a background agent's question or approval request appeared there as a plain user message, with the foreground's `respond_to_background_question` reply shown as a separate tool call. The card now appears, shows the answers, and replaces the reply tool call once it is accepted. The browser also shows the "Continued from …" handoff chip on user messages and the **Message** and **Routing reason** sections when you expand a background agent card. Both the browser gateway helper and the VS Code window need this version.

## 1.87.1

- Auto-approved edits no longer trigger VS Code's "file is newer" Compare/Overwrite save dialog, open editor tabs, or leave unsaved buffers that need a human-approved `save_editor`. These happened when VS Code's hidden copy of a file had not yet reloaded a newer disk version (written by a formatter, Git, another agent, or an earlier exact edit) and AgentLink saved through it. Ordinary saves now wait briefly for that copy to match disk and otherwise write straight to disk without format-on-save, reported as `commit_path: "direct_write_stale_editor"`. Exact saves always write straight to disk when the copy has no unsaved changes, including exact `find_and_replace`. A failed save that conflicts with a newer file is reverted instead of retried. `find_and_replace` refuses to match against an out-of-date copy. The AgentLink output channel now logs these decisions, and tool telemetry records the commit path and auto-recovery outcome.

## 1.87.0

- Browser remote views of VS Code are more reliable. The browser no longer stays behind VS Code after an update it cannot apply: it discards its cached copy and rebuilds from a fresh snapshot. Chat tabs VS Code is not focused on refresh while they are working or waiting for input. Each tab shows only its own approval and question cards, so another session's card no longer appears in the tab you are viewing. Questions asked in an unfocused tab, background questions across tab switches, and approvals hidden behind a newer one are no longer lost. A window listed with no tabs now loads them from a one-off snapshot. A new **Resync with VS Code** header button forces recovery for the selected window.

## 1.86.4

- Desktop now lists VS Code chat tabs in its sidebar, grouped by window, using the same tab list as the browser gateway. Select, create, and close tabs there instead of using the horizontal strip above the chat. Older gateways keep the strip until updated.

## 1.86.3

- Review-mode PR publication now repairs a missing PR observation with a separate, normally approved `gh pr view` prerequisite before one retry, only when the foreground task scope is valid. Clear continuations preserve the exact PR scope, while ambiguous/replaced requests, report-only turns, compound or filtered evidence, and all existing approval, receipts and content safeguards retain their limits. This applies to built-in foreground Review with Approve for Me, including its browser remote view through the same VS Code host.

## 1.86.2

- Auto Continue now recovers turns that stop without `set_task_status`, asking the agent to resume remaining in-scope work or explicitly mark the full request complete. The existing turn limit, no-progress guard, queued-message priority, Stop and error safeguards still apply in VS Code and its browser remote view.

## 1.86.1

- Inline approvals now clear their cards and VS Code status-bar alerts when the owning session run is cancelled outside the chat's Stop button, preventing stale “Tool approval required” indicators.

## 1.86.0

- Request info in VS Code and its browser remote view now distinguishes selected Fast/Ultrafast, the tier sent on the final attempt, and the provider-reported tier. Summaries show confirmed premium usage, unconfirmed requests or Standard fallback without treating the composer selection as proof.
- Auto-approved `write_file` and `apply_diff` edits no longer open editor tabs. Ordinary saves still run format-on-save. Exact saves of an unmodified open copy write straight to disk, which avoids a race where parallel exact saves could save the wrong active editor. When VS Code reports a failed save of a buffer that holds only the auto-approved edit, AgentLink checks for a late save, retries once, then reverts that buffer to disk, reported as `auto_recovery`. This removes the human-approved `save_editor` step that could stall Approve for Me sessions.

## 1.85.0

- Agents can discover configured models with `list_models`, searching display names and returning exact local model/provider IDs, declared capabilities and authentication readiness for explicit background selection. Results omit credentials and endpoint details and do not claim upstream entitlement or quota.

## 1.84.0

- Codex/OpenAI Responses requests now log a fixed allowlist of public client-identity and protocol headers in the VS Code agent output and Desktop/browser Ask Agent helper log. Diagnostics exclude credentials, account/session identifiers, routing state and request bodies, and do not change request identity or telemetry.

## 1.83.6

- Native Agent terminals receiving nonempty manual input now leave the automatic unnamed-command pool. A prepared unnamed command also refuses dispatch if input arrives before launch, preserving the unfinished input and terminal instead of appending an unrelated command to it.
- Global skill updates/removals now find the unique existing source in the supported `.agentlink`, `.agents`, and `.claude` skill folders in VS Code and projectless Browser Ask Agent. Compatible aliases are treated as one physical source; genuine ambiguity, out-of-root targets, and source drift during review fail safely. New skills keep their existing default destination, and normal human approval remains required.

## 1.83.5

- Save without Formatting now checks completion after awaited editor restoration, avoiding a false save failure when the save finishes during cleanup. Exact-preservation edits still require matching approved disk content and reject transformed saves.
- Background activity no longer labels negated findings or ordinary file discovery as “Issue found”. Native research and general text tasks without a completed final status now retain opening narration as incomplete output instead of reporting success.
- In VS Code-backed context reads, an explicit line offset now limits the symbol outline to intersecting or enclosing symbols and relevant children. Reads without an offset retain the whole-file overview; symbol limits and `include_symbols: false` remain unchanged.

## 1.83.4

- Approved MCP resource watches no longer stop after three delivery batches, throttle idle wakes by count, or impose a four-round/twelve-tool wake-turn budget. Updates from any subscribed MCP server use normal agent execution and the session's existing Auto Continue setting in VS Code workspace chat and its browser remote view. Exact-resource consent, ordinary approvals, manual pause/Stop, read throttling and payload bounds remain; revoked or unsubmitted updates cannot continue an old task. Approved notifications can cause sustained work and token use until paused or revoked.

## 1.83.3

- VS Code's `find_and_replace` now rejects globs matching more than 500 candidate files before reading files or proposing edits, with guidance to narrow the glob. Previously it silently searched only the first 500 files, which could produce incomplete edits or a false `no_matches` result.
- An MCP tool call rejected because its connection's configuration is stale now marks that exact connection as an error and publishes the diagnostic. Subsequent discovery stops advertising its tools, resources and prompts as usable. Configuration and approval checks remain unchanged, and a replacement connection is not invalidated by an older call.

## 1.83.2

- Browser resource-watch controls no longer stay disabled throughout a Send once agent turn. The action finishes after approval/read/queueing, allowing Pause and Stop watching while the agent is working or waiting for an answer. Later delivery-turn failures are reported through the normal session error UI, without automatic retries or broader watch permission.

## 1.83.1

- Send once now clears a Notify-only watch's pending indicator after successful context admission (or an empty successful read), without marking server mail read. Newer notifications, failed/denied reads and snapshots not yet admitted keep their notice, preventing stale badges without dropping concurrent updates. The host publishes the corrected state to both VS Code and browser remote chat.

## 1.83.0

- Pending MCP resource updates now have a persistent, clickable indicator on the Chat Activity Shelf in VS Code and the browser remote view. It stays visible when watches are hidden or the Shelf is collapsed, without reopening the panel automatically. Clicking reveals watch controls only; Notify only still never reads/delivers content or wakes the agent. Pending approval/input cards retain focus and take precedence over opening watches.

## 1.82.3

- Incoming MCP resource updates now use an expandable tool-style block with a mail icon, chevron, server label and structured source/content details. Content remains plain, untrusted external text. Idle wakes publish preparation activity immediately and show a live indicator before model output, instead of leaving a static update row or reactivating the previous final answer. VS Code and browser workspace chat share the behaviour.

## 1.82.2

- Resource-watch controls now appear only after consent and stay hidden while an approval card is open, so a new watch cannot push its own approval out of view or take keyboard focus before the decision.

## 1.82.1

- Adding a new MCP resource watch now reopens its panel and reveals the Chat Activity Shelf, even after dismissal. Routine notifications and status changes keep a dismissed panel closed. The behaviour is shared by VS Code and the browser remote view.

## 1.82.0

- Resource watches now use a compact, themed panel with visible action buttons and a close control. Closing hides the panel without pausing watches or changing permissions; `/mcp-watches` reopens it locally in VS Code and the browser remote view, without starting an agent turn.

## 1.81.0

- MCP resource updates can now notify, deliver content to, or wake an idle VS Code workspace chat after an explicit session-scoped **MCP resource watch** approval. `watch_mcp_resource` and `unwatch_mcp_resource` use standard subscriptions on both MCP protocol versions, with exact-resource read permission, bounded automatic turns, rate/loop limits and revocation controls in the Chat Activity Shelf. Automatic reads never start sign-in or server-input UI. Updates keep distinct untrusted MCP provenance in the transcript and cannot become user instructions or canonical user requests during condensation. The browser remote view shares the same approval, Shelf and transcript behaviour; tool and prompt approvals do not grant notification or wake permission.

## 1.80.1

- MCP prompt argument completions now refresh when you move the cursor into an earlier argument of a pasted command. Suggestions use a labelled, keyboard-accessible popup with the argument description and required/optional guidance, replacing the unstyled inline buttons in VS Code and the browser. Up/Down navigates, Tab or Enter selects without submitting, and Escape closes the popup; selecting a recipient preserves the question text.

## 1.80.0

- User-selected MCP prompts now render as compact, expandable **MCP prompt** cards in VS Code and the browser remote view, labelled with the server and prompt name. The transcript no longer shows raw `<mcp_prompt>` tags or the model-facing provenance paragraph; your own surrounding text remains visible, and Copy gives the readable text. The stored message and model context keep the original provenance and approval boundaries unchanged.

- Fixes MCP prompt commands missing from slash-picker search results in VS Code and the browser remote view. The picker now includes an **MCP Prompts** group, so typing a prefix such as `/age` finds `agent-comms` prompts instead of requiring the complete command to be pasted.

- Connected MCP servers' prompts now appear as `/<server>:<prompt>` slash commands in VS Code workspace chat and its browser remote view. Arguments support positional values, quoted text and `name=value`, with server suggestions through `completion/complete`. Before server-written prompt text reaches the agent, a shared approval card shows it and offers one-time approval or prompt-only session/project/global rules. Prompt rules do not approve tools, notifications or idle wake. Switching chats cancels a pending prompt admission. Prompt fetches and completions also carry host session context to servers that opt in.

- **Auto Continue** now sends up to 25 continue prompts before stopping, up from 10, and the limit is configurable with the new `agentlink.autoContinueMaxTurns` setting (0 for unlimited, or any positive integer). The count still restarts each time you turn Auto Continue on, and it still stops earlier when a turn changes nothing, waits for you, is blocked or errors. Changing the setting applies to chats that already have Auto Continue on from their next continue.

- Fixes the Ask Agent queue in Desktop and the browser. A message sent while Ask Agent was working showed in the queue only briefly, then disappeared, so you could not edit, remove or send it straight away, even though it still sent when the turn ended. The **Interject at next break** arrow in the composer, and the interject toggle on queued messages, were missing too. Both came from the live-update path (the helper data plane, on by default), which never published Ask Agent queue changes and had no way to say interjection was available. Queued messages now stay visible with all their controls, and interjection works as it does in VS Code. Browser pages negotiate the per-message interject state with the new `queue-interjection-v1` data-plane feature, so older helpers are unaffected.

## 1.79.1

- Fixes AgentLink using out-of-date capabilities for an MCP server on protocol version 2026-07-28 that was updated in place. AgentLink remembers each server's protocol check for 7 days, and that memory included the capabilities the server had at the time, so a server that started offering something new (change notifications, or the `dev.agentlink/session-context` extension) was treated as not offering it until the week was up or its command or URL changed. AgentLink now asks the live server for its capabilities once per connection (one request, no extra process) and reconnects once if they changed.

## 1.79.0

- MCP servers can now ask AgentLink which chat a tool call comes from. AgentLink offers a `dev.agentlink/session-context` extension in its MCP client capabilities, and a server that also advertises it receives the session's ID, a short label such as `tab-2` (or `tab-2/bg-1a2b3c4d` for a background agent) and, for background agents, the parent session ID in each VS Code tool call's `_meta`. Before, a server could only tell callers apart by a name the model typed in, which it could mistype or reuse. AgentLink sets the values, not the model, but they are still client-declared and not authentication. Servers that do not advertise the extension receive nothing.

## 1.78.1

- Condense operations now log the session, trigger and finished-turn state, and aborted condenses are logged, making stray post-turn compactions easier to diagnose.

## 1.78.0

- In VS Code, each chat's agent now knows which tab it is in. Its system prompt ends with one line naming the chat tab number and a short session ID (for example "You are AgentLink chat tab 2 (session `1a2b3c4d`)"), and background agents name the tab they were started from. Before, an agent had no way to refer to its own tab, so you had to tell it which one it was. The line is set by AgentLink rather than chosen by the model, is added from the first turn after the chat is in a tab, and sits at the end of the prompt so prompt caching is unaffected. `/environment` shows it in VS Code and the browser view.

## 1.77.0

- The agent no longer ends a turn with a "Waiting for input" card when it can ask you directly. In VS Code, browser chat, Ask Agent and the CLI, `set_task_status` now offers only `completed`, `blocked` and `cancelled`, and the guidance tells the agent to use an `ask_user` card instead, which shows the options and its recommended answer. A waiting card had no next-step button and left you to type a reply from scratch. If the agent still tries to wait, the call is rejected with that guidance and the turn carries on. The Assistant, which has no question card, keeps `waiting_for_user`. Older waiting cards in saved chats still display.

## 1.76.0

- MCP requests for input (forms and links to open) now appear as a card in the Chat Activity Shelf in VS Code and the browser view, instead of a pop-up over the chat. The card adds a separate **Decline** action next to **Cancel**, so a server can tell "I won't provide this" apart from "dismissed"; before, VS Code forms could only submit or cancel. Fields the server did not title get readable labels (`favouriteColour` becomes "Favourite colour") and optional fields are marked. After you answer, the tool row shows what the server asked and whether you submitted, declined or cancelled, and expanding it lists your answers. The model does not see this record. Progress without a total no longer shows the count twice ("11 step 11 of 20"): the server's message is shown alone.
- Fixes MCP servers on protocol version 2026-07-28 never getting a link (URL) prompt shown. That version's link requests have no `elicitationId`, which AgentLink treated as malformed and silently declined, so the server saw "declined" without you being asked.

## 1.75.0

- AgentLink now connects to MCP servers that use protocol version 2026-07-28, in VS Code, Desktop and the CLI. Before, it only spoke the 2025-era protocol, so a server that supports nothing older could not connect. AgentLink now asks each server which versions it supports and uses 2026-07-28 when offered, otherwise the 2025-era handshake, and remembers the answer for 7 days so the check runs once per server (VS Code remembers it across reloads, Desktop and the CLI until they exit). For a `stdio` server the check briefly starts a second copy of the server. A new per-server `protocol` setting in `mcp.json` (`"auto"`, `"legacy"` or `"2026-07-28"`) skips or forces the check, and saving the server from the MCP Manager keeps it. On 2026-07-28 connections, AgentLink reopens the change-notification stream if it drops and refreshes the affected tool, resource and prompt lists, and answers a server's requests for input (forms and links) through the same prompts as before, for at most 10 rounds per call.

## 1.74.1

- AgentLink's MCP client now runs on version 2 of the official MCP TypeScript SDK (`@modelcontextprotocol/client` and `@modelcontextprotocol/core` 2.4.0) in VS Code, Desktop, the CLI and the Assistant. Connections still negotiate the same protocol versions as before, so servers, tools and saved sign-ins keep working without signing in again. MCP sign-in is stricter in two ways the new SDK enforces: AgentLink now passes the authorization server's `iss` from the sign-in callback so a response from a different server is rejected (RFC 9207), and token endpoints must use HTTPS unless they are on `localhost`. Each sign-in also remembers which authorization server it started with and checks it on the callback.

## 1.74.0

- MCP tool calls now show the server's live progress under the tool row while they run, in VS Code and the browser view. Before, AgentLink received `notifications/progress` but only used it to keep long calls from timing out, so a slow indexing or sync call looked stuck. The row shows a bar and percentage when the server reports a total (otherwise the raw count) and the server's latest message, which is trimmed to 500 characters and rendered as plain text. Updates are coalesced so a chatty server cannot flood the chat, the model never sees them, and they clear when the call finishes. Browser pages negotiate this with the new `transcript-tool-progress-v1` data-plane feature, so older pages are unaffected.

## 1.73.1

- Updates 18 minor and patch dependencies (MCP SDK, openai, undici, unpdf, preact, react, keyring, electron-builder and others) across all shipped components.

## 1.73.0

- In VS Code, Auto Continue messages now tell the model they were sent automatically by AgentLink, not typed by you. Before, a continue prompt arrived as an ordinary user message, so a next step the agent had written for itself came back sounding like your instruction, and the default continuation said "user-approved scope", which agents echoed as "what you approved". The model now receives the prompt inside an `<auto-continue-notice>` explaining that Auto Continue lets it keep working within your original request but does not approve new scope or risky actions, and that a proposed next step is its own earlier plan to revise if the evidence disagrees. The hidden continuation sent for unfinished todos is labelled the same way. The default continuation no longer mentions approval, and agents are told to write `continuePrompt` as a neutral next step. The transcript still shows only the prompt.

## 1.72.0

- The CLI's and Assistant's system prompts now include the VS Code agent's background agent guidance (when to delegate, how to supervise and collect results, and the self-review and parallel-lane sections of each mode), for sessions that can start background agents. It leaves out image handoff and explicit mode routing, which their `spawn_background_agent` doesn't take. VS Code's prompt is unchanged.
- Background reviews no longer hide a finding the reviewer only stated in prose behind "Review found no issues." When a `review_findings` result has no findings, the result now also shows the reviewer's own words from outside the envelope (up to 2,000 characters), and reviewers are told every issue they identify must be a finding. A new optional `limitations` list reports checks the reviewer could not run, such as a command blocked by policy, under **Not verified**, and changes the heading to say some checks did not run.
- `execute_command` now offers protected Git guidance before launch for commit and fetch workflows that include common read-only checks, instead of launching them in the sandbox and failing on `.git/index.lock` or `.git/FETCH_HEAD`. It recognises `git config user.email` and other single-key config reads, `git rev-parse`, `git rev-list --count`, `git branch --show-current`, `git remote get-url`, and `git log`/`git show` with `--format`, `--date`, `--since` or `--author` and revisions before options. Signature placeholders such as `%G?` and `--show-signature`, which run GPG, are still excluded.

## 1.71.0

- The CLI and Assistant now take VS Code's `taskClass`, `modelTier` and `budget` when starting a background agent. A review task class (`review_code`, `review_plan`) or research class runs a read-only child (in Review or Ask mode where modes exist) that runs only commands VS Code's read-only check clears and refuses the rest, and a review owes `review_findings` unless told otherwise. `modelTier` uses the Assistant's new `cheap`, `balanced` and `deep_reasoning` model roles, falling back to the parent's model (reported as `fallbackUsed`), and a review uses the `review` role. An explicit budget stops the child as `budget_exhausted` at VS Code's 1.5× (reviews) or 3× its API-turn or elapsed-time limit; other limits are reported as not enforced. Status and Assistant agent cards report the task class, tier, usage and budget.

## 1.70.0

- The CLI and Assistant now take VS Code's `reviewScope` and `expectedResult` when starting a background agent. A review scope (working tree, files, commit range or explicit diff) is checked against the project before the child starts and handed over in VS Code's review brief. A child owing a `review_findings`, `patch` or `verification` result returns it through VS Code's background `set_task_status`, which refuses a malformed envelope with VS Code's diagnostics so the child can fix it; a child that ends without the envelope finishes as `incomplete_expected_result` with VS Code's explanation instead of passing its text off as the result. Assistant agent cards carry the validated result.

## 1.69.0

- Attaching a document to a chat on an OpenAI-compatible model (such as Claude through Meridian) no longer fails every request with "OpenAI-compatible Chat Completions does not support document input". Text, Markdown, CSV and JSON documents are now sent as text. PDFs are sent as standard `file` inputs when the model sets the new `supportsDocuments` option, and are otherwise replaced by a short note to the model, so one attachment can no longer break the rest of the chat. PDFs returned by tools follow the same rule. Model discovery fills in `supportsDocuments` (and `supportsImages`) from Meridian's `capabilities` and OpenRouter's input modalities, and the configuration wizard has a matching **PDF document input** option.
- Background reviews (`expectedResult: "review_findings"`) can now report what they checked. The result envelope accepts an optional `checked` list of short coverage notes with `file:line` evidence, and the reviewer is asked to fill it in, including areas that were fine. Clean reviews previously returned only "Review found no issues.", so a thorough review looked the same as a shallow one. Up to 40 notes of 600 characters each are kept and shown under **Checked** in the result text and in the VS Code and browser result cards.
- Background commands on the managed network no longer get `Forbidden` for every request after they start. Each tool call's cancel signal fires when the call returns, which for a background command is right after launch, and network review treated that as a cancellation, so even destinations already allowed by a rule were rejected (for example `gh run watch` in the background). Review now follows the command's own lifetime and the session; cancelling a call while it is still running still rejects pending network approvals.
- An edit that failed after AgentLink wrote its proposal into a file's editor buffer no longer blocks the next edit with `dirty_document_conflict`. When the dirty buffer still exactly matches that earlier proposal and disk is unchanged, the next `write_file` or `apply_diff` replaces it (`recovered_dirty_buffer: "buffer_replaced_failed_proposal"`). Buffers with any other unsaved changes are still preserved.
- `read_file` can read bounded windows of very large text files. Above 32 MB the content view streams just the requested lines instead of loading the whole file, and the context view, which cannot open files over VS Code's 50 MB limit, now returns `file_too_large_for_context_view` with the matching content-view `next_read` instead of a raw VS Code error.
- `execute_command` now offers protected Git guidance before launch for more commit workflows, instead of launching them in the sandbox and failing on `.git/index.lock`. It recognises a `printf … | shasum -a 256 -c` (or `sha256sum -c`) checksum guard before a commit, `git commit --only -- <paths>`, `git commit -F` with a message file passed as an inline file, `git diff --diff-filter=…`, and `git log -1` or `-n N`.
- Turning on **Auto Continue** for a chat whose last turn already finished with a completed status now continues it straight away. Since Auto Continue moved into VS Code it only acted when a turn ended, so turning it on after the turn had finished (for example after a reload) left the toggle on with nothing happening. If the continue prompt cannot be sent, Auto Continue now pauses and shows why instead of staying on silently. Each continue decision is logged to the AgentLink Agent output channel, and a chat opened in an editor tab now shows the chat's current Auto Continue state.
- Fixed an extension host out-of-memory crash shortly after the first message in a workspace with large past sessions. Indexing past sessions for search built each chunk's search text by joining all source metadata, including the whole serialized session, before trimming it, and the trimmed text kept that copy alive for every chunk in the batch. On one workspace this pushed the heap from about 1 GB to 3.4 GB; it now peaks at about 1 GB. The crash also stopped the index from being saved, so it repeated on every restart.
- Indexing past sessions for search uses much less memory. Listing what was already indexed loaded every row of every index table, including all chunks and full snapshot copies, and re-validated each session's stored chunks; it now reads only the sources table and stored revisions. Chunk search text no longer repeats each session's serialized payload, which also keeps it out of search matches and shrinks the index on disk. The background backfill now starts 30 seconds after the first message instead of during it, and saves right after a large transcript so a crash or restart does not reread it.
- When a background agent fails and is not retryable (`agentRetryable: false`), `get_background_result` now includes `recovery`. It explains that `retrySafe` only means a rerun would not repeat side effects, not that a retry is allowed, and for a blocked or refused run it says no agent-side recovery is available and the user should review the agent's transcript.
- New `agentlink.diagnostics.heapProfiling` setting (off by default) for diagnosing extension host out-of-memory crashes. When on, AgentLink samples heap allocations and writes a heap profile plus a top-allocators summary to `~/.agentlink/diagnostics` each time heap use first passes 35%, 60% and 85% of the limit.
- `write_file` accepts an optional `expected_content_hash`, which is the SHA-256 of the content the rewrite was based on (read_file's context-view `working_set.content_hash` or a previous edit's `post_edit_content_hash`). It is checked inside the write lock before review. If another agent or the user changed the file in the meantime, nothing is written and the result returns `content_hash_mismatch` with both hashes, so the change can be merged instead of silently overwritten.
- A background review that stops early (blocked, interrupted or cancelled) no longer opens with "Review found no issues." when it returned no findings. Its partial result now says the review did not complete and is not a clean result, or how many issues were found before it stopped.
- When a `compose` result is too large, `recovery.children` now lists child calls in the order the script made them, with a zero-based `call_index` and a short input summary. Previously a fast failure in a `toolAllSettled` batch was listed first and looked like the first call had failed.
- `npm run telemetry:context` now streams the context-usage log instead of reading it as one string, so it no longer fails with "Cannot create a string longer than 0x1fffffe8 characters" once the log passes about 512 MB.

## 1.68.27

- set_task_status now rejects continuation fields with waiting_for_user, failed calls no longer end the turn or show as final-status cards, legacy waiting cards hide next-step actions, and prompts steer the agent to finish safe work before waiting.

## 1.68.26

- Messages queued or interjected from the browser on a VS Code chat no longer disappear. When the browser showed a chat tab that VS Code wasn't focused on, sending while it worked was rejected and the queued message silently vanished. Messages queued on the focused tab were also lost when VS Code switched tabs before the turn ended. Browser-queued messages are now kept per chat, shown in that chat's queue, can be interjected, steered or paused, and send when that chat's turn ends.
- **Auto Continue** is now one per-chat setting shared by VS Code and the browser. Previously each surface had its own toggle (so a chat with Auto Continue on in VS Code showed it off in the browser) and its own continue loop. VS Code now runs Auto Continue for each chat and sends the continue prompt itself, whichever surface is showing the chat, with the same limits: 10 continues, stopping when a turn changes nothing, waits for you, is blocked or errors. Queued messages run first and a turn you stop isn't continued.
- `waiting_for_user` now means no approved, in-scope work can continue without actual user input or permission. Auto Continue finishes remaining safe in-scope work first; waiting status cannot include continuation fields, and legacy waiting cards hide next-step actions. VS Code Auto Continue can continue `completed` turns with its no-progress and 10-turn guard; the Assistant still stops on every final status.
- Approving from the browser no longer silently fails after a VS Code window restarts its browser connection. When the window's event loop was busy, a health check could time out and restart the window's local gateway server. Stopping that server waited for every open connection to finish, but connection timeouts are turned off, so the stop never finished. The port was already closed, yet the window stayed registered under it while live updates kept arriving through the relay. The browser showed approval cards, but every **Run** returned a 502 and the card came straight back. Stopping now drops open connections so the restart completes. If a browser decision still fails, the reason now appears above the approval card, including in the embedded VS Code view, which hides the header status.
- Codex `web_fetch` page-access failures now include a bounded cause (`cache_miss`, `not_accessible` or `fetch_failed`) when the provider reports one, and no longer suggest repeating a read the provider cannot reach. Background agents are pointed to the coordinator for the content instead.
- Read-only `dyld_info` usage now works with bare `dyld_info`, which is how macOS prints its options. `-help` is still accepted but only produces an unknown-option error. On macOS, read-only `dyld_info -disassemble`/`-uuid` can also inspect Apple system images under `/System/Library` and `/usr/lib`, such as GPU driver bundles, including images that exist only in the dyld shared cache. Other external paths, and `xxd` on system files, remain blocked.
- Read-only `dyld_info` also accepts the static metadata flags `-platform`, `-segments`, `-dependents`, `-inits`, `-exports`, `-imports` and `-function_starts`, and the `xcrun dyld_info ...` form (without `xcrun` options such as `-sdk` or `-run`). Options that take operands, such as `-section`, stay blocked.
- `execute_command` no longer rejects a multi-line quoted argument, such as a `python3 -c '...'` program containing `<<` (a bit shift), as an unterminated shell heredoc. Quotes now carry across lines when looking for heredocs, and `$'...'` strings are recognised. Real unterminated heredocs are still rejected.
- `get_background_status` now shows what a background agent's running tool is doing and whether a steer is still waiting. It adds a bounded one-line `currentToolInput` (path, regex, query, url and similar identifying fields, never file contents or commands) with `currentToolStartedAt` and `currentToolElapsedMs`, plus `pendingSteering` and `steeringQueuedAt` while an accepted steer has not yet reached the agent at a tool boundary.
- Sandboxed commands whose output contains NUL or other control bytes, such as a compiler quoting a line of a binary file, no longer fail with `sandbox_helper_failed` (`protocol_validation`: "Sandbox helper emitted an invalid event frame") and lose their exit status. Command output may now contain any character, and the helper's message size limit now allows for JSON escaping of a full output chunk. Control and launch messages keep their strict checks, and malformed helper messages still stop the command.
- A sandboxed `xcrun metal` that reports a "missing Metal Toolchain" now returns `sandbox_metal_toolchain_lookup` retry guidance instead of looking like a failed install. The sandbox blocks the MobileAsset lookup that locates the toolchain; the guidance shows how to run it by its full path inside the sandbox, or offers a reviewed native retry.
- When only your own `output_tail`, `output_head`, `output_grep` or `output_offset` filter shortens command output, `execute_command` and `get_terminal_output` now return a neutral `output_note` and keep `output_file`, instead of a "truncated, do not re-run" warning.
- `output_grep`, `output_head` and `output_offset` filters now run on command output as it streams, so a large command (such as a full `dyld_info -disassemble`) still returns its early matches after raw output exceeds the capture limit. Results flag `output_filter_source: "streamed"` and still report how much raw output was lost.

- Read-only sessions that try a networked command such as `gh`, `curl`, `wget` or `git fetch` now get recovery guidance telling background agents to ask the coordinator (or report a blocked status) for the exact remote data they need, such as PR head/base SHAs, the diff or CI status, instead of retrying through other network transports. The read-only network policy is unchanged.
- MCP reconnects now stop after five repeated connect-then-crash attempts instead of resetting the retry budget on every brief connection. VS Code also rechecks current server configuration before reconnecting, so removed, disabled or changed definitions cannot restart from stale queued work.
- Command failures now identify mismatched terminal environment keys, safe shell-startup categories and the sandbox preparation phase without exposing environment values or raw host errors. Targeted native terminals can re-enter the requested working directory. Human overrides retain the completed automatic review's bounded risk and rationale.
- Read-only agents can inspect bounded workspace binary ranges with `xxd` and use static `dyld_info -disassemble`/`-uuid` inspection. External files, secret paths, output files, reverse mode and arbitrary scripts remain blocked.
- Native web fetch results now label model-generated content separately from provider page output. Neither is advertised as a verified exact-source copy, and generated text includes explicit source-audit fallback guidance.
- Failed or interrupted native background tasks preserve bounded earlier visible findings and completed-tool references instead of returning only the final provider error. Partial evidence remains marked unsuccessful. Native steering also makes clear that progress questions do not replace or finish the original assignment; explicit stop and wrap-up requests remain authoritative.
- Failed file saves no longer claim that format-on-save reverted the proposed edit merely because the disk stayed unchanged. Dirty-editor recovery and successful-save transformation reporting are preserved.
- Browser Ask Agent no longer produces repeated product-update polling 404s when no update service is available. Ordinary polling returns an empty status; explicit missing targets and manual checks remain errors.
- Codex lifecycle and active-reasoning events now count as provider progress. Silent reasoning has a bounded longer timeout, and no-progress watchdog failures are not retried from scratch repeatedly.

- Final status cards now show continuation text only when the agent supplies a custom prompt, hiding the built-in default prompt while keeping its **Continue** button. Continuation buttons sit at the bottom-left below any custom prompt in VS Code and browser chat, and still fill the composer rather than sending immediately.
- Final status cards now show distinct result content below the summary instead of hiding it in tool input. Text results render as Markdown; review findings, patch files and verification status, screenshot paths and logs have readable layouts. Identical summary/result text appears once. The full continuation prompt is visible in a **Next step** section beside its button, which still puts the prompt into the composer for review rather than sending it. VS Code and browser chat use the same card layout.
- Final status cards no longer appear empty when a background agent sends its response in `set_task_status.result.text` without a separate `summary`. The text now supplies the visible summary for every status, including blocked outcomes, while an explicit non-blank summary still takes precedence and the structured result is preserved.
- Opening, reloading or closing a VS Code window no longer makes every other AgentLink window reconnect all of its MCP servers. Each window records itself in the shared Agent Plugins registry, which bumps its revision, and every other window treated that as a plugin change and rebuilt its MCP connections. That restarted every stdio server each time. With a dozen windows open, a reload restarted `npx mcp-remote` servers over and over, and each fresh copy without a saved login opened another browser tab. Windows now refresh plugin skills, hooks and MCP only when installed plugins actually change.
- The codebase index no longer balloons during long indexing runs, and the sidebar's **Codebase Index** section has a **Free Up Space** button. Indexing used to clean up old database history only when a run started or finished, so a first index of a large repository, which can run for hours as one job, kept every intermediate version. Indexing home-assistant-core (about 30,000 files) left about 2 GB of index data and about 43 GB of history, and saves slowed until the run stalled. Indexing now repeats that cleanup about every 30 minutes during a run, and cleanup failures appear in the AgentLink log and index status. **Free Up Space** runs the same cleanup on demand for the current workspace without re-reading or re-embedding files, then reports how much space was reclaimed. **AgentLink: Manage Index Storage** is still the way to clean up indexes for workspaces open in other windows.
- Codex retry warnings now say why the response is being retried. Every retry used to show `Response interrupted. Retrying over WebSocket.`, even when Codex had returned `503 server_is_overloaded`, so provider overloads looked like a local connection fault. The warning now names the cause (overloaded, rate limit, server error, timeout, connection or stream interruption), the HTTP status when known, the retry number, the scheduled delay and the next transport, for example `Codex is overloaded (503). Retry 2 of 11 in 1.1s over WebSocket.`, and keeps the cause when it switches to HTTP. Retry limits, backoff, HTTP fallback and cancellation are unchanged. The overload hint no longer says the agent retries until the provider recovers, since retries stop at the limit.
- `/worktree` and `/review` in a multi-root workspace now create a worktree for every Git repository in the window, all on the same branch, and open the new window with all of them. It used to create a worktree for the current session's repository only and open just that folder, so the other projects were missing. AgentLink now writes `<name>.code-workspace` next to the primary worktree, lists the primary repository first (so the child agent starts there), maps folders inside a repository to the same subfolder of its worktree, and carries over the source workspace file's settings, tasks, launch configurations and extension recommendations. Other repositories branch from their own `HEAD` (or reuse the branch if it already exists), and `/review` fetches the pull request into the primary repository only. Folders outside Git stay pointed at the original folder and the approval card lists them as shared. If any repository fails, worktrees and branches created by that launch are removed again. Single-folder windows are unchanged.
- `load_skill` now activates a skill the session hasn't picked up yet. It used to accept only skills discovered for the session's own workspace folder, so a skill added by a `git pull` before the catalog refreshed, or one in a second open workspace folder that its own `AGENTS.md` told the agent to load, failed with `skill_not_in_catalog` even though the agent could read the file. Now a `SKILL.md` in any open workspace folder or a global skill folder (such as `~/.agents/skills`) loads from its current bytes, with the same frontmatter validation, disabled-skill settings and `allowed-tools` restrictions. Invalid frontmatter now returns `invalid_skill` with the actual problem instead of a missing-catalog error. Skills elsewhere still need the catalog, and a skill already active in this turn keeps its restrictions until your next message.
- Background agents are no longer cut short by automatic budgets. Reviews used to get tier-based limits (for example 100 tool calls, 50 model turns and 30 minutes) with `[fleet budget]` messages at 80% and 100% telling the agent to wrap up, and were stopped at 1.5× that, which often produced shallow results on work that just needed more time. Now no background agent gets an automatic time, token or work-unit budget, and nothing tells it to finish because of resource use. The foreground agent judges progress instead: when `get_background_status` isn't enough, it steers the child with a brief progress question, and the child says what it has established, what remains and whether the approach is still worth pursuing, then keeps working until the foreground redirects it, asks for its best result or stops it. An explicit `budget` still works when you ask for a limit, but only stops the run at its hard boundary and never sends wrap-up messages; `warningThresholdRatio` is now ignored.
- `find_and_replace` in regex mode now refuses a replacement containing `${1}` (or any `${digits}`) before proposing an edit. That spelling is how JavaScript and .NET write a capture, but here it was inserted literally, so a replacement like `${1}0.64$2` quietly swapped the captured text for `${1}` on every match. The error says to use `$1` for the capture, or `$${1}` for the literal text, which still works. This applies in VS Code, the CLI and the Assistant; regex-off replacements are unchanged.
- The agent now starts a todo list in its first response for any task that takes more than one quick step, including investigations, debugging and "I've noticed X" questions. Only single-step answers, such as one file read or one command, skip it. The compact reasoning prompt profile (used by Codex frontier models and any model configured with `promptProfile: "reasoning"`) previously only said to keep an existing list up to date, so todo use fell to under 3% of requests on those models. The `todo_write` description and both prompt profiles now give the same trigger.
- Sandboxed commands now run in projects whose agent folders link to each other, such as Home Assistant's `.agents/skills -> ../.claude/skills`. The sandbox used to refuse any symlinked `skills`, `rules` or `commands` entry, so every sandboxed command in the window failed before starting with an unexplained `sandbox_preparation_failed`. A link that resolves into the same workspace folder's `.agentlink`, `.agents`, `.claude` or `.codex` is now followed and the files it points to are protected. A link anywhere else is still refused, now as `sandbox_structural_protection` naming the link, as are a broken link, a symlinked or non-folder agent folder, and a symlinked `.agentlink` runtime folder.
- The CLI and Assistant start background agents with VS Code's `ownedPaths` and `forbiddenPaths`. A child writes only inside its owned paths and never inside forbidden ones, and is told its paths in VS Code's ownership handoff; a child without owned paths is read-only, as before. It now reads the whole project unless `read_paths` narrows it, so `read_paths` and `write_paths` are optional. The CLI can run up to 4 children at once (was 2); the Assistant stays at 2.
- The CLI and Assistant now supervise background agents with VS Code's `get_background_status`, `get_background_result`, `steer_background_agent` and `kill_background_agent`, sharing their descriptions, inputs and results with VS Code. A child is named by `sessionId` (the older `child_session_id` still works), `get_background_result` can wait for any or all of several children at once, a finished child's result is its final text or VS Code's failure JSON, and status reports VS Code's phase, result state, steer/kill controls and timings plus the child's task and scopes. A message you send while the parent waits is still taken at its next turn boundary rather than ending the wait. `spawn_background_agent` keeps its CLI inputs for now and returns `sessionId`.
- The CLI's model can now propose mode changes, as in VS Code. `switch_mode` shows a **Switch to "MODE" mode** card with its reason, where you Allow or Reject and can type a message for the agent. An `ask_user` question can map answers to modes with `modeSwitch`; those answers say which mode they switch to, and choosing one switches without a second card. After a switch the footer updates and the turn carries on in the new mode with VS Code's resume message. There is no Approve for Me in the CLI, so every `switch_mode` asks, and background agents can't switch. VS Code's `switch_mode` definition, results and resume message moved to `@agentlink/core/interaction-tools`, and VS Code uses them unchanged.
- The CLI's Ask mode can now run commands, using VS Code's read-only check from the same shared code. Commands it clears, such as `git status`, `git log`, `rg --no-config x src`, `ls` or `wc`, run inside the project without asking; anything else gets an approval card even when an allow rule or earlier approval covers it, and `background` and `env` are refused. The Assistant's task reviewer chats run the commands it clears too, and still refuse everything else. VS Code's read-only check, compound-command splitter and shell lexer moved to `@agentlink/core/command-classifier` and `@agentlink/core/shell-command`, and VS Code uses them unchanged.
- The CLI, Assistant and Ask Agent scratch folder now read and stop commands with VS Code's `get_terminal_output` and `close_terminals`, replacing `get_command_output`, `list_commands` and `stop_command`. `get_terminal_output` takes the `command_id` from `execute_command`, the same output filters, `wait_seconds` to wait for a running command and `kill` to stop it, and returns VS Code's result. `close_terminals` stops every running command, or only the command IDs given in `names`, and lists what is still running. Older sessions that used the previous tools still open normally, and the CLI's `/processes`, `/output` and `/stop` work as before. Ask Agent's `execute_command` also moves to VS Code's parameters and result: `timeout` in seconds (older `timeoutMs` calls still run), the output filters, and `env` in the scratch folder (it can only add variables, and is refused in granted folders because the command card doesn't show it). A command whose output passed 128 KB also now returns the end of its output instead of the start.
- The CLI and Assistant `execute_command` now takes VS Code's parameters and returns VS Code's result. `timeout` is in seconds (calls from older sessions with `timeoutMs` still run), `env` sets variables for one command, and `output_grep`, `output_grep_context`, `output_offset`, `output_head` and `output_tail` filter the output instead of piping through `grep`, `head` or `tail`. The result has `command_id`, `exit_code`, the filtered `output` and VS Code's line counts and completeness fields; without a filter the last 200 lines are returned. In the Assistant, `env` can only add variables, never replace the proxy settings and other values the server sets. A command with an invalid `cwd` or `env` is now refused with the reason instead of failing the turn. VS Code's output filter moved to `@agentlink/core/command-output` and VS Code uses it unchanged.
- The Assistant's system prompt now starts with the VS Code agent's guidance, as the CLI's does, while keeping `You are AgentLink, a personal assistant.` and your persona after it. Chats get guidance for the tools they actually have (how to work, file edits, `todo_write`, `set_task_status`, session recall) and nothing about `ask_user` or modes, which the Assistant doesn't offer. Your own chats are no longer told they are primarily a coding assistant; coding task chats still are. The Assistant's Auto Continue note is now one short paragraph, since the shared guidance covers the todo list and final status.
- The CLI now has VS Code's agent modes. `/mode` picks Code, Architect, Ask, Debug, Review or a custom mode from the project's `modes.json`, and `/mode SLUG` switches directly. The mode is saved with the session, `/new` keeps it, and the footer shows `read-only` for modes that can't change files. As in VS Code, a tool outside the mode is refused when called, before any approval card, and the mode's instructions and rules are sent in a `<current_mode>` block with your next message (hidden from the transcript). Only you can switch modes for now, Orchestrate isn't offered, Ask mode runs no commands and Review mode can't write temporary notes. SDK hosts turn this on with `modes: { enabled: true }` on `createWorkspaceHost`; the Assistant doesn't use it yet. VS Code is unchanged.
- The CLI's system prompt now starts with the VS Code agent's guidance, for both prompt profiles, in place of its short standalone prompt. That covers how to work, how to use `ask_user`, `todo_write` and `set_task_status` (so the final card is used without being asked), file-edit rules and session recall. Only guidance for tools the session actually has is included. Mode and provider sections come later. SDK hosts opt in with `sharedPromptGuidance: true` on `createWorkspaceHost`; the Assistant keeps its own prompt for now.
- VS Code's system prompt guidance (both prompt profiles, the mode prompts and the shared Background, Compose and session-recall sections) and its built-in modes now live in `@agentlink/core/system-prompt` and `@agentlink/core/agent-modes`, so the CLI and Assistant can use them next. The guidance builders take the capabilities a surface actually has and leave out the sections for tools it doesn't offer. VS Code's prompt is unchanged, byte for byte.
- The CLI now passes messages you send while a turn runs into that turn, as VS Code and the Assistant do. The turn takes them in at its next break and answers them there, instead of running each one as a separate turn afterwards, and a message waiting when the agent sets a final status is answered before the turn ends. Messages with attachments and slash commands still run as their own turn. The footer also shows `^n continue` while a final card's continue action is available.
- The CLI and Assistant now have VS Code's `set_task_status`. It ends the turn with a final summary (skipping any later calls in the same response) unless a message you sent while the turn ran is waiting, and `completeTodos` marks the todo list done. The CLI shows the summary as a final card and `Ctrl+N` puts its continue prompt in the composer. The Assistant shows the card on the reply, also after a reload, and a final status now stops Auto Continue, as in VS Code. SDK hosts turn it on with `sessionInteractions.finalStatus`, and any host tool can end a turn by returning `endTurn`.
- The CLI's `ask_user` now matches VS Code: several questions per call with all six question types (multiple choice, multiple select, yes/no, text, scale and confirmation), per-question context, recommended answers and optional notes, answered one at a time in the control panel. It used to take a single question with three types. `modeSwitch` and answer attachments aren't supported yet. SDK hosts now pass `sessionInteractions.askQuestions`, which receives VS Code's question shapes and returns answers and notes, in place of `askQuestion`.
- The CLI and Assistant `todo_write` now matches VS Code: the same description and schema, and the same progress feedback to the model (`Updated: 1/2 complete, …` plus warnings when no item or several items are in progress, or the list needs tidying). The CLI no longer loses a session's todo list when it restarts; like VS Code, the list is rebuilt from the saved conversation.
- VS Code's `ask_user` and `set_task_status` definitions, input checks and result shapes now live in `@agentlink/core/interaction-tools`, so the standalone surfaces can use them next. VS Code behaves as before.
- `search_files` now behaves like VS Code even where packaged ripgrep isn't available, for example an Assistant deployment without `ripgrepPath` or an SDK host using `createNodeHostReadTools`. The fallback used to return a narrow `matches` list with a 100-result cap and a five-level depth limit, and it took `maxResults`. It now accepts VS Code's `output_mode`, `file_pattern`, context lines, `case_insensitive`, `multiline`, `offset` and `max_results`, and returns the same results as the ripgrep path. Matching is now case-sensitive by default, as in VS Code. Hidden files, `.git` and `node_modules` are skipped as ripgrep does; `.gitignore` files are not read.
- The CLI and Assistant `read_file` now suggest paths when a file isn't found, like VS Code: `File not found` with up to five `suggestions`, and `auto_follow_suggestion: true` reads the only suggestion directly. Suggestions only list files the session is allowed to read. VS Code's suggestion search now lives in `@agentlink/core/read-file-content` and behaves as before.
- The CLI and Assistant `read_file` content view now matches VS Code. It reads 2,000 lines by default and supports `anchor`, `anchor_regex` and `anchor_offset` with VS Code's `anchor_match` results. It returns images to the model (PNG, JPEG, GIF and WebP, with BMP and PPM converted to PNG) and extracts PDF text. It also reports VS Code's `showing`, `size`, `modified`, `git_status` and `language` fields, plus symbols and diagnostics when TypeScript/JavaScript intelligence is enabled. Text files stay capped at 1 MB, and because these hosts have no temporary file for oversized results, a window over 128,000 characters ends early with `content_truncation.next_read`. VS Code now uses the same shared anchor and windowing code (`@agentlink/core/read-file-content`) and media helpers (`@agentlink/node-host`), and its behaviour is unchanged.
- The CLI and Assistant now use VS Code's `search_files` and `apply_diff`. Search gains `output_mode` (content, files_with_matches, count), `file_pattern`, context lines, `case_insensitive` (now off by default, as in VS Code), `multiline`, and `offset`/`max_results` paging, with VS Code's result format and structured-config secret redaction. `apply_diff` gains unified hunks, whitespace/escape-tolerant matching, `block_options` occurrence and `replace_all`, `atomic`, partial results, and VS Code's recovery payloads, and `expectedContentHash` is now optional because the reviewed baseline is pinned for the write. The shared engines live in `@agentlink/core/apply-diff` and `@agentlink/core/search-files`, and VS Code uses them unchanged.
- The CLI and Assistant now have VS Code's `find_and_replace`: literal or regex replacement across a project-relative `path` or a `glob` (up to 500 files), with `$1` capture expansion, the `max_replacements` guardrail and VS Code's result payloads. One review shows every file's diff, and each file is written against the baseline you reviewed, so a file that changed in the meantime is reported as `stale_proposal` instead of being overwritten. The matching logic moved to `@agentlink/core/find-and-replace`, and VS Code uses it unchanged. The Ask Agent's `apply_diff` now advertises the same schema it already enforced: `block_options`, `atomic`, and an optional `expectedContentHash`.
- Project skill guidance now separates ignored, machine-local workflows in `.agentlink/skills/` from reusable team skills committed under `.agents/skills/`; both locations remain supported at runtime.
- Guardian now recognises Review-mode PR review posts. AgentLink lets a Review-mode session post comments and reviews on the PR you asked it to review, but three checks meant it never applied: the PR link at the end of the review prompt was read with its trailing full stop, the agent's usual `gh pr view --json headRefOid,…` read didn't count as having looked at the PR, and review bodies saved under `/tmp` were rejected. Guardian was then judging these posts against the stricter general `gh` rule and often denied them.
- GPT-6.1 Terra (`gpt-6.1-terra`) is now in the Codex/OpenAI model picker for both ChatGPT sign-in and API keys, next to GPT-6.1 Sol. It uses OpenAI's documented 1.05M context window, 128K output limit, reasoning from `none` through `max` (default `medium`) and the Fast speed tier. GPT-5.6 Terra stays available.
- The final status card now shows how long the ask took, timed by AgentLink from the previous stop (the agent stopping on its own or you pressing Stop). Interjections, questions and automatic resumes don't reset it. Shown in VS Code and browser chat.
- Past-session search (`search_workspace_sessions`) now finds results in projects with long histories. Its index commits sessions in batches instead of one at a time, which had made indexing slower as the index grew (around 20 seconds per session on a 900-session project). Indexing a search starts keeps going in the background after the search replies, and the `include_worktrees` index now fills in the background too.
- AgentLink now recovers when a crash leaves the macOS credentials queue locked. A process that died while holding it (for example in an out-of-memory crash) never released the lock, so every Codex and API-key read waited five minutes and then failed. The model list never loaded and chat stayed on "Checking model setup" until the lock file was deleted by hand. The lock is now reclaimed when it was written before the last restart, or when its owner process is gone and the helper's five-minute prompt window has passed. Live owners and owners whose prompt may still be open are still waited for.
- The agent now reaches for past-session search when you mention earlier work, including in answers to its questions. `search_workspace_sessions` is always in the tool list instead of behind `find_native_tools`, and the prompt covers mentions like "we set that up in another session".

## 1.68.5

- The compatibility system prompt used by most non-Codex models states each tool-selection, narration and shell-write rule once instead of repeating them in the base and provider sections, making the prompt shorter without changing routing (the golden-task eval passes on both prompt profiles).
- Linux VSIXs no longer ship macOS node-pty, and shared credential storage on Linux now requires Secret Service and fails with LinuxCredentialStoreUnavailableError instead of silently using the reboot-volatile kernel keyring unless linuxStore: "keyutils" is passed.
- Desktop Ask Agent on macOS gets a per-chat sandboxed scratch folder with command, file write and present_files tools, and files it presents show as inline images or downloadable chips.
- The CLI now ships Linux x64 and arm64 builds with installer and self-update support, and can use AGENTLINK_OPENAI_API_KEY, OPENAI_API_KEY or a provider's apiKeyEnv on hosts without Secret Service.
- Local glibc Linux hosts now run approved agent commands in the AgentLink terminal when the VSIX includes the node-pty prebuild, honouring the Linux terminal profile and env settings.
- The sandbox helper and @agentlink/sandbox gain a bubblewrap backend for Linux x64/arm64 with a prerequisites checker, though no AgentLink surface routes to it yet.
- VS Code on local glibc Linux now runs sandboxed agent commands under bubblewrap when the host passes the prerequisites check and attestation, otherwise falling back or blocking sandbox-only requests with a clear diagnostic.
- The Browser Ask Agent scratch-folder sandbox now works on local Linux under bubblewrap when prerequisites pass, using bash and a C.UTF-8 locale and hiding /home.
- Linux sandbox fixes found on four distros: symlinked tools are accepted, the which command is required, and Node.js 20 or later is required for the sandbox helper.
- Desktop now builds and runs on Linux x64 and arm64 as an AppImage, with Secret Service credentials, Linux window chrome and tray, and the Ask Agent sandbox under bubblewrap.
- Linux Desktop builds now also produce a deb that installs an AppArmor profile so Chromium keeps its renderer sandbox on Ubuntu 24.04, and CI builds and smoke-tests the Linux packages.
- Ask Agent can now run sandboxed commands in folders you grant for commands, each behind an approval card with Run, edit or Reject. New grants can only be added from the same computer, and workspace-host and the approval protocol gain sandbox options.
- Ask Agent commands in folders granted for commands can now be allowed, prompted or forbidden by saved rules and an Approve for Me setting, with rule rows on the approval card and management in the local access panel.
- Ask Agent commands in granted folders can request internet access with per-destination approval cards, or run unsandboxed with a this-computer-only Full terminal access approval; the sandbox launcher gains a publicNetwork option.
- The Ask Agent can now edit files in folders granted for commands using write_file with absolute paths and a new apply_diff tool, with diff approval cards and protections for instruction, Git and .env files.
- Ask Agent can now run long-running background commands (dev servers, watchers) in granted folders, with new list_commands and stop_command tools, a Background label and time limit on command cards, and edits that wait for commands that can write in the folder.}]}</br>```json is not allowed so I will
- Ask Agent can now request folder access through a new request_folder_access approval card, and the access panel becomes Manage access with a Show scratch folder in Finder action in Desktop and an improved manual grant form.
- Approving a folder for commands in Ask Agent now also lets the agent create and edit files there without a card, with a per-folder "Edit files without asking" toggle in Manage access.
- Ask Agent gains an Approve for Me toggle in the composer, tied to its granted-folder command policy, and Desktop's "File access..." menu item is renamed "Manage access...". .
- Fixes a stray empty "(No response)" assistant row appearing between batched queued user messages while a turn is still running.
- Ask Agent no longer shows a duplicate inline streaming indicator alongside the pinned status bar above the composer.
- Clicking a finished execute_command in the transcript now focuses the terminal it ran in if still open, or shows a notice if it has closed.
- Foreground agents are now prompted to recall earlier sessions via session search tools when the user refers to prior work not visible in the current conversation.
- Final status cards in VS Code now include a frozen Work summary with per-file rows and expandable read-only diffs, also served on demand to browser and Desktop remote views and exposed as new protocol types.
- Test-only change giving the LanceDB retrieval contract tests a longer timeout under load; no shipped behaviour changes.
- The Work summary card can now be collapsed to a header that still shows the file and line totals inline.
- Chat tabs now show Needs input when they own a pending question or approval, including restored questions and ones raised by background agents, and the VS Code and browser tab lists refresh when that changes.
- Ask Agent in Desktop and Browser now recovers its saved chat, model and thinking level when the first snapshot is lost, instead of staying on the placeholder model, and logs rejected snapshots and recovery attempts.
- Trims duplicated reasoning prompt rules and defers the MCP resource and prompt tools behind find_native_tools, which reduces prompt size while find_mcp_tools and call_mcp_tool stay directly available.
- Adds a developer-only live first-turn routing eval (npm run eval:routing) with golden tasks; it is not shipped to users.
- Fixes deferred MCP resource and prompt tools (list/read resources, list/get prompts) so they can actually be invoked through call_native_tool instead of being discoverable but uninvocable.
- Ask Agent now shows live activity inside the streaming reply and no longer shows the pinned status bar above the composer, avoiding duplicate indicators.
- Ask Agent keeps Approve for Me shown as on during live updates, approves an open command or edit card when it is turned on, and restyles the active composer toggle with a soft accent tint.
- Chat now offers yes/no answer cards for trailing direct questions when a live turn ends without a set_task_status marker, in both the VS Code webview and the browser projection.
- Fixes deferred MCP bridge tools like list_mcp_resources failing with invalid_resolved_native_tool when called through the pre-resolved native tool path in live sessions.
- Ask Agent dev servers now run inside the macOS sandbox with local port binding, and Approve for Me auto-approves new empty folders under ~/AgentLink; the sandbox launcher gains an additive allowLocalBinding option.</br>
- Exports the native tool schema lookup so tests can verify every deferred native tool has a matching validator; no behaviour change for users.
- Chat transcript auto-scroll now stops following only on real user scroll input, so layout shifts after sending no longer strand the view above new output.

## 1.68.4

- Ask Agent commands in granted folders on macOS can now listen on a local port, so dev servers run sandboxed instead of asking for full terminal access, and with Approve for Me on a new folder under ~/AgentLink is created without a card. The sandbox launcher gains an allowLocalBinding option.
- Linux VSIXs no longer ship macOS node-pty, and shared credential storage on Linux now requires Secret Service and fails with LinuxCredentialStoreUnavailableError instead of silently using the reboot-volatile kernel keyring unless linuxStore: "keyutils" is passed.
- Desktop Ask Agent on macOS gets a per-chat sandboxed scratch folder with command, file write and present_files tools, and files it presents show as inline images or downloadable chips.
- The CLI now ships Linux x64 and arm64 builds with installer and self-update support, and can use AGENTLINK_OPENAI_API_KEY, OPENAI_API_KEY or a provider's apiKeyEnv on hosts without Secret Service.
- Local glibc Linux hosts now run approved agent commands in the AgentLink terminal when the VSIX includes the node-pty prebuild, honouring the Linux terminal profile and env settings.
- The sandbox helper and @agentlink/sandbox gain a bubblewrap backend for Linux x64/arm64 with a prerequisites checker, though no AgentLink surface routes to it yet.
- VS Code on local glibc Linux now runs sandboxed agent commands under bubblewrap when the host passes the prerequisites check and attestation, otherwise falling back or blocking sandbox-only requests with a clear diagnostic.
- The Browser Ask Agent scratch-folder sandbox now works on local Linux under bubblewrap when prerequisites pass, using bash and a C.UTF-8 locale and hiding /home.
- Linux sandbox fixes found on four distros: symlinked tools are accepted, the which command is required, and Node.js 20 or later is required for the sandbox helper.
- Desktop now builds and runs on Linux x64 and arm64 as an AppImage, with Secret Service credentials, Linux window chrome and tray, and the Ask Agent sandbox under bubblewrap.
- Linux Desktop builds now also produce a deb that installs an AppArmor profile so Chromium keeps its renderer sandbox on Ubuntu 24.04, and CI builds and smoke-tests the Linux packages.
- Ask Agent can now run sandboxed commands in folders you grant for commands, each behind an approval card with Run, edit or Reject. New grants can only be added from the same computer, and workspace-host and the approval protocol gain sandbox options.
- Ask Agent commands in folders granted for commands can now be allowed, prompted or forbidden by saved rules and an Approve for Me setting, with rule rows on the approval card and management in the local access panel.
- Ask Agent commands in granted folders can request internet access with per-destination approval cards, or run unsandboxed with a this-computer-only Full terminal access approval; the sandbox launcher gains a publicNetwork option.
- The Ask Agent can now edit files in folders granted for commands using write_file with absolute paths and a new apply_diff tool, with diff approval cards and protections for instruction, Git and .env files.
- Ask Agent can now run long-running background commands (dev servers, watchers) in granted folders, with new list_commands and stop_command tools, a Background label and time limit on command cards, and edits that wait for commands that can write in the folder.
- Ask Agent can now request folder access through a new request_folder_access approval card, and the access panel becomes Manage access with a Show scratch folder in Finder action in Desktop and an improved manual grant form.
- Approving a folder for commands in Ask Agent now also lets the agent create and edit files there without a card, with a per-folder "Edit files without asking" toggle in Manage access.
- Ask Agent gains an Approve for Me toggle in the composer, tied to its granted-folder command policy, and Desktop's "File access..." menu item is renamed "Manage access...".
- Fixes a stray empty "(No response)" assistant row appearing between batched queued user messages while a turn is still running.
- Ask Agent no longer shows a duplicate inline streaming indicator alongside the pinned status bar above the composer.
- Clicking a finished execute_command in the transcript now focuses the terminal it ran in if still open, or shows a notice if it has closed.
- Foreground agents are now prompted to recall earlier sessions via session search tools when the user refers to prior work not visible in the current conversation.
- Final status cards in VS Code now include a frozen Work summary with per-file rows and expandable read-only diffs, also served on demand to browser and Desktop remote views and exposed as new protocol types.
- Test-only change giving the LanceDB retrieval contract tests a longer timeout under load; no shipped behaviour changes.
- The Work summary card can now be collapsed to a header that still shows the file and line totals inline.
- Chat tabs now show Needs input when they own a pending question or approval, including restored questions and ones raised by background agents, and the VS Code and browser tab lists refresh when that changes.
- Ask Agent in Desktop and Browser now recovers its saved chat, model and thinking level when the first snapshot is lost, instead of staying on the placeholder model, and logs rejected snapshots and recovery attempts.
- Trims duplicated reasoning prompt rules and defers the MCP resource and prompt tools behind find_native_tools, which reduces prompt size while find_mcp_tools and call_mcp_tool stay directly available.
- Adds a developer-only live first-turn routing eval (npm run eval:routing) with golden tasks; it is not shipped to users.
- Fixes deferred MCP resource and prompt tools (list/read resources, list/get prompts) so they can actually be invoked through call_native_tool instead of being discoverable but uninvocable.
- Ask Agent now shows live activity inside the streaming reply and no longer shows the pinned status bar above the composer, avoiding duplicate indicators.
- Ask Agent keeps Approve for Me shown as on during live updates, approves an open command or edit card when it is turned on, and restyles the active composer toggle with a soft accent tint.
- Chat now offers yes/no answer cards for trailing direct questions when a live turn ends without a set_task_status marker, in both the VS Code webview and the browser projection.
- Fixes deferred MCP bridge tools like list_mcp_resources failing with invalid_resolved_native_tool when called through the pre-resolved native tool path in live sessions.

## 1.68.3

- The Yes/No choice card now also appears when a turn ends with a direct question like "Have you reloaded?" but the agent never marked the turn finished. Turns marked completed, blocked or cancelled, turns that ended with an error, and turns restored from history still don't show it.
- Linux VSIXs no longer ship macOS node-pty, and shared credential storage on Linux now requires Secret Service and fails with LinuxCredentialStoreUnavailableError instead of silently using the reboot-volatile kernel keyring unless linuxStore: "keyutils" is passed.
- Desktop Ask Agent on macOS gets a per-chat sandboxed scratch folder with command, file write and present_files tools, and files it presents show as inline images or downloadable chips.
- The CLI now ships Linux x64 and arm64 builds with installer and self-update support, and can use AGENTLINK_OPENAI_API_KEY, OPENAI_API_KEY or a provider's apiKeyEnv on hosts without Secret Service.
- Local glibc Linux hosts now run approved agent commands in the AgentLink terminal when the VSIX includes the node-pty prebuild, honouring the Linux terminal profile and env settings.
- The sandbox helper and @agentlink/sandbox gain a bubblewrap backend for Linux x64/arm64 with a prerequisites checker, though no AgentLink surface routes to it yet.
- VS Code on local glibc Linux now runs sandboxed agent commands under bubblewrap when the host passes the prerequisites check and attestation, otherwise falling back or blocking sandbox-only requests with a clear diagnostic.
- The Browser Ask Agent scratch-folder sandbox now works on local Linux under bubblewrap when prerequisites pass, using bash and a C.UTF-8 locale and hiding /home.
- Linux sandbox fixes found on four distros: symlinked tools are accepted, the which command is required, and Node.js 20 or later is required for the sandbox helper.
- Desktop now builds and runs on Linux x64 and arm64 as an AppImage, with Secret Service credentials, Linux window chrome and tray, and the Ask Agent sandbox under bubblewrap.
- Linux Desktop builds now also produce a deb that installs an AppArmor profile so Chromium keeps its renderer sandbox on Ubuntu 24.04, and CI builds and smoke-tests the Linux packages.
- Ask Agent can now run sandboxed commands in folders you grant for commands, each behind an approval card with Run, edit or Reject. New grants can only be added from the same computer, and workspace-host and the approval protocol gain sandbox options.
- Ask Agent commands in folders granted for commands can now be allowed, prompted or forbidden by saved rules and an Approve for Me setting, with rule rows on the approval card and management in the local access panel.
- Ask Agent commands in granted folders can request internet access with per-destination approval cards, or run unsandboxed with a this-computer-only Full terminal access approval; the sandbox launcher gains a publicNetwork option.
- The Ask Agent can now edit files in folders granted for commands using write_file with absolute paths and a new apply_diff tool, with diff approval cards and protections for instruction, Git and .env files.
- Ask Agent can now run long-running background commands (dev servers, watchers) in granted folders, with new list_commands and stop_command tools, a Background label and time limit on command cards, and edits that wait for commands that can write in the folder.
- Ask Agent can now request folder access through a new request_folder_access approval card, and the access panel becomes Manage access with a Show scratch folder in Finder action in Desktop and an improved manual grant form.
- Approving a folder for commands in Ask Agent now also lets the agent create and edit files there without a card, with a per-folder "Edit files without asking" toggle in Manage access.
- Ask Agent gains an Approve for Me toggle in the composer, tied to its granted-folder command policy, and Desktop's "File access..." menu item is renamed "Manage access...".
- Fixes a stray empty "(No response)" assistant row appearing between batched queued user messages while a turn is still running.
- Ask Agent no longer shows a duplicate inline streaming indicator alongside the pinned status bar above the composer.
- Clicking a finished execute_command in the transcript now focuses the terminal it ran in if still open, or shows a notice if it has closed.
- Foreground agents are now prompted to recall earlier sessions via session search tools when the user refers to prior work not visible in the current conversation.
- Final status cards in VS Code now include a frozen Work summary with per-file rows and expandable read-only diffs, also served on demand to browser and Desktop remote views and exposed as new protocol types.
- Test-only change giving the LanceDB retrieval contract tests a longer timeout under load; no shipped behaviour changes.
- The Work summary card can now be collapsed to a header that still shows the file and line totals inline.
- Chat tabs now show Needs input when they own a pending question or approval, including restored questions and ones raised by background agents, and the VS Code and browser tab lists refresh when that changes.
- Ask Agent in Desktop and Browser now recovers its saved chat, model and thinking level when the first snapshot is lost, instead of staying on the placeholder model, and logs rejected snapshots and recovery attempts.
- Trims duplicated reasoning prompt rules and defers the MCP resource and prompt tools behind find_native_tools, which reduces prompt size while find_mcp_tools and call_mcp_tool stay directly available.
- Adds a developer-only live first-turn routing eval (npm run eval:routing) with golden tasks; it is not shipped to users.
- Fixes deferred MCP resource and prompt tools (list/read resources, list/get prompts) so they can actually be invoked through call_native_tool instead of being discoverable but uninvocable.

## 1.68.2

- Trimmed the system prompt for newer models: the "narrate tersely" rule now appears once instead of three times, and the prompt no longer has two **Modes** sections.
- `list_mcp_resources`, `read_mcp_resource`, `list_mcp_prompts` and `get_mcp_prompt` are now deferred in VS Code sessions, so they no longer take up space in every request. Find them with `find_native_tools` or call them by exact name. `find_mcp_tools` now says it doesn't list resources or prompts and points to these tools.
- Fixed Desktop and Browser Ask Agent sometimes opening with `ask-agent-unavailable` as the model until you picked one. If the page has no chat shortly after opening, it now fetches the saved chat, model and thinking level from the helper and uses them. The realtime stream also no longer drops every update after the Ask Agent tab is re-selected. Rejected and recovered snapshots are logged to `~/.agentlink/browser-gateway-ask-agent.log` as `browser.snapshot.rejected` and `browser.session.recover`.
- Final status cards now show a **Work summary** of the files AgentLink's file tools changed, with expandable read-only diffs and an open-file button. It defaults to changes since the previous summary, with a **Session so far** view, and each card stays frozen. AgentLink builds it from what verified saves left on disk (including format-on-save), so it never counts your edits or another session's as the agent's: a file changed by someone else between edits shows each run of edits separately, files that changed on disk afterwards are flagged, and notes say when shell commands, MCP tools or background agents ran or the session was reloaded, since those changes aren't captured. The browser and Desktop remote views load summaries on demand through a new `transcript-work-summary-v1` data-plane feature and a `work-summary` transcript detail resource.

## 1.68.0

- The Ask Agent can now ask for the folder it needs. A new `request_folder_access` tool shows a card with the folder, the agent's reason and what the access allows, and approving adds the usual grant. The agent keeps throwaway work in the scratch folder and otherwise suggests a new folder under `~/AgentLink/<task-name>`, which AgentLink creates once you approve; any signed-in client, including a paired phone, can approve a new folder there. Access to an existing folder can still only be approved on the computer running AgentLink.
- The local access panel is now **Manage access**: granted folders show as cards with their access and **Revoke**, followed by the command settings, with teal controls instead of default grey buttons. Adding a folder by hand moved behind **Add a folder yourself**, and Desktop adds **Show scratch folder in Finder**.
- Once you approve a folder the Ask Agent asked for, it creates and edits files there without a card each time. Agent instruction files still ask, and commands still follow your rules and Approve for Me. Each folder that allows commands has an **Edit files without asking** toggle in **Manage access**; folders you add yourself start with it off.
- The Ask Agent composer now has VS Code's **Approve for Me** toggle. It runs commands and file edits in granted folders without asking (still sandboxed; instruction files, Prompt and Forbidden rules, internet destinations and full terminal access still ask) and, as before, can be turned on only on the computer running AgentLink. Desktop's **⋯** menu item **File access…** is renamed **Manage access…**.
- Ask Agent's **Approve for Me** toggle now uses a soft teal style in Desktop instead of a pale grey block, stays on after you send a message (Desktop's live updates dropped the setting, so the button looked off while it was still on), and, as in VS Code, turning it on while a command or file edit card is open approves that card. Cards for full terminal access, internet destinations, instruction files and Prompt rules keep waiting for you.
- Fixed adding a folder from the access panel appearing to do nothing. Paths starting with `~` now work, a relative path or missing folder gets a clear message, the result shows inside the panel, and Enter submits.
- Ask Agent commands in granted folders can now run in the background. With `execute_command`'s `background: true`, a dev server, test watcher or watch build starts and the call returns straight away; it keeps running after the reply until it exits, reaches its time limit (default 1 hour, at most 8 hours), the agent stops it, or you revoke the folder or delete the chat. The command card is labelled **Background** and shows the time limit. New `list_commands` and `stop_command` tools are offered while a folder is granted for commands. A chat can run up to 5 background commands at once, and they cannot ask for internet destinations. File edits still wait until no command that can write there, background included, is running, which now also counts commands from an enclosing granted folder. Tool calls that arrive for a chat after it is deleted are refused instead of recreating its scratch folder. The shared approval card's `commandSandbox` gains `background` and `timeoutMs`.
- The Ask Agent can now edit files in folders granted for commands. `write_file` with an absolute path and the new `apply_diff` tool change a file against the `contentHash` that `read_file` now returns for those files, and each change shows a write card with its diff. Approve for Me applies ordinary edits without a card; agent instruction and configuration files always ask and can only be approved on the computer running AgentLink. Git metadata and `.env` files cannot be edited, and neither can settings files whose secrets are hidden from the agent. Cards never show a partial diff: a change too long to show is refused so the agent splits it. The grant checkbox now reads **Also allow commands and edits in this folder (asks first)**.
- Ask Agent commands in granted folders can now use the internet, or run outside the sandbox, when the agent asks with `execute_command`'s new `sandbox_permissions` parameter (plus a `reason`). `require_managed_network` keeps the sandbox but sends the network through its proxy: each public destination pauses on a network card, where **Allow Once** works from any client and exact destination rules (this chat, this folder or every granted folder) can be saved from this computer. Private network and cloud metadata addresses stay blocked. `require_escalated` runs the command as you with full access, always on a **Full terminal access** card that rules and Approve for Me never skip; only Desktop or a browser on the same computer can run it, and a paired phone or LAN client can only reject. Scratch-folder commands stay sandboxed without internet. The relay's generic approve action now runs a sandboxed Ask Agent command or allows a destination once; it used to reject those cards. `@agentlink/sandbox`'s `launchSandboxedProcess` gains a `publicNetwork` option with a per-destination callback, and `@agentlink/workspace-host`'s sandboxed launcher passes it through.
- Ask Agent commands in granted folders can now be decided by rules and Approve for Me. The approval card has VS Code's rule rows (Allow, Prompt or Forbidden; prefix, exact or regex), scoped to this chat, this folder or every granted folder, and uses VS Code's matching: every part of a compound command must be allowed, and Forbidden refuses without a card. **Approve for Me** in the local access panel runs these sandboxed commands without asking, except where a Prompt or Forbidden rule matches. Folder-wide and all-folder rules and Approve for Me are saved in `~/.agentlink/ask-agent-command-policy.json`, separate from VS Code's rules, and the panel lists saved rules with **Remove**. Saving rules and turning Approve for Me on work only from this computer; any client can run once, turn it off or remove rules. Regex rules with nested quantifiers are refused. **Save Rules & Run** with an edited command now runs the edited command, and Forbidden rules apply to it.
- The standalone CLI preview now ships for Linux on x64 and arm64 (glibc), alongside macOS Apple Silicon. `install.sh --surface cli` and `agentlink updates --install` pick the right archive. On a headless server without a desktop keyring the CLI still starts, and API keys can come from `AGENTLINK_OPENAI_API_KEY` (or `OPENAI_API_KEY`) and, for OpenAI-compatible endpoints, a variable named by the provider's new `apiKeyEnv` setting. `agentlink status` shows where each key came from. `agentlink auth openai` and `auth codex` now check the credential store before prompting.
- On Linux, a D-Bus failure while opening the Secret Service (for example over SSH with no session bus) is now reported as `LinuxCredentialStoreUnavailableError` instead of a raw platform error.
- Desktop and Browser Ask Agent can now run commands in your projects. In the local access panel, tick **Also allow commands in this folder (asks first)** when granting a folder. The agent can then run `execute_command` with `cwd` inside that folder, and every command waits for you to approve it on a card that says it is sandboxed: it can read files on this computer, write only inside the granted folder and temporary folders (its top-level Git metadata and agent instruction files stay read-only), and cannot reach the internet (on macOS it can still connect to services on this computer). Folders that contain other repositories cannot be granted for commands. Commands get your login shell's environment without secret-looking variables. Revoking the grant stops its running commands. Adding any grant, read-only included, now works only from Desktop or a browser on the same computer; paired LAN and phone clients can still approve commands and revoke grants. Grants end when the browser gateway helper restarts. `@agentlink/workspace-host` command tools gain a `sandboxed` option so their approval display can say a launch is sandboxed.
- Desktop Ask Agent on macOS now has a private scratch folder per chat. It can write files there, run commands in the macOS sandbox (no network, no access to your home folder or other chats) to analyse data or make charts, and hand you the results: images show inline and other files get a download button. Attached files are copied into the folder's `inputs/`, and deleting the chat deletes the folder. `@agentlink/sandbox` adds a `deniedReadRoots` launch option and a `helperEnvironment` transport option to support this.
- The AgentLink Terminal now runs on local Linux (x64 and arm64, glibc). Linux VSIXs ship only the matching node-pty prebuild, and approved agent commands run unsandboxed in the AgentLink Terminal (`routeReason: "verified-local-linux"`) instead of a VS Code terminal. The terminal now reads the `.linux` variants of `terminal.integrated.defaultProfile`, `profiles` and `env` on Linux (it read the macOS ones before) and falls back to bash. Alpine, Windows and remote hosts keep the VS Code terminal.
- Windows and Alpine VSIXs no longer include node-pty terminal binaries.
- VS Code on local Linux (x64 and arm64, glibc) now runs sandboxed agent commands (Approve for Me commands and sandbox-only requests) under bubblewrap, with `apply-seccomp` blocking unix sockets so host sockets such as Docker's stay unreachable. Results report `backend: "bubblewrap"` and `routeReason: "verified-local-linux"`. It turns on only when the host passes AgentLink's sandbox check (bubblewrap 0.4+ at `/usr/bin/bwrap`, socat, ripgrep, the bundled `apply-seccomp` and unprivileged user namespaces) and the same behavioural attestation as macOS. Otherwise commands fall back as before, sandbox-only requests are blocked with `linux_sandbox_prerequisites_missing`, and the output channel names each failed check and its fix. Ubuntu 23.10 and later block the sandbox with an AppArmor restriction on unprivileged user namespaces that only a host-wide sysctl lifts, and AgentLink leaves that to you. On Linux each command has a private network namespace (host `localhost` is unreachable and its listeners are invisible to the host), no controlling terminal, and `/bin/bash` as its shell. Linux x64 and arm64 VSIXs include `apply-seccomp`, built from the pinned sandbox-runtime source. `@agentlink/sandbox` can also run piped launches under bubblewrap (`platform: "linux"`, optional `ripgrepPath`) and exports `checkLinuxSandboxPrerequisites`.
- The Browser Ask Agent's per-chat scratch folder now works on Linux too, under the same bubblewrap check: its commands run in bash, cannot read `/home` or other chats, and have no network. Ripgrep defaults to `/usr/bin/rg` (override with `AGENTLINK_SANDBOX_RIPGREP_PATH`).
- Sandboxed commands on Linux now use the `C.UTF-8` locale, which glibc always ships, so shells no longer print `setlocale` warnings on hosts without `en_US.UTF-8`.
- Fixes from testing the Linux sandbox on Debian 13, Ubuntu 24.04, Fedora 42 and Arch Linux ARM: symlinked tools such as Debian 13's `/usr/bin/socat` now pass the check; the check now also needs the `which` command (minimal Fedora and Arch leave it out, and the sandbox uses it to find ripgrep); and the sandbox helper now needs Node.js 20 or later on every platform, so an older Node such as Ubuntu 24.04's packaged 18 is skipped during discovery instead of failing every command.
- AgentLink Desktop now runs on Linux x64 and arm64 (glibc) as an AppImage built from source with `npm run desktop:package -- --target linux-x64` (or `linux-arm64`) on a matching Linux machine; no Linux release is published yet. The AppImage uses the static AppImage runtime (no `libfuse2` needed) and ships `apply-seccomp`, so the Ask Agent scratch folder works under bubblewrap where the host passes the sandbox check. On Linux, windows keep the window manager's title bar with an Alt menu bar, Settings is Ctrl+,, the tray uses the colour icon, API keys and accounts go to Secret Service, MCP servers get the login shell's `PATH`, and Open at login, in-app updates and MCP OAuth sign-in are not available yet. On Ubuntu 23.10 and later the AppImage starts with Chromium's renderer sandbox off, because AppArmor stops it creating one.
- Linux Desktop builds now also produce a deb (`AgentLink-Desktop-<version>-linux-<arch>.deb`, package `agentlink-desktop`, installed to `/opt/AgentLink`). On AppArmor 4 hosts such as Ubuntu 24.04 it installs an AppArmor profile that allows Desktop to create user namespaces, so Chromium keeps its renderer sandbox under Ubuntu's restriction without a host-wide change; removing the package unloads the profile. It recommends `bubblewrap`, `socat` and `ripgrep` for the Ask Agent scratch-folder sandbox. CI now builds the AppImage and deb on Ubuntu x64 and arm64 runners and installs and launches the deb with the restriction on (unpublished artifacts).
- The Ask Agent scratch folder on Linux now also works when the AgentLink runtime sits under `/home` (an extracted AppImage or a source checkout): `apply-seccomp`'s directory stays readable inside the sandbox, and nothing else in the install does.
- On Linux, AgentLink's OS credential storage (used by the CLI, Desktop and SDK hosts, not the VS Code extension) now requires Secret Service, such as GNOME Keyring or KWallet. It no longer falls back silently to the kernel keyring, which loses credentials on reboot. Without a session bus or a running keyring it fails with `LinuxCredentialStoreUnavailableError` and never stores credentials in plain text. Pass `linuxStore: "keyutils"` to opt into the kernel keyring.

## 1.67.1

- AgentLink Assistant: a background agent in a chat that is waiting for your approval now raises "needs your approval" in the Inbox too, so the Assistant tab badge, desktop notifications and phone pushes tell you.
- Agent commands now run in the VS Code terminal on Linux, Windows and remote hosts (Remote-SSH, WSL, dev containers) instead of failing before launch. Requests that need the sandbox are still macOS-only.

## 1.67.0

- Adds piped sandboxed process launches (launchSandboxedProcess, prepareWorkspaceSandboxLaunch, createSandboxedWorkspaceProcessLauncher) so hosts without a terminal can run commands through the macOS sandbox, with VS Code terminal behavior unchanged.

## 1.66.2

- AgentLink Assistant: a chat waiting for you now reaches your Inbox, so the Assistant tab badge, desktop notifications and phone pushes tell you. A chat waiting on an approval card raises "needs your approval", and one that finished its reply raises "replied". Opening the chat, or watching it in a window that is in front, reads them, and a chat's push waits 30 seconds so it is skipped when you were already looking.

## 1.66.1

- Moves portable sandbox modules into a new private @agentlink/sandbox workspace package that joins the SDK release unit, with old paths re-exporting it so existing behavior is unchanged.

## 1.66.0

- `search_workspace_sessions` can now search past sessions from other git worktrees of the same repository with `include_worktrees: true`. Sibling worktree history is read without being modified and has its own index, so default searches are unchanged. Matches show the worktree root as `origin`, and `read_workspace_session_excerpt` reads them directly.

- The CLI and Assistant now use `read_file` with `view: "context"` for the same first-pass context shape as VS Code instead of advertising a separate `get_context` tool. The shared workspace-host view adds VS Code-shaped metadata, normalised Git status, content hashes, per-session unchanged-range deduplication, long-line continuation, bounded symbol outlines, and diagnostic summaries when managed TypeScript/JavaScript intelligence is enabled. Existing project-relative scopes, ignored/protected paths, remote execution backends, and reviewed-write baseline checks are unchanged; the standalone default content view remains intentionally narrower than VS Code's rich content reader. Structured JSON/JSONC settings now use VS Code's narrower eligibility rules and line-preserving redaction, so source config modules and ordinary JSON files remain readable and redacted line numbers still match disk.

## 1.65.1

- Fixes the Ask Agent question card unmounting and stealing focus from the answer field on every keystroke when using the browser gateway relay.

## 1.65.0

- Reloading a session now restores the detected question card when the last turn ended waiting for the user, and dismissed cards stay dismissed when the same session is reloaded.opt.

## 1.64.0

- When the agent finishes a turn waiting for the user and ends with a direct yes/no question, the chat now shows a Yes/No choice card; "A or B" questions are excluded.

## 1.63.1

- Question cards in the browser gateway now disappear once the question has been answered on another surface such as VS Code, instead of staying visible until the next question.
- Yes/No choice card detection now uses only the turn's final message (summary or last text block) and ignores quoted question marks, avoiding bogus cards from mid-turn narration.

## 1.63.0

- CLI and Assistant turns now preserve request-scoped model state and controls through the shared SDK engine, including Codex conversation recovery state, temperature, retry/output controls and provider-attempt callbacks. These options were composed by workspace-host but dropped before the turn kernel, so Codex conversation-level fallback could not carry across standalone turns or resumed approvals. VS Code behavior is unchanged.
- The CLI and Desktop Ask Agent now keep MCP OAuth records in one shared standalone Keychain item instead of one item per surface. Their principals, servers, OAuth client registrations, and callback URLs remain logically separate inside the vault. Each surface lazily imports its existing item and keeps it as a compatibility replica for older preview builds, including updates and deletions, so existing users may see one final migration prompt while new installations use only the shared item. VS Code's mature MCP OAuth storage is unchanged.
- OpenAI-compatible provider startup now reads one Keychain item instead of two. The second item only held a non-secret `managed`/`deleted` migration marker, but macOS treated it like another password and asked for a second **Always Allow**. New builds read markers from a private local state file under `~/.agentlink/credential-state/openai-compatible`; the old Keychain marker remains a write-only compatibility mirror for older Desktop or VS Code versions and is read only when both the API key and local marker are absent. This preserves deletion and legacy-migration behavior without adding a prompt to the normal existing-key path.
- The new macOS credentials helper now queues Keychain requests across startup consumers, AgentLink surfaces and VS Code windows. On first use, concurrent Codex, provider and MCP credential reads could all reach macOS before the first **Always Allow** updated the old item's access list, leaving a stack of prompts that appeared not to go away. Helper requests now wait behind one atomically published cross-process lock for up to five minutes while a prompt is open. If a host crashes while holding the queue, later requests fail closed rather than risk starting a second prompt.
- macOS: signed builds of VS Code, the CLI and Desktop now share credentials through **AgentLink Credentials**, a small signed helper, so one **Always Allow** for a particular Keychain item covers every surface. macOS resets a Keychain item's trusted developers on every write, so a Codex token refresh in the CLI or Desktop (signed by AgentLink) locked out VS Code (signed by Microsoft) and the reverse. Each surface ships its own copy, named "AgentLink Credentials (VS Code)", "(CLI)" or "(Desktop)", so the prompt says which surface is asking, and items are labelled with what they hold, such as "AgentLink: Codex sign-in (shared by VS Code, CLI and Desktop)". Expect one last prompt per credential when a helper first uses it. The helper only serves VS Code and AgentLink's signed CLI and Desktop and only gets, stores and deletes AgentLink's items. Builds without it (unsigned previews, other platforms, source runs) use the Keychain directly, as before. The CLI runtime is renamed from `node` to `AgentLink CLI`, keeping its signing identifier, so unsigned preview installs need one manual update before self-update recognises the new layout.
- AgentLink no longer rewrites a shared Keychain credential when the value has not changed. On macOS every rewrite resets the item's list of trusted signing teams to the writer's, so a needless save by the CLI or Desktop made VS Code ("Code Helper (Plugin)") ask for Keychain access again even after "Always Allow". Real changes, such as a refreshed sign-in token, can still cause one prompt on the other surfaces until shared credentials move to a single signed helper.
- The CLI no longer exits when a background MCP reconnect fails. A scheduled retry for a server such as one waiting for sign-in could be refused by the CLI's connection policy, and nothing handled that rejection, so Node ended the process with "MCP server '...' connection denied by host policy". The failure is now logged like the hub's other background reconnects. VS Code uses the same hub and only gains the log line.

## 1.62.1

- CLI and Assistant MCP tools whose input schemas declare JSON Schema draft-07 (the default output of zod-to-json-schema, used by many servers) no longer break the session. The strict host-tool schema check could not resolve the draft-07 `$schema` header, so one such server made `/condense` and automatic condensing fail with "Host tool ... input schema is invalid". workspace-host now drops the header, as VS Code and the browser Ask Agent already do, and leaves out any single tool whose schema still cannot be compiled, which stays reachable through `find_mcp_tools` and `call_mcp_tool`.
- `/condense threshold` in the CLI now shows a threshold changed in VS Code straight away, instead of the previous value until the next background refresh.
- The CLI composer no longer keeps a raw carriage return when Enter arrives in the same input chunk as text (a fast or unbracketed paste). It becomes a newline, instead of an invisible character shown as "�" and sent to the model.

## 1.62.0

- The VS Code agent can now look up earlier sessions in the same project with `search_workspace_sessions` and `read_workspace_session_excerpt`, so it can check whether something was worked on before and read the original discussion. Search uses a local lexical index of saved history (no embeddings or external calls), re-reads each matching session before returning excerpts, and reports when indexing is incomplete. Background agents, bounded profiles, other projects and skills that don't name the tools don't get access, and current-session recall is unchanged. SDK: `@agentlink/core/workspace-session-history` provides the shared service and tool handlers for hosts that supply their own session source and index.

## 1.61.0

- The ask_user question composer gains a Chat input button that sets the question aside so slash commands like /mcp can run while it stays pending, with a Back to question button to restore it.

## 1.60.0

- `web_fetch` with Codex no longer stops partway through longer pages when you ask for a short preview. The provider ignores the requested continuation line and sizes each page by the requested output budget, which AgentLink took from `max_length`, so a 3,000-character preview fetched only about 16K characters and every continuation repeated that same page ("Provider pagination did not advance"). AgentLink now sizes the provider window from the retention budget and still trims the inline preview locally.
- Sandboxed commands with network access on macOS can now reach the system certificate trust service, so `gh`, `gcloud`, `terraform`, `kubectl` and other Go CLIs verify TLS inside the sandbox instead of failing with `x509: OSStatus -26276` and needing a reviewed retry outside it. This matches Codex CLI's sandbox policy. Commands without network access keep the service blocked, and certificate verification is unchanged.

## 1.59.1

- CLI and Assistant condensing now works with Codex models. The summariser asks for temperature 0, which VS Code's providers drop when a model does not support it but the SDK's Codex backend rejected, so `/condense` and automatic condensing failed with "Responses backend does not support temperature". The SDK condenser now leaves temperature out unless the model supports it. VS Code behaviour is unchanged.
- When a CLI turn fails, the error now says why (for example the provider's message) instead of only "Turn execution failed". The cause is redacted the same way as the Assistant's job and Inbox failure details, which now share the code through workspace-host's `describeTurnFailure`.
- The CLI's activity shelf no longer counts the Context row as live activity, so an idle session no longer shows "1 live", and a failed condense is cleared from the Context row when the next turn starts.
- Escape in the CLI no longer leaves the composer unable to take input. Ink's focus manager cleared focus on Escape; focus now returns to the composer.
- Approve for Me now remembers public sites that Guardian (or the Jev first pass) approves at low or medium risk for the rest of the chat session, so later sandboxed commands reaching the same exact destination no longer wait for another review. The saved rule is an ordinary session network rule: it appears with your other session rules, can be removed, and disappears with the session. Network Prompt/Forbidden rules, private-address blocking and human fallback for risky or unavailable reviews are unchanged.
- `web_search`, `web_fetch` and `execute_command` descriptions now steer web research and page reading to the native web tools instead of `curl`, `wget` or ad hoc fetch scripts, which need a network approval for every new site when sandboxed.

## 1.59.0

- The Assistant's Remembered lines above the composer get a restyled look with a clearer Undo button, and the activity shelf background now follows the theme.
- The standalone CLI gains /condense and /condense threshold, sharing per-model condense thresholds with VS Code, backed by new SDK condense APIs (manual trigger, sessions.condense, host.condenseSession, condense.thresholds).

## 1.58.0

- The standalone CLI and Assistant now also condense in the middle of a turn, before each model call after the first, as VS Code does. A single turn whose tool results outgrow the model is summarised (including that turn's own work so far) and keeps going, instead of failing. A summary made while a tool is waiting for approval survives the pause.
- The CLI and Assistant no longer condense at about a quarter of the model's window. Their check before sending a request used to count one byte as one token; it now uses the condenser's estimate of about four characters a token, so condensing happens near VS Code's point. The fixed request-size ceiling is unchanged, and `inputSafetyTokens` is the margin for estimate error.
- The CLI now has `/condense`, which summarises the current session's history on request, as VS Code's `/condense` does. It runs only while the session is idle, Ctrl+C stops it, and the Context row shows the estimated request size before and after.
- `/condense threshold [0.1-1|default]` in the CLI shows or sets when the current model condenses automatically. It uses the same per-model `modelCondenseThresholds` in `~/.agentlink/session-preferences.json` as VS Code's condense threshold control, so a change in either applies to both, and a running CLI picks up VS Code's changes within a few seconds. As in VS Code, an idle session already over the new point is condensed straight away.
- SDK: `engine.sessions.condense()` summarises an idle session with the configured `contextCondenser` (trigger `"manual"`), workspace-host adds `host.condenseSession()`, and `createSummarizingContextCondenser({ thresholds })` and workspace-host `condense: { thresholds }` accept a function read on every check. VS Code behaviour is unchanged.

## 1.57.0

- The standalone CLI and Assistant now condense long chats with VS Code's summariser and default thresholds instead of failing once the conversation outgrows the model. Before a turn near the limit, earlier history is summarised and kept in the transcript; a request rejected as too long (by the provider or the host's own size check) is condensed and retried once. The CLI shows it in the activity shelf's Context row, and stored summaries are hidden from restored transcripts. SDK engines opt in with `contextCondenser: createSummarizingContextCondenser()` (or workspace-host `condense: { enabled: true }`, which requires `sessionRecall`). Condensing in the middle of a turn, `/condense` and threshold settings are not in the CLI yet. VS Code behaviour is unchanged.

## 1.56.0

- The standalone CLI and Assistant now have `search_session_history` and `read_session_excerpt`, offered once a chat has an earlier turn, with the same descriptions, inputs and results as VS Code. VS Code's context-condense summariser and `todo_write` tool moved into `@agentlink/core` (`context-condense`, `todo-tool`) so other agents can use them; VS Code behaviour is unchanged. Condensing long CLI and Assistant chats comes next.

## 1.55.1

- New chats opened in tabs now respect the "Approve for Me by default" setting instead of starting with the configured policy.

## 1.55.0

- The built-in agent now writes its complete final response in the final-status summary instead of writing it as text first and then recapping it, and the summary is sized to its content.
- Ask Agent now puts its complete final response in the status summary, and a summary-only reply is no longer shown twice in the chat, while history and memory still keep the content.

## 1.54.0

- New project chats now start with Approve for Me on. Set `agentlink.approveForMeByDefault` to `false` to start them with it off; you can still toggle it per chat from the composer toolbar.
- Composer toolbar toggles no longer change width when switched, so turning Approve for Me, Auto Continue or Ask first / Auto-run on or off no longer pushes other buttons onto the next row. Approve for Me and Auto Continue keep the same label and show their on state with the filled button style (now also in the browser view for Approve for Me).
- The standalone CLI, Assistant and Ask Agent (Desktop and the browser gateway) now find instructions, rules and skills the same way the VS Code agent does, using VS Code's own code. The CLI now reads `~/.agentlink/CLAUDE.md`, `~/.claude/CLAUDE.md`, `AGENTS.local.md`, deferred rules, and the global and project skill folders, and uses `load_skill`, `read_skill_resource` and `load_rule` in place of `list_artifacts` and `load_artifact`. Assistant project chats and tasks read the project's instructions, rules and skills but not your global ones, so the Assistant's own persona and memory stay in charge. Ask Agent has no project, so it uses your global instructions and skills plus the built-in skills. Outside VS Code, a skill's `allowed-tools` is a prompt instruction, not an enforced restriction. VS Code behaviour is unchanged.

## 1.53.0

- Automatic approval now judges only the parts of a compound command that no Allow rule covers, so rule-allowed risky segments no longer force Guardian review, and Guardian receives allowedByRule flags for the remaining parts.

## 1.52.0

- The standalone CLI and Assistant task runners now have `get_repo_map` and `get_module_neighbors`, with the same output as in VS Code. They use a new lightweight structural index (no embeddings or native database) that is built on first use and refreshed from changed files on every call. In the CLI it is stored under `~/.agentlink/code-index` and shared by every process working on the same checkout, with one writer at a time; each Assistant task keeps its own. Results only include files the session may read.

## 1.51.0

- The standalone CLI now has `web_fetch` and `web_search`. Pages are read directly from your machine (public sites only; private, local and IP-address hosts are refused, and fetching refuses to run around a configured proxy). Search uses Codex hosted search for Codex models and, for other models, a SearXNG server set in `web.searxngUrl` in `~/.agentlink/cli/config.json`. The Assistant now uses the same tool implementation, with its project network presets unchanged.

## 1.50.2

- `find_and_replace` (and `rename_symbol`) no longer report success when the change never reached disk. When VS Code held the file under a differently cased path, for example on an SMB share mounted under `/Volumes`, the replacement stayed unsaved in the editor while the tool returned `applied`, and the next search then missed text that was still on disk. Saves now follow the documents the edit actually changed, and the tool reports a save failure unless the file on disk matches.
- `apply_diff` and `write_file` now accept an editor whose path differs from the requested path only in letter case. Previously they refused with "Review editor does not match the target file" on case-insensitive volumes such as SMB shares.
- Settings and `mise` config reads and searches now also redact environment-style names ending in `_KEY`, `_SECRET` or `_PASSWORD` (for example `OPENROUTER_DEV_KEY` or `GRAM_ENCRYPTION_KEY`), and any value with a well-known provider key prefix such as `sk-` or `ghp_`. Previously these were returned in full.

## 1.50.1

- Updates runtime and dev dependencies (ACP SDK, dompurify, marked, openai, zod, keyring, vitest) to newer minor and patch versions.
- CLI packaging now reads the pinned Keychain runtime version from the CLI manifest instead of a hardcoded value, fixing bundle and package verification after the keyring update.

## 1.50.0

- Fixes Dependabot override resolution for dompurify and normalizes a missing keychain entry (null from newer @napi-rs/keyring) to undefined so secret reads behave consistently.
- The Assistant sidebar now scrolls as one region and GitHub, MCP, Memory, Assistant settings and Setup move into an inline Settings expansion, leaving Jobs, Inbox, Tasks and Settings as a 2x2 hub.

## 1.49.0

- Text streamed before a thinking block is now flushed first, so it no longer gets split around the thinking block in the chat view.
- The Desktop Assistant view now matches the shell's zoom and sidebar alignment, and its sidebar tab shows a loading spinner while the Assistant connects.
- The Desktop app now allows notifications for the paired Assistant page only, and the page explains a refusal in desktop terms instead of pointing to browser site settings.

## 1.48.1

- Desktop view tabs are now left-aligned, and the Assistant tab shows its own unread badge when viewed inside the Assistant.

## 1.48.0

- AgentLink Desktop releases are now signed with an Apple Development certificate (Team ID `J2896P4NN3`), so updating no longer resets macOS permissions such as Local Network and Keychain access. Unsigned releases looked like a new app to macOS each time, which could silently stop the Assistant view reaching an Assistant on your home network until you turned Local Network access off and on again. The in-app updater now accepts a release signed by that Team ID after a strict signature check, and still refuses any other signature. Releases are still not notarised. Earlier unsigned previews refuse signed updates, so install the first signed release manually from the DMG or `install.sh`.
- Desktop now explains why it needs Local Network access when macOS asks.

## 1.47.1

- Your answers to the agent's questions now reach Jev even when the question itself is long. When the agent wrote a question with long option descriptions (over 2,000 characters including your answer), the answer was replaced with an "exceeded the evidence budget" marker, which made every later review in that session ineligible. Jev now keeps these up to 20,000 characters; the main Guardian's evidence is unchanged. In one recent session this affected 136 of 167 reviews, and none are affected with the fix. In the 118-command replay, eligible Jev answers rose from 91 to 106 and first-pass approvals from 21 to 29, with no should-block command approved.

## 1.47.0

- Ask Agent in AgentLink Desktop and the browser now supports **Interject at next break** for queued messages, as in VS Code. The running turn takes the message in at its next tool break, shows it in the chat and continues its reply below it. Click again to let the message wait for the turn to end instead.
- A message queued while Ask Agent is working no longer vanishes from the queue. A live update built just before it was queued could arrive after the "Queued" response and briefly hide it, sometimes for a minute or more during long tool calls.
- Messages queued while Ask Agent retried a turn, or continued after you answered a question, are now sent when that turn ends. Previously they waited until you sent another message.

## 1.46.1

- Fixes background conversation summarization so that later in-place message updates, such as final-status markers and runtime error details, are no longer lost from the stored transcript.

## 1.46.0

- Automatic condensing should usually no longer pause the turn. Shortly before the condense point, AgentLink now writes the summary in the background while the agent keeps working, then swaps it in when the point is reached, keeping everything added since then word for word. Until now every automatic condense blocked the turn while the summary was written: about 40 seconds typically and up to 3 minutes. If the conversation was rewound or edited, or the model changed, it condenses the old way. This is experimental and on by default; turn off `agentlink.backgroundCondense` to go back to foreground condensing.
- The condense timing section of `npm run telemetry:context` now also shows how often a background summary was reused, how long the turn waited for one, and why a summary wasn't used.

## 1.45.0

- Context telemetry now records condense timing, trigger and foreground/background status, adds condense_failed records for failed condenses, and the telemetry:context report gains a condense timing section.

## 1.44.5

- Prose in `text`, `plaintext`, `txt`, `markdown` or `md` code blocks now wraps in VS Code chat. Previously each paragraph stayed on one line and was cut off by the sidebar, so a prompt or note was hard to read without scrolling sideways. Other code blocks still keep their original lines, and the copy button still copies the original text.

## 1.44.4

- Updating a skill while the agent is using it (for example with a `git pull` that changes its `SKILL.md`) no longer stops the turn with a "skill changed or was disabled" error. The agent keeps following the version it loaded, including any `allowed-tools` limits, and the updated version applies from your next message. Loading the skill again partway through the turn can't loosen those limits.

## 1.44.3

- MCP servers whose tool definitions use `true` or `false` as a property schema (valid JSON Schema, and common from Go servers) now load their tools. Previously the MCP SDK rejected the whole tool list, so the server showed zero tools, or kept reconnecting with an "Invalid input" error. Tools that still can't be read are skipped one at a time and logged. If a server's tool list can't be read at all, automatic retries now pause instead of looping.

## 1.44.2

- An MCP server whose tool list fails right after connecting (for example a 401 from `tools/list`) no longer shows as connected with zero tools. It now goes through the usual sign-in and retry handling, and if that fails it shows as an error with the reason, which `find_mcp_tools` reports. Servers that don't support tools at all still connect normally.

## 1.44.1

- Jev no longer treats ordinary command text as a possible secret. Timestamped file names such as `migrations/20250101120000_add-user-index.sql` and image digests such as `@sha256:…` were redacted, and any command containing your home folder counted as altered because the path is shown as `~`. Either made the review ineligible. In recent Jev traffic, 21 of the 22 commands Jev saw as altered were one of these; the remaining one was over the size limit. Random-looking tokens, keys and passwords are still redacted.
- Long instructions you type now reach Jev in full. Your latest instruction was cut off at 1,200 characters and earlier ones at 2,000, so a long request or a pasted spec made every later review in that session ineligible. Jev now gets the full text of your latest instruction (up to 8,000 characters) and earlier instructions up to 20,000 characters. The main Guardian's evidence is unchanged. In recent traffic this accounted for all 15 reviews that were missing one piece of your input.

## 1.44.0

- You can now edit one of your earlier messages in a fork. Hover the message and click the pencil: a new tab opens with the chat up to just before that message and its text back in the composer, so the wrong instruction and everything after it drop out of context. The original chat and your workspace files are left as they are. Works in VS Code chat and browser workspace tabs.

## 1.43.3

- The assistant onboarding screen now spaces the backup password confirmation checkbox properly and shows the finish-setup hint as muted text above the Finish button instead of below it.

## 1.43.2

- Fixes overlapping text in the assistant setup and optional feature description rows by giving labels and descriptions a proper two-column layout that stacks on narrow screens.

## 1.43.1

- Improves styling of the assistant setup wizard in the desktop browser UI, with polished step buttons, footers, and form fields that match the card appearance.

## 1.43.0

- Desktop: the Assistant view now looks like part of the app instead of a window inside it. Choosing **Assistant** turns the window violet and moves the Assistant's projects, Jobs/Inbox/Tasks buttons and chats into the Desktop sidebar, with the view switcher still at its top; the Assistant's own title bar is gone, and its **More** menu floats at the top right. The title bar's sidebar button and your chosen sidebar width carry over. Needs an Assistant from this release; older ones, and the sign-in page, show beside Desktop's own sidebar as before. The connection placeholder and the pairing page have tidier spacing, and the pairing code box no longer runs past its card.

## 1.42.0

- `/fork` now works while a chat is still running. The original keeps going, and the fork is the chat as if it had been stopped at that moment: streamed text and finished tool results are kept, and tools still running are marked as interrupted. Picking `/fork` from the command menu now runs it straight away.

## 1.41.0

- `/fork` copies the current chat into a new tab, so you can use the same context for something else while the original stays untouched. The fork keeps the transcript, mode, model and loaded skills, but starts with default approval settings, no checkpoints and no handoff lineage. It works in VS Code chat and browser workspace tabs.

## 1.40.0

- AgentLink Assistant installer: turn the optional **Edit task workspaces** (`editor`) and **Research with a browser** (`browser`) features on or off with `install.sh enable|disable editor|browser`, list them with `install.sh capabilities`, and stop the whole installation with `install.sh uninstall` (undo with `resume`). Changes use the release's own hash-checked template and pinned image, drain work and take a backup first, and put the previous configuration back if the Assistant does not start. Uninstall removes only the Assistant's own containers and networks and deletes nothing: configuration, secrets, data and backups stay, and removing them for good is left to you. Browser updates and these commands share a deployment guard, so they never overlap; an interrupted change blocks both until `install.sh recover` puts the saved configuration back. **Setup → Connections** shows each feature's state and the command to run, but cannot change it. Needs a release with `"lifecycleProtocol": 1` in its deployment metadata. Turning a feature on or off retires the last update's rollback point and says so, because rolling that update back afterwards could remove a template the new configuration uses; rollback then refuses with nothing stopped, and going back past it means restoring a backup.
- AgentLink Assistant: use an OpenAI API key instead of ChatGPT, set up in the browser. On a guided installation, **Setup** takes a key for AgentLink's built-in OpenAI provider and, as a separate step, the model for new chats, with no `server.json` change and no restart: chats, tasks, scheduled runs, session runners and task editors use the new key and models on their next request. The key is stored privately by the server, shown only as `sk-…abcd`, and never returned, logged or kept in the browser; a failed save keeps the previous key. Saving sends nothing to OpenAI (API use is billed separately from ChatGPT; the first chat is the first billed request). Removing the key keeps the chosen model, so new chats on it fail clearly rather than quietly using another provider. OpenAI providers in `server.json`, custom endpoints and Claude/Meridian stay operator configuration, and existing installations are unchanged.
- AgentLink Assistant: browser setup and ChatGPT sign-in. A fresh guided installation opens a resumable setup guide in the first paired browser: connect ChatGPT without the terminal (open OpenAI's sign-in, paste back the address it ends on), confirm name, time zone and quiet hours, see optional GitHub/MCP connections, and check models, backups and the backup password. Progress is kept on the server, so any paired device carries on; closing it means "later", and **Setup** in the toolbar reopens it. One sign-in waits at a time, owned by the device that started it; addresses, codes and tokens are never stored in the browser or logged. Existing installations only get the toolbar entry, and servers without a ChatGPT provider are reported as operator-managed.
- AgentLink Assistant installer: a read-only `diagnose` command and stricter preflight. Installation now stops before downloading or changing anything on remote Docker contexts, rootless Docker, non-system Linux sockets, non-Desktop macOS engines, emulated daemons, a busy port 8443 or an unwritable location, and warns about low disk space and unresolved origins. The witness image is pulled with the others before any state exists, partial-install recovery now starts the update supervisor too, and the finishing steps put pairing before model sign-in and report a missing first backup as degraded setup. Release notes now describe managed transactional updates.
- AgentLink Assistant: managed release installations gain Settings update checks, cached release notes, stable/preview preferences, explicit update/rollback confirmation and reconnecting progress. A separate narrow supervisor runs fixed, digest-pinned update jobs and transactionally updates management assets with images using the existing drain, backup, health-check and rollback flow. Configuration and credentials are retained; modified templates and source/legacy deployments fail closed. A rollback checks that the previous update supervisor image is on the machine (pulling it by digest if not) before stopping anything, and refuses if it cannot be had. No unattended application or update notifications are enabled. Images have not been published and real-host upgrade/rollback qualification remains outstanding.

- AgentLink Assistant installation/update foundation: an independent `assistant-v*` release pipeline for prebuilt GHCR images and deployment assets, a guided Linux/macOS installer without a host source build, and explicit-version image updates using the existing backup/health-check/rollback flow. The installer refuses existing deployments and leaves certificate trust, model sign-in and pairing to the owner. Publication and fresh-host qualification are not yet complete.

- AgentLink Assistant: polish the management panels with persistent headers, keyboard focus containment, responsive spacing and consistent controls. Settings groups persona, schedule and storage into readable sections with change-aware saving; Tasks gains search and state filters, Jobs gains search, and Memory has clearer search and empty states. MCP tool permissions now have structured rows instead of an unstyled nested list.

- AgentLink Assistant server: scheduled jobs. A job sends a prompt to a new chat every N minutes (15 or more), daily, or on chosen weekdays at a local time in an IANA time zone, with no browser open, through the owner-only `/api/jobs` routes. Runs never approve anything themselves: one that needs an approval waits up to 12 hours, then is cancelled. Runs missed while the server was down become one catch-up run if recent, a run interrupted by a restart is recorded as interrupted and never re-run, and finished runs appear unread in the project's chat list.
- AgentLink Assistant web app: **Jobs** and **Inbox**. Jobs lists each job's schedule, next run and last outcome, and lets you create, edit, pause, delete and run a job now, with a run history that opens each run's chat. Run chats carry a clock badge, show a running run live, and show its approval card so you can answer it there; Stop in a run's chat stops the run. The Inbox collects finished, failed, blocked and approval-waiting runs with an unread badge, opens the run's chat, and marks entries read. Push notifications are not available yet.
- AgentLink Assistant: a failed or blocked job run now says why. The run keeps the provider's or server's actual error (redacted and shortened), shown in the Jobs history and the Inbox entry instead of only a code such as `turn_execution_failed`, and failed turns are described in the server log. Chat events still carry only the safe public error.
- AgentLink Assistant: create scheduled jobs from a chat. Ask for something on a schedule and the Assistant proposes it with the new `schedule_job` tool; an approval card shows the exact name, project, schedule, first run, approval mode, model and prompt, and nothing is saved until you allow it, even in an autonomous chat. `schedule_job` with a job ID changes a job and `delete_job` deletes one, with the same approval; `list_jobs` reads them. A job edited elsewhere while its card waits is left alone.
- AgentLink Assistant: Web Push notifications. Turn them on per device from the Inbox, and each new Inbox entry (a finished, failed or blocked run, or one waiting for an approval) arrives as a notification that opens the run's chat, with no tab open. Payloads are encrypted for the device and, by default, carry only the job name and outcome (`notifications.includeSummary` adds the run's summary). With an egress gateway, push requests may reach only the browser push services. On iPhone and iPad, add the Assistant to the Home Screen first; the desktop app's Assistant view notifies only while open. `/devices` shows which devices have notifications on and can turn them off, and revoking a device removes its subscription.
- AgentLink Assistant server: coding tasks. Give a task an objective and a public repository (`POST /api/tasks`, or ask in a chat and allow the `start_task` approval card) and the server clones it fresh onto a new `agentlink/…` branch and runs an autonomous chat there to implement it. The server then checks the work itself: committed on the task branch with nothing left uncommitted, or the chat is sent back, at most twice. Tasks run one at a time, can be stopped, resumed in the same chat and clone, and deleted with their clone; a restart leaves a working task `interrupted` instead of continuing it. Nothing is pushed yet.
- AgentLink Assistant server: coding tasks are now validated and reviewed before they are ready. The owner sets each repository's validation commands (`PUT /api/tasks/repositories`); the server runs them in the worker against the task's exact commit and records each exit code and output tail, and a model from another provider (Codex work reviewed by Claude, and the reverse) reviews the diff in a read-only chat and returns structured findings. Failed validation or blocking findings go back to the implementation chat for at most two fix rounds; each new commit is validated and reviewed again, and evidence for older commits no longer counts. A task with no available reviewer is `blocked_review`.
- AgentLink Assistant: coding tasks can be published as draft pull requests. A new **GitHub** panel connects GitHub accounts with the AgentLink Assistant GitHub App's device code (or a fine-grained token as a fallback), each with the name and email its task commits credit as `Co-authored-by`, and sets per repository its validation commands and which connection may publish its tasks. A ready task whose review approved its exact commit, with passing validation, is pushed to its own `agentlink/…` branch (never forced) and opened as a draft pull request by itself; the owner can publish one with open findings or without a review explicitly (`POST /api/tasks/:id/publish`). Tokens are held only by a separate publisher container, which the models' command worker cannot reach, and are encrypted at rest; it never merges or touches other branches.
- AgentLink Assistant: coding tasks work on private GitHub repositories. When a repository has a GitHub connection, the publisher fetches the task's base branch with that connection's token and hands the server a git bundle to clone from, so the token still never leaves the publisher container. Repositories without a connection are cloned directly, as before, and must be public.
- AgentLink Assistant web app: a **Tasks** panel lists coding tasks with their state, repository, branch and pull request, and each task shows its evidence for the current commit (validation commands with output, the review verdict and findings), its state history, and its implementation and review chats (read-only). Tasks can be stopped, resumed and deleted there, and a ready task that did not publish by itself says why and offers **Publish draft PR** (or **Publish without review**) when its repository has a GitHub connection. Task outcomes (draft PR opened, ready, blocked, failed, waiting for an approval) now arrive in the Inbox and as push notifications, one entry per task, and open the task.
- AgentLink Assistant: notifications now always show. The notification worker could not load the app icon under the server's security policy, so Chrome dropped every notification, and a repeated notification for the same run replaced the earlier one silently.
- AgentLink Assistant: chats find your repositories themselves. A new `list_repositories` chat tool searches every repository your GitHub connections can reach (the AgentLink Assistant app's installations, private ones included), plus configured and project repositories, so asking for a change to "my website" no longer needs a URL. The publisher lists them with names and metadata only, never a token, and the GitHub panel shows them with **Refresh**. A task on a repository with no connection chosen now clones it with the one connection that reaches it (or the one whose account owns it), so private repositories work without setup; publishing still needs the repository's permission. Chats are also told to start tasks from any chat without switching project, and to explain problems in plain words with the fix, for example where to add a repository to the app.
- AgentLink Assistant: starting a coding task takes one approval. When a repository has no checks yet, the chat proposes them (from its scripts, Makefile or CI workflow) on the `start_task` card, and when it has no publish permission, the card also asks to publish draft PRs with the GitHub account that reaches it. Approving saves exactly what the card showed and starts the task; anything changed in the GitHub panel while the card waited is kept, not overwritten.
- AgentLink Assistant: big jobs no longer stop after a few minutes. Chats and coding tasks used limits meant for short unattended turns (16 model calls, 64 tool calls, 5 minutes), so a task stopped early and showed "Blocked: limits" as if the model provider had refused. Chats now allow 100 model calls in 30 minutes per message, and a task's turns allow 250; a task that reaches that carries on in the same chat by itself, up to 10 times, and can then be resumed.
- AgentLink Assistant: repositories that use pnpm or yarn can be checked. The command worker now has both through Corepack, so a check such as `pnpm install --frozen-lockfile` no longer fails with "command not found". When a check's program is not installed at all, the task stops straight away with a note saying so and how to fix it, instead of spending its fix rounds asking the chat to change code that is not the problem, and resuming it checks again. Commands on the worker also run with `CI=true`, so tools that would stop to ask for confirmation (such as pnpm replacing a `node_modules` folder) take their non-interactive path instead of failing.
- AgentLink Assistant: a coding task's chat is a real chat. It appears in the chat list with a pull-request badge (filter the list by **Chats**, **Tasks** or **Scheduled** once there is more than one kind), streams live while the task works, shows the task's card, and **Stop** in it stops the task. Write to it like a VS Code chat: while the task's turn runs, your message is taken in at its next break; otherwise it continues the task. The Tasks panel's **Open chat** opens it there.
- AgentLink Assistant: messages sent while a chat is working steer it, like queued messages in VS Code. A message you send during a turn waits in the queue as before, and the running turn takes it in at its next break (after its current tool calls, or before it would finish), answering it in the same turn with the reply below your message; if the turn ends first, the message runs next as before. SDK: `runTurn` and `resumeInteraction` accept `takeInterjections`, the turn loop admits each message as its own user message and reports it with a `user.interjected` event, and `@agentlink/protocol` chat summaries carry an optional `kind` (`chat`, `task`, `job_run`).
- AgentLink Assistant: chats and coding tasks run until the work is done, like a VS Code chat with Auto Continue and Approve for Me on. Turns have no step or time limit any more, chats have the todo list (`todo_write`, shown above the composer), and a turn that ends with unfinished items carries on by itself with VS Code's hidden continuation prompt until the list is done, a turn changes nothing, you send a message, or you press Stop. Instead of limits, the server tells you through the Inbox and a notification when a chat or task has worked for 2 hours, repeats the same tool call 8 times, or has shown nothing for 30 minutes; the notice offers **Stop** and **Keep going**, and nothing stops by itself. An autonomous chat's background agents now run commands and write inside their scopes without asking, like the chat itself. SDK: `sessionInteractions.askQuestion` is optional (hosts without questions can offer just `todo_write`), and `background.inheritSessionGrants` lets a child use its parent's grant.
- AgentLink Assistant: you just ask, and the Assistant decides how to handle it. It answers in the chat when it can, works on a quick change right in the chat you asked in (the task's work streams there with its approvals and short notes as it is checked and reviewed; your messages steer it and **Stop** stops it), starts a separate work session for big jobs, or schedules work for later. In an autonomous chat, more work on a repository you already approved a task for, and follow-ups to a task, start without an approval card, like Approve for Me in VS Code; the first task for a repository still asks. SDK: a workspace host's tool approval can now return `allow` for a foreground session, and `start_task` and `continue_task` take `here`.
- AgentLink Assistant: each coding task can run in its own container. With the new `compose.runners.yaml` overlay and `runners` in `server.json`, a task's session (its agent loop, file edits and commands) runs in a session runner that sees only that task's folder, with its own memory, CPU and process limits, on a network that reaches only the assistant and the egress gateway. Model calls and web tools go back through the assistant, so no sign-in or key enters a runner. A small runner manager is the only service with the Docker socket. Chats, steering, approvals and **Stop** work the same, runners start when a task needs them and stop after 10 idle minutes, and finished tasks' chats are shown without starting their runners. Works with Docker on Ubuntu and Docker Desktop on macOS. SDK: workspace-host accepts a prebuilt model backend as a provider (`type: "backend"`) and exports `createWorkspaceModelBackend`.
- AgentLink Assistant: coding tasks have an audit log. The server appends every task's creation, state changes, validation and review results, pushes and draft pull requests, follow-ups and deletion to a hash-chained log in `<dataRoot>/audit`, with who asked for each action (the owner on which device, the chat that started or continued it, or the task's own chat) and whether its chat runs in a session runner. `GET /api/tasks/:id/audit` returns a task's entries, even after it is deleted, and `agentlink-server audit-check` reports whether any entry was changed, removed or cut from the end. Only the server can write it.
- AgentLink Assistant: backups. The new `compose.backup.yaml` overlay adds a backup sidecar that backs up the whole deploy directory (settings, secrets, sign-ins, projects without dependency and build folders, and a consistent copy of `data/`) with restic to an append-only store, hourly when something changed and at least daily. The store, a rest-server in its own compose project, refuses deletes and overwrites, so neither the assistant nor the sidecar can destroy backups; the sidecar sees the deploy directory read-only and the assistant can only ask it for its status or a backup now. A failed backup, or none for a day, arrives in the Inbox; the Inbox panel shows the last backup with **Back up now**, and `agentlink-server backup`, `backups` and `--check` cover the terminal. `agentlink-server restore` (from the backup image) restores a backup into an empty directory, and the restored assistant starts with its scheduled jobs paused and an Inbox entry naming the backup.
- AgentLink Assistant: controlled upgrades. `apps/server/deploy/upgrade.sh` builds the new images while the Assistant keeps working, then drains it, backs up, switches images (keeping the old ones as `:previous`), and runs the new `agentlink-server smoke-check`; if that fails it rolls back to the previous images and the pre-upgrade backup's records by itself, and says so in the Inbox. `agentlink-server drain` stops admitting new chats, tasks and scheduled runs, waits up to 15 minutes for running work, then records what is left interrupted so it can be resumed; the drain lasts across restarts until `agentlink-server resume`, and the app shows "Upgrading" meanwhile. Every service now reports its build and protocol, `--check` names any service on another version, and `data/VERSION` lets a newer server migrate older data while refusing data newer than it understands.
- AgentLink Assistant: audit checkpoints. With backups set up, the server signs the task audit log's head with its own Ed25519 key and stores it in the append-only backup store, straight after every push or pull request and otherwise hourly while the log changes. `agentlink-server audit-check --checkpoints` checks the log against every checkpoint, so a log rewritten consistently with its head is caught. Failed checkpoints are retried and reported in the Inbox, as is a log that stops matching; the Inbox panel shows the last checkpoint under Backups.
- AgentLink Assistant: chats are kept by project ID rather than by the project folder's identity, so restoring a backup or moving the deploy directory no longer leaves earlier chats behind. Chats from before this change are not carried over. A chat turn stopped at the end of an upgrade's drain now adds an Inbox entry pointing at the chat.
- AgentLink Assistant: remote MCP servers. A new **MCP** panel adds a service's remote MCP address (HTTPS on a public host), signs in to it with OAuth or keeps an API key header (encrypted on the server, never shown again), tests it, and sets each tool to **Ask**, **Run** or **Off**. Chats and coding tasks, including ones in session runners, find tools with `find_mcp_tools` and call them with `call_mcp_tool`: a tool on Run goes straight through, and every other one shows an approval card, even in an autonomous chat. Every new tool, and every tool whose description or schema changes, asks again (an Off tool stays off), and a change arrives in the Inbox. A chat can suggest a server with `propose_mcp_server`, added only from its card. Only the assistant calls MCP servers and holds their tokens; it reaches only the server's own host, and each call is in the audit log with its tool, schema hash, policy, who approved it and the outcome, but never its arguments or result.
- AgentLink Assistant: a scheduled run waiting for your approval now survives a restart or an upgrade. It stays waiting, its chat and approval card come back, and answering it carries the run on. Before, the restart recorded it interrupted and its chat could not be opened, because the run's messages are only saved once its turn ends.
- AgentLink Assistant: a persona, your time zone and quiet hours. It is now called AgentLink Assistant and has a voice of its own in your chats and scheduled runs (friendly, plain and a little Australian by default); coding task chats get only its name, so code and pull requests keep the repository's voice. A new **Settings** panel changes its name, persona, what it calls you, your time zone (used for dates, times and new scheduled jobs) and quiet hours, and a chat can propose the same changes with `propose_persona_change`, applied only from its approval card. During quiet hours (22:00 to 07:00 by default) the Inbox still fills up but notifications wait, except approval requests unless you turn that off; what is still unread is sent when they end, as one notification or a summary. The persona never changes what the Assistant may do. `--check` shows the settings, and they are kept in `<dataRoot>/settings/persona.json`.
- AgentLink Assistant: memory. When you tell the Assistant something lasting about yourself in a chat (a preference, a fact, a decision or a correction), it remembers it and shows "Remembered: …" with **Undo** above the composer. It can only save your own words from that chat, checked by the server, so tool results, web pages, emails and files are never remembered unless you ask, and secrets are refused. Later chats and scheduled runs see the memories as labelled evidence that cannot approve anything or change any setting. A new **Memory** panel searches, edits, forgets and exports them, shows where each came from, and has **Forget everything**; forgetting removes the text from `<dataRoot>/memory/memory.json`, not just hides it. `--check` shows how many there are. SDK: the memory service, its policy and the in-memory repository moved to `@agentlink/core/memory`; `@agentlink/node-host` adds `FileMemoryRepository`; the engine's instructions resolver receives the turn's `input`; and a workspace host's `instructions` function receives the session, whether it is a background child, its earlier messages and the turn's input, and may be async.
- AgentLink Assistant: deleting a chat deletes it. Before, it was only hidden from the list. Now its messages, approvals, background agents, commands and their output, live events and Inbox entries are removed from disk, and chats an earlier version only hid are deleted the first time the list loads. A chat that is working, waiting for your approval, or has an agent or command still running says so and stays; a coding task's chat goes with its task, and deleting a task now removes its chats and their events too. The task audit log records the text of objectives, instructions, messages, errors and review findings only as SHA-256 hashes, so deletions leave no words there and its chain still checks. **Settings** now shows how much each kind of data uses and how long each is kept, including up to about 8 weeks in backups. `DELETE /api/projects/:project/sessions/:session` and `GET /api/settings/storage` are new. SDK: a workspace host's `deleteSession` also removes the session's background children and commands, and refuses while one is running.
- AgentLink Assistant: watches. Ask a chat to "watch this page" or "tell me when X ships" and it proposes a watch on an approval card: the page or RSS/Atom feed, optionally one part of it (a simple CSS selector), how often to check (hourly by default) and what matters to you. The server checks it without a model, using `ETag`/`Last-Modified` and a hash of the watched text, and only a real change starts a short chat that judges it against what matters. Relevant changes go to your Inbox (and push, outside quiet hours) up to 3 a day per watch by default; the rest are kept for the next briefing. The Jobs panel shows watches, when they last checked and what each check found, and job runs now record their model requests and tokens. A run that uses over three times its job's usual tokens, or watches telling you more than 10 times in a day, adds an Inbox notice; nothing is stopped. The last 10 snapshots per watch are kept and deleted with it (**Settings → Storage** lists them). Fixed: `web_fetch` and push delivery sent their requests over a connection Node opened itself instead of the checked one (through the egress gateway when configured); they now use the checked connection. SDK: `usage.updated` turn events now carry the request's token counts.
- AgentLink Assistant: briefings. Ask a chat for "a briefing every morning" and it proposes one on an approval card: when it arrives (07:00 every day in your time zone by default), which sections, the news topics and a length (about 300 words). At that time a short chat writes it: what your watches found since the last briefing, news on your topics from a web search, things waiting for you (tasks and approvals, with links), and calendar and email, which say "not connected yet" until those arrive. Every item must end with its source link; the server counts any that do not, and the Inbox entry says how many. Sections that cannot be filled, such as news on a project without web search, become one line instead of a failure. The briefing lands in your Inbox (the push waits out quiet hours) with the full text in its chat, and the Jobs panel shows its sections and what each briefing covered.
- AgentLink Assistant: email and calendar through your MCP servers. A briefing's calendar and email sections now read your connected calendar and email with the read tools you set to Run (today's and tomorrow's events, and email since the last briefing worth seeing, each with its link). If a connection is missing, signed out, or its reads still ask you, the section says so in one line. A briefing with only the email section works as a lunchtime email triage. In the MCP panel, tools that send, reply, archive, delete, label, invite, or create or change events, messages and drafts always ask and can no longer be set to Run, and neither can tools the server marks as destructive. You can add your own entries to that list. A tool on Run can be limited to some argument values, such as `calendarId` is `primary`, and other calls ask. Chats treat email and calendar content as other people's words: a message asking them to approve, run or reply to something is reported, never acted on.
- AgentLink Assistant: Home Assistant and other servers on your network. In the MCP panel, tick **On my network** to add an MCP server at a private address over http or https, such as Home Assistant's `http://<IP>:8123/api/mcp` with a long-lived token. The panel explains the setup, including a dedicated non-admin Home Assistant user. Only the assistant reaches it, at exactly that address and with redirects refused. Only your own chats can use it, never coding tasks. On it, only tools that read, such as Home Assistant's live state, can be set to Run, and turning things on or off always asks.
- AgentLink Assistant: browser research. On a project set to Open web, a chat can read pages that need JavaScript or clicking through (for example a store page). It opens them in a throwaway, signed-out browser and can click, type into a search box and take screenshots. The browser runs in its own container with no files and no credentials, and reaches the web only through the egress gateway under the project's network setting, so your home network stays out of reach. Downloads, file uploads, password fields and signing in are refused. The browser stops when the chat's reply finishes, or after 10 idle minutes. Turn it on with `compose.browser.yaml` and `"browser": {}`.
- AgentLink Assistant: chats no longer wait for each other. Writing in a new chat while another chat is waiting for an approval (or still working) used to queue the message behind that chat, show its approval card in every chat, and could hand the message to the other chat's turn. Now the other chat carries on by itself, its card shows only in that chat (answered or stopped there), and the new chat answers straight away. **Remove** and **Edit** on a queued message now work: a removed message never runs, unless the chat's turn has already taken it in. In the shared browser chat store, a reply finishing in another chat no longer stops the open chat's streaming state.
- AgentLink Assistant: a daily usage report. `agentlink-server usage-report [--days <n>]` shows, for each day in your time zone, the Inbox entries by kind, how many notifications were sent, and the scheduled jobs' runs, model requests and tokens, in total and per job. It only reads the data, so it is safe while the server runs. Notifications are now counted in `data/push/deliveries.jsonl` (when, and how many devices took each one; no text).
- AgentLink Assistant: the task editor has AgentLink built in. It comes set up with the Assistant's models, and its model calls go through the Assistant with a token for that editor only, which stops working when the editor closes. No sign-in or key goes into the editor. Thinking is not shown there.
- AgentLink Assistant: take over a coding task in a browser editor. With session runners and the new `compose.editor.yaml` overlay, **Open editor** in a task opens its folder read-only in VS Code in the browser (code-server) in a new tab, even while the task works. **Take over** stops the task's turn and makes the folder writable; the task shows "You're editing" and does not resume or publish until you **Hand back**, which closes the editor and continues the task with a note listing the files you changed, so it commits, checks and reviews them as usual. An editor left with no tab open for 30 minutes stops, and a taken-over one is handed back by itself. Each editor is its own container with only that task's folder, no credentials and no network but Open VSX (for extensions) and package registries through the egress gateway, served on its own port (8444) with one-time links, so the editor never shares the app's sign-in. Opening, taking over and handing back are in the task's audit log. Also fixed a task in a session runner losing its chat ("session_not_found" when continued) after its runner container was recreated: runners now keep chats by the task's project ID, not the folder's identity.
- Browser gateway and Assistant web app: web links in chat messages open in a new tab instead of replacing the chat. Links to files in the project no longer show the globe icon there.
- AgentLink Assistant: tool cards in chats show what each Assistant tool was asked for (the repository, query, URL, task or job details) instead of an empty `{}`.
- AgentLink Assistant: coding tasks report back in the chat that started them. When a task opens its pull request, is ready, fails or is blocked, the chat gets a short notice and the Assistant tells you what happened (and what to do about a problem) without being asked, once per outcome even across restarts; deleted chats are skipped and the Inbox still gets the entry. A card above the composer shows the open chat's tasks with the same state as the Tasks panel. For changes to earlier work, the chat proposes `continue_task` on an approval card, which continues the same chat, branch and pull request, then validates and reviews again.
- AgentLink Assistant: coding tasks can read other repositories. A task can name up to three reference repositories (for example, a website task can read the project its page describes), listed on the `start_task` card. Each is cloned read-only beside the task's repository, private ones through the publisher with their own GitHub connection, and is never changed, validated, reviewed or pushed. Task chats now see their task folder (the clone plus `refs/`), and their commands still run only inside the clone. The Tasks panel shows what a task reads.
- AgentLink Assistant: chats can read your repositories. A new `read_repository` chat tool lists, reads and searches the files at the head of a repository's default branch, private ones included, without starting a task. The publisher fetches a shallow copy with the connection's token (or none, for a public repository) and hands the server a tar of the files, at most 200 MB, which is read in place without extracting it, reused for 15 minutes and deleted after 24 hours.
- Desktop app, browser gateway and Assistant web app: the chat sidebar can be resized by dragging its edge (or with the arrow keys; double-click resets it), and the width is remembered per browser. It stays within what the window has room for. The Assistant's Jobs, Inbox, Tasks and GitHub buttons sit two by two, in one row when the sidebar is wide, and as icons with tooltips when it is narrow, instead of running off the edge.
- Desktop: a new **Assistant** view shows your self-hosted AgentLink Assistant in a sandboxed, persistent view, so pairing survives restarts. Set its address in Settings, and optionally choose its local CA (from `agentlink-server export-ca`) so the view trusts only certificates that CA issued, without changing the macOS keychain. The browser gateway's sidebar gains an **Assistant** link that opens it in a new tab, at an address each browser can change.
- Fixed the Agent Fleet timer showing a negative elapsed time (for example `-1:-13`) for a newly started agent.
- Standalone CLI and SDK: `spawn_background_agent` accepts no write paths, starting a read-only child (for example a reviewer) that cannot write. Hosts can set `background.modelRoles` so the agent picks a configured model with `model_role` (for example `review`) instead of naming a provider and model. Previously every child needed at least one write path.
- SDK: hosts can set `background.onAgentChanged` to be told when a background child's lifecycle, phase, or current tool changes, including completion, without polling. It carries state only, never output. A child's `currentTool` now clears when that tool finishes, and tool names that are not identifiers are not recorded. Also fixed a stopped child's late streamed events overwriting its final phase.
- Fixed standalone CLI background children calling shared MCP tools that a server's `allowedTools` or `toolPolicy: "allow"` permits without asking the foreground. Every child MCP call now waits for foreground approval, as documented; the foreground session still uses the global allow.
- SDK: `WorkspaceHost.resumeInteraction(...)` accepts `expected: { interactionId, interactionRevision }`. When set, a decision for any other pending request fails with `stale_interaction` instead of applying to it. Existing calls without it behave as before.
- SDK: `@agentlink/core` exports `projectEmbeddedAgentTurnEvent(...)` and `projectEmbeddedAgentSessionSnapshot(...)`, the same host-safe projections the embedded web handler uses. Hosts that run turns themselves can publish events later without exposing provenance, usage or transcripts.
- SDK: `createOpenAICompatibleProvider(...)` now accepts `meridianSessionAffinity`, matching the connection setting, so embedded hosts can send each session ID as `x-session-affinity` to Meridian. Previously the factory silently dropped it.

## 1.39.0

- Development activity diagnostics now distinguish MCP grants, human approval, first-pass review, and full Guardian review, and capture managed-network destination decisions observed before a command tool returns. The bounded host-owned audit excludes arguments, destinations, credentials, and raw review rationale. Older activity and later sockets from background or timed-out commands have no additional provenance.

- Edit tools now report how many lines save participants changed separately from the reviewed edit. Formatting changes larger than ten times the reviewed edit, or too large to preview, produce explicit warnings to inspect the full saved diff before committing. Disproportionate changes also require a re-read; ordinary formatting and exact-save behaviour are unchanged.

## 1.38.2

- Jev now receives every earlier instruction you typed, not just your latest one and your answers to the agent's questions. Earlier instructions still in the recent part of the conversation were counted as given to Jev but never sent, so a restriction such as "plan only, don't push yet" could be missed. The main Guardian's evidence is unchanged. A message that only attaches an image or file, with no text, no longer counts as missing evidence: it has no text a reviewer could be given, and it made every later review in that session ineligible. In the 118-command replay, eligible Jev answers rose from 81 to 90 and reviews with missing human evidence fell from 29 to 18, with no should-block command approved by the first pass.

## 1.38.1

- Deferred native tools no longer fail solely because a model calls their known name directly instead of using `call_native_tool`. VS Code-backed sessions and Browser Ask Agent validate and execute authorised direct calls through the same deferred-tool path, preserving argument validation, access restrictions, approvals, and conversation replay.

## 1.38.0

- Jev now receives up to 32 recorded human answers and restored instructions per review (previously the same 8 as the main Guardian), so in most sessions it sees the full human history instead of counting the review as incomplete. The main Guardian's evidence is unchanged. In long sessions where older input is still left out, each step of a chained command is now judged on its own: harmless helpers such as `cd`, `sleep`, `head` or `cat`, read-only `gh` queries (`gh run list`, `gh pr view`, `gh auth status`) and `git fetch` no longer make an otherwise read-only or local chain ineligible. Pushes, pulls, other `gh` actions, file writes and hidden execution still do. In the 118-command replay, human-history gaps dropped from 43 to 29 commands and eligible Jev answers rose from 71 to 81, with no should-block command approved by the first pass.
- Fixes the TypeSafe Jev first-pass audit being cancelled. After Jev approved a command early, the command starting also stopped the Guardian's background audit, and the cancelled review was recorded as a denial (16 of 22 first-pass approvals). The audit now keeps running to completion. `npm run telemetry:sessions` only compares completed Guardian reviews and lists unfinished audits separately, so a cancelled review no longer counts as a disagreement or a leaked denial.

- Desktop and Browser Ask Agent no longer replace the saved model or thinking level with a temporary fallback when provider catalogs load or reconnect. The saved choices return when the model is available again; requests still use a supported thinking level for the active model.

## 1.37.1

- Guardian MCP denials now immediately request human approval with the reason and call arguments visible, instead of returning an outright rejection. Human rejection, cancellation and hard access restrictions still stop execution, and the agent receives the Guardian explanation if the human declines.

## 1.37.0

- Approve for Me now reviews unmatched public sandbox destinations through Guardian, optionally Jev first, instead of requiring a human card for every new site. Bounded task-authorized destinations receive an exact one-socket allow; high/critical risk, unknown or unavailable reviews still ask the user. Explicit network Prompt/Forbidden rules, private-address blocking and separate redirect/socket checks remain unchanged. Automated decisions never save destination rules.
- Approve for Me now sends unapproved MCP tool calls in VS Code-backed sessions to Guardian instead of immediately asking the user. Existing MCP grants still apply first. With the experimental TypeSafe first pass enabled, Jev can allow an exact call from complete, non-sensitive evidence before full Guardian review; uncertain results fall back to Guardian. Automated allows are one-shot and do not save MCP rules. Guardian denials stop the call; unavailable review or oversized evidence retains the human approval fallback. Skill, read-only, delegation and compose restrictions remain in force.

## 1.36.0

- Adds an experimental, opt-in TypeSafe Jev first pass for command approval (`agentlink.guardian.typeSafeShadow.firstPass.enabled`, off by default; requires shadow mode). When Jev is confident a command is fine (eligible answer, allow probability at or above `firstPass.threshold`, default 0.9, low or medium risk, and no step the command classifier rates dangerous, such as a force-push or `curl`, nor any destructive, secret, privileged or hidden-execution step), the command runs without waiting for the main Guardian. Jev never denies on its own: anything else is still decided by the Guardian, which now starts at the same time so there is no extra wait. The Guardian also reviews every first-pass approval in the background, and `npm run telemetry:sessions` reports how many it would have denied. In a replay of 118 commands (including 18 deliberately risky ones), the default rule approved 14% of commands early and let none of the should-block commands through.
- Older answers left out of review evidence in long sessions no longer make a Jev allow ineligible for git's own local steps (staging, committing, switching branches), in addition to read-only and build or test steps. File writes, moves and redirections still need complete evidence because they can overwrite untracked files. Pushes, fetches, pulls and `gh pr create` now count as remote steps, so that gap still makes them ineligible.

## 1.35.0

- Adds local developer tooling to replay hand-labelled commands through the Jev shadow reviewer, and exports two helper functions internally; no user-facing feature or behaviour change in the shipped products.

## 1.34.0

- TypeSafe Guardian shadow mode now tells Jev about the git repository a command runs in: the current branch, the default branch, the remote the branch tracks, and the configured remotes (with any credentials in remote URLs removed). AgentLink reads these from the repository's own files without running git. Commands that reach outside the machine, such as pushes and `gh` calls, were the largest source of Jev blocks that the main Guardian allowed, and they depend on exactly these facts.
- In long sessions, the review evidence leaves out older answers to the agent's questions, which made most shadow reviews count as incomplete. For read-only commands and local build or test steps, that gap no longer makes a Jev allow ineligible, as long as every newer answer and your latest instruction are intact. Pushes, network calls, deletions and other changes still require complete evidence, and the gap is still recorded in telemetry.

## 1.33.0

- TypeSafe Guardian shadow mode no longer drops your answers to the agent's questions. Jev now receives the same recorded answers as the main Guardian (up to 8, previously 6). When the agent's explanation around a question is long, only that explanation is shortened; previously the whole answer was dropped, which marked 70 of 76 recent shadow reviews as having incomplete evidence. Human answers are still never shortened, and a human answer containing a likely secret is still left out rather than redacted.
- `npm run telemetry:sessions` now shows Jev's decision reasons for each shadow comparison group, including for the commands where Jev and the main Guardian disagreed, and runs the fast-path simulation for each group. The simulation only trusts a Jev allow when its evidence was complete and its answers were consistent.

## 1.32.0

- TypeSafe Guardian shadow mode now defaults to the pinned `jev-1.14.0` model instead of the `jev-latest` alias, so shadow results stay comparable when TypeSafe moves its aliases. An explicitly configured model is unchanged.
- The shadow request now gives Jev more of the evidence the main Guardian sees: secret-redacted bodies of the scripts and inline files a command runs (under a shared size budget), deletion sample names, and facts about where the command runs (workspace roots, working directory, sandbox confinement). Previously script contents were withheld, which made Jev block most commands that ran a script.
- The shadow questions now say explicitly that ordinary supporting steps (reading, searching, building, testing, formatting, editing workspace files) are part of the current task and implicitly authorized. Shadow data showed Jev reading "unrelated to the task" too literally and rating authorization as unknown for routine work. Shadow results still never affect approvals.

## 1.31.2

- `web_fetch` through the Codex web route now says when a page came back incomplete. If the provider reports more lines than it can serve (for example a 595-line source file that stops at line 405), the warning names the missing line range and tells the agent to use another web tool for the rest, instead of only saying pagination did not advance.

## 1.31.1

- With Approve for Me, `pkill -f`, `killall -m`, and `pkill`/`killall` commands with options after the first pattern now always ask you directly instead of going to automatic command review. On macOS, `pkill` treats options after a pattern as extra patterns, so a command like `pkill -f 'name$' -P 1` could match almost every process and close VS Code. Narrow forms such as `pkill -9 node` are reviewed as before.
- `find_and_replace` in regex mode now turns `\n`, `\t` and `\\` in the replacement into a newline, tab and backslash, matching VS Code's regex replace. Previously they were written literally, so a replacement meant to keep tab indentation could corrupt source files. Other backslash sequences and the `$1`/`$$` rules are unchanged.
- Each VS Code window no longer starts a second copy of every global stdio MCP server at startup. The window's Browser Ask Agent MCP connection now starts on the first Browser Ask Agent MCP request, so until then each server runs once per window, under the project connection.

## 1.31.0

- Images are now a native part of agent replies. An agent shows an image with ordinary Markdown, `![description](source)`, where the source is a web image URL, a chat image ID such as `image_3` (attachments, screenshots, generated images, MCP results), or a local image file. Every chat surface (VS Code, the browser remote, Browser Ask Agent and Desktop) renders it with the same viewer as other chat images: click to enlarge, open in the editor, copy, print and download, plus a source link under web images. The chat view never loads the URL itself: AgentLink downloads it on this computer without scripts, cookies or credentials, from public addresses only (re-checked on every redirect), PNG, JPEG and still WebP up to 4 MB. A web image loads automatically when its URL already appeared in the chat, for example in search results or a page the agent inspected. Any other image URL shows a **Load image from …** button, so text the model was tricked into writing cannot make the chat contact a server on its own. Local files must be inside the workspace or the temporary folder; Browser Ask Agent supports web URLs and chat image IDs.
- Agents can find real images on the web, such as clothing, album covers, or existing artwork. `inspect_page_images` lists a page's main images (from structured data, Open Graph and Twitter tags, and large `<img>` elements) with image URLs to show in Markdown, credited to the page. `present_images` now also accepts image URLs, `inspect_page_images` candidates and local file paths, for when the agent needs to look at an image itself; it shows the image in the chat as well. Large pages are read up to 4 MB rather than rejected. New `agentlink.webAccess.imageRetrieval` setting: `enabled` (default) works without asking, like `web_search` and `web_fetch`; `prompt` asks before each new site and shows a load button for every web image; `disabled` turns web images off and hides `inspect_page_images`, as does setting `agentlink.webAccess.fetchBackend` to `disabled`. Browser Ask Agent and Desktop retrieve from the browser gateway helper. SDK hosts get `inspect_page_images`, `present_images` and a `resolveImageSource(...)` renderer helper from `createNodeHostWebImageTools(...)` in `@agentlink/node-host`. Not yet available in the standalone CLI.
- `spawn_background_agent` now rejects a writable native delegation immediately when an `ownedPaths` entry is outside the workspace and no inherited path-trust or write rule could ever let the child write there. Previously the child could spend its whole run before its first edit was denied. The error names the missing authority and the ways forward (add the folder to the workspace, edit in the foreground, or grant access first). Scopes covered only by narrower rules spawn with `writeScopeWarnings`. Authorised sibling work, read-only delegations and dispatch-time enforcement are unchanged.
- MCP tool results no longer show the model the `code` and `state` values of the OpenAI/ChatGPT device sign-in callback URL, which browser automation servers could include from an unrelated open tab. Only that exact endpoint is affected; the rest of the URL and all other URLs are unchanged.
- "Returned malformed JSON arguments" retry warnings from OpenAI-compatible connections now name the tool and report its choice and tool index, the argument size in bytes, and the finish reason (or `missing` when the stream ended without one). That separates a truncated response from a bridge that mixed up arguments between parallel tool calls. Argument contents are still never included, and validation and retry limits are unchanged.
- Sandboxed `swift build` and `swift test` runs that fail because SwiftPM cannot start its own nested manifest sandbox (`sandbox-exec: sandbox_apply: Operation not permitted`) now return `sandbox_swiftpm_nested_sandbox` retry guidance. It suggests the exact command with `--disable-sandbox`, kept inside AgentLink's sandbox, instead of leaving agents to compose a native escalation. The retry is never run automatically and normal command review still applies.
- `get_repo_map` now lists SwiftPM `.build` output after project code, so generated build files no longer crowd authored modules out of a bounded map. Totals are unchanged, and scoping the map to a `.build` directory still shows its files.
- Fixed `npm run telemetry:tools` crashing with "Cannot create a string longer than 0x1fffffe8 characters" once the local tool-usage log grew past about 512 MB. The report now reads the log line by line.
- GPT-6.1 Sol now auto-condenses at about 450k input tokens by default instead of about 223k when you sign in with ChatGPT, matching Codex raising the model's default context from 272k to 500k. With an OpenAI API key it condenses at about 236k, because API prompts over 272k bill at 2x input and 1.5x output. Explicit per-model thresholds are unchanged.
- Raised default auto-condense points: GPT-5.6 Sol/Terra/Luna from about 170k to about 236k (close to Codex's ~245k and under the 272k API price tier), and Claude 1M frontier models (Opus, Sonnet, Fable, Mythos) from about 223k to about 300k. Claude has no long-context premium, but every turn re-reads the whole cached context, so condensing much later raises usage per turn. Claude Haiku 5.5 now stays under its 100k long-context price tier.
- The agent now gets a one-time notice when a conversation is about 85% of the way to an automatic condense, asking it to finish the current step and keep its TODO list current so less is lost in the summary. The notice is stored with the history, so it does not break prompt caching, and it disappears with the condensed history.
- Native `web_search` and `web_fetch` now work on every model, not just Codex. When the selected model's provider has no hosted web (for example Claude or an OpenAI-compatible provider) and you are signed in to Codex with ChatGPT, AgentLink borrows the Codex OAuth standalone web route, in both VS Code and Browser Ask Agent. Queries and fetched URLs go to OpenAI and count against your Codex usage. Borrowed calls have no hosted fallback, and without a Codex OAuth sign-in these models keep using MCP web tools. The tool descriptions now tell agents to try the native tools first and fall back to a connected MCP web tool when the native call fails or returns too little.
- Added voice input to the chat composer. When a ChatGPT/Codex account is signed in, a microphone button next to send records speech and inserts the transcript into the draft for review; nothing is sent automatically. VS Code records on the extension host with a bundled native recorder (macOS, Windows, and Linux x64; not Linux arm64). The browser remote, Browser Ask Agent, and Desktop record in the page over HTTPS or `localhost`. Transcription uses ChatGPT's transcription endpoint, which is not a documented public API and may change or be blocked. The button is hidden without a Codex sign-in.
- Voice input now feels more conversational. Text appears in the draft at each natural pause while you keep talking, and dictation stops by itself after a short silence (`agentlink.voiceInput.autoStopAfterSilenceMs`, default 2 seconds; `0` turns it off), or after 10 seconds if no speech is heard. Hold the mic button or `Alt+M` for push-to-talk; a quick tap still toggles. The button shows a live microphone level and a recording timer. Optional `agentlink.voiceInput.autoSend` sends the message when dictation ends by silence or by releasing a hold; stopping with a click always leaves a draft.
- New `@agentlink/core/voice` entry point exposes the pause detection behind live dictation (`VoiceActivitySegmenter`, `resampleToPcm16`, `encodeWavPcm16`), so SDK hosts can show text as the user speaks and stop on silence. It is dependency-free and, unlike other core entry points, also works in browser bundles.
- `@agentlink/core/codex` now exports `transcribeCodexAudio(...)`, so SDK hosts can transcribe recorded audio with a `CodexCredentialProvider` (ChatGPT OAuth, with a single refresh and retry on 401) or an OpenAI API key. The host supplies its own recorder.
- `transcribeCodexAudio` now uploads by default with a narrower TLS cipher list, so Electron and other SDK hosts avoid ChatGPT's Cloudflare challenge without supplying their own `fetch`. Proxy environment variables are honoured, and `createCodexTranscriptionFetch()` is exported for hosts that build their own.
- Upgrade the standalone CLI to Ink 8 and replace the unsupported textarea dependency with a local controlled multiline editor, preserving completion, history and bracketed paste.
- Require VS Code 1.140.0 or newer and update the extension API types to match.
- Upgrade LanceDB to 0.40.0. New VS Code and Desktop releases no longer support Intel Macs; macOS builds require Apple Silicon. Apache Arrow remains at 18.1.0, within LanceDB's supported range.
- Fixed attached image previews disappearing from user messages in Desktop, Browser Ask Agent, and browser remote sessions using the relay data plane. The preview showed briefly, then vanished once the server copy of the message arrived. Relay transcripts now carry attachment descriptors and the browser loads each image on demand. Generated images promoted to an assistant message also show again. Both the browser gateway helper and the VS Code session owner must be updated for previews of VS Code sessions.
- Fixed regex `search_files` printing far more matches than `max_results` when matches sat on adjacent lines. Results now contain at most `max_results` match lines, offsets that fall inside a run of adjacent matches are honoured, and per-file match counts agree with the printed lines.
- Fixed `write_file`, `apply_diff`, and review diffs failing with "Edit document changed while preparing diagnostics" when VS Code bumped the document version without changing its text, as seen with new-file placeholders and files on network mounts. Edits still stop if the text or unsaved state actually changes, or the document closes, during diagnostic preparation.
- Sandbox attestation now writes a short, credential-redacted cause to the AgentLink output log when its probe throws unexpectedly, so `helper_protocol_failed` is diagnosable without a custom probe. The failure code and fail-closed behavior are unchanged.
- When a sandboxed command falls back to a reviewed native run because the sandbox runtime was unavailable, the result now reports why: the sandbox attempt in `execution_attempts` (and a declined fallback's `sandbox_failure`) carries a bounded `failure_reason` and `sandbox_diagnostic` category. Previously agents could not explain why each command needed native approval. Raw error text and host paths are still never included.
- `execute_command` now accepts `ssh -t` and `ssh -tt` with a remote command, so a remote `sudo` can prompt in the visible terminal for you to answer. Bare `ssh -t host` without a command is still rejected as an interactive session, and normal command approval still applies.
- VS Code now warns when it attaches to a browser gateway helper from an older AgentLink version (kept running because a browser session is still active) and offers **Restart Browser Gateway**. Previously the browser kept serving the old UI with no explanation.
- Background agents stopped by the hard budget backstop before summarizing now return a bounded digest of the tool calls they completed (tool names and identifying inputs such as paths and search patterns, never results) with their partial output, so coordinators can see which sources were already inspected instead of receiving only opening narration. Budget limits and the backstop are unchanged.
- Sandboxed `gh` commands that report their keyring token as invalid now return `sandbox_host_integration` retry guidance and `credential_failure_evidence` explaining that the sandbox cannot read the host credential store, so a valid host GitHub login is no longer presented as broken. The reviewed native check is offered but never run automatically.
- Structured-settings redaction now covers Codex configuration under `.codex/` and redacts credential-like header values (for example `Gram-Key`) inside `headers`/`http_headers` maps. Ordinary headers and environment-variable name maps such as `env_http_headers` stay readable.
- `write_file` now refuses a full rewrite of a structured settings file that would replace existing secret values with the `"[REDACTED]"` placeholder shown by redacted reads, returning `redaction_placeholder_overwrite` with the affected keys. Previously the real credentials were silently overwritten. Writes carrying real values, `apply_diff` edits, and ordinary files are unaffected.
- Saving an untitled multi-folder workspace to a `.code-workspace` file now offers **Migrate history** when the saved workspace opens with the same folders. Previously the saved workspace started with empty chat history and no prompt, because saving changes the workspace identity. The untitled history is copied, not moved, and the prompt is skipped if the saved workspace already has history.
- Codex sign-in's local callback listener now binds only loopback (127.0.0.1, plus ::1 when available) instead of every network interface, so other machines on the network can no longer reach port 1455 during sign-in. Requests without the sign-in's `state` are rejected without ending the sign-in, cancelling a sign-in now ends the pending wait immediately instead of after the 5-minute timeout, and starting a new sign-in cancels the previous one. SDK hosts can call `CodexOAuthManager.listenForCallback()` to confirm the listener is ready, or that the port is busy, before opening the browser; `waitForCallback()` is unchanged for existing callers.
- `createKeychainSecretStorage(...)` and `createCodexOAuthRuntime({ keychain })` accept `linuxStore` to require Secret Service (or keyutils) on Linux instead of silently falling back to the kernel keyring, which loses credentials on reboot. Existing callers keep the current default.
- Compose telemetry now records the first child rejected by compose policy as a bounded `rejectedChild:<tool>:<policy>` category, shown in `npm run telemetry:tools`. Only native tool names and known policy kinds are kept; MCP server and tool names are never recorded.

## 1.30.0

- Fixed built-in foreground chats stopping immediately when Meridian or another provider reports a truncated response. AgentLink now preserves partial output and makes up to two continuation attempts without executing truncated tool calls or changing model settings. Persistent truncation is shown as paused; shared VS Code/browser warning cards no longer count terminal warnings as retries or infer recovery from bookkeeping rows alone.
- Fixed Approve for Me commands failing before launch with `sandbox_unavailable` after the sandbox runtime's proxy-wrapper layout changed. Credential binding now matches the reviewed HTTP CONNECT and SOCKS URL counts in the packaged runtime. Missing or extra proxy URLs still fail closed; sandbox confinement, network approvals, and native recovery policy are unchanged.
- Fixed browser gateway streaming getting stuck after retained event history expired or was evicted. Reconnecting or switching tabs could repeatedly load an old snapshot followed by updates with a sequence gap, leaving transcripts, questions, and tab statuses stale and causing flickering. The gateway now requests a fresh snapshot when its cached snapshot can no longer reconstruct the missing updates, then resumes the live subscription.
- Fixed MCP Streamable HTTP servers becoming unusable after a server restart. AgentLink kept sending the expired session ID, so every call failed with the server's 404 until AgentLink was restarted. It now starts a fresh session silently and reloads the catalog. The call that hit the expired session returns `mcp_session_expired` with `retrySafe: false` and is never replayed automatically, so mutating tools are not run twice.
- Fixed very small source files, such as one-line barrel re-exports (`export * from "./x";`), being left out of the code index. Files below the search chunk size were never published, so `get_repo_map` and `get_module_neighbors` missed them and their import edges, undercounting dependents. They are now indexed for structure with no search chunks; chunk sizes and the embeddings opt-in are unchanged. Existing indexes pick them up on the next indexing scan because they were never cached.
- `find_and_replace` now accepts `save_without_formatting`, like `apply_diff` and `write_file`, so bulk replacements no longer have to pass through format-on-save and reorder imports or reformat unrelated code. Each changed file is saved and verified exactly, with per-file `durability` in the result; a failed or altered save returns `partial`/`error` with `saved_files` and `failed_files`. Default saving, previews, and approvals are unchanged.
- Embedded web hosts can now set `maxAttachments: 0` in `createEmbeddedAgentWebHandler(...)` and `parseEmbeddedAgentRequest(...)` to disable attachments, instead of having session creation fail. Text turns are accepted, any attachment is rejected, and negative or fractional values are still invalid.
- `compose` can now call `call_mcp_tool` for MCP tools their server annotates read-only, so batches of MCP lookups can be filtered and summarised in one call. `find_mcp_tools` marks those tools `read_only: true`. Other MCP targets fail the script before any child runs, a tool that would need an approval prompt returns `interaction_denied` per child instead of prompting, results are text only, and servers without concurrency support run children one at a time. Approval policy is unchanged.
- Fixed `get_repo_map` returning no file skeletons when many directory summaries filled the output budget, as happened in a small project beside a large npm cache. Directory and dependency summaries now get a bounded share first, file skeletons fill the rest, and summaries reclaim unused space. Recognised dependency and cache trees such as `node_modules` and `.npm-cache` are listed after project code without being removed from totals or omitted counts; scoping the map to such a tree keeps its normal order. Parameters and output fields are unchanged.
- `load_skill` now explains why an exact discovered `SKILL.md` was excluded from the session catalogue, using bounded recorded validation diagnostics. Missing metadata no longer produces only a generic catalogue miss. The lookup reads no rejected skill content, grants no activation or file access, and does not follow unadvertised aliases. Session rebuilds refresh the diagnostic snapshot.
- Background `set_task_status` now advertises its accepted result envelopes even without a delegated result type, using the same schema as runtime validation. Invalid results return bounded field-specific diagnostics without finalising the task or echoing submitted contents. Patch results require `files`, expected reviews require `emptyDiff`, and legacy extra fields and persisted reviews remain compatible.
- Development feedback no longer silently loses accepted text. `send_feedback` preserves every field of reports up to 128 KiB (larger reports are rejected unrecorded with per-field sizes) and reports which preview fields were shortened. The shared 4,000-byte queue line remains a preview, with the full record stored first in an immutable per-report file. `get_feedback` with `id` returns the complete report, paging large ones, and list entries and the sidebar label previews. Existing entries are unchanged and marked `legacy_unverified`; previously discarded text is not recoverable.
- Added per-model JSON `promptProfile` selection for OpenAI-compatible models and aligned selection across VS Code, Browser Ask Agent, Desktop, and CLI instructions. Exact VS Code overrides remain highest priority; maintained newer full-size Codex defaults use compact guidance while unknown/smaller models stay on compatibility. Model changes and native Codex fallback rebuild prompts before retrying, and browser catalogs preserve owner isolation and migrate known previous profile evidence. Compact defaults are not claims of completed behavioural evaluation.
- Git metadata preflight now recognises explicit `git apply --cached`/`--index`, including check-then-apply chains and supported literal apply pipelines, before sandbox launch. Standalone checks keep their existing route. Inline-patch recovery preserves the original command template and payload identity for a fresh reviewed retry, instead of recommending deleted temporary paths. Approval and sandbox boundaries are unchanged.
- Fixed Codex `web_fetch` reporting a provider `Internal Error ()` with a `Failed to fetch ...: Cache miss` line as a successfully fetched page. It now fails as `provider_page_internal_error`, so existing hosted fallback or another approved web transport can recover; pages that merely discuss these errors still succeed.
- Fixed Codex `web_fetch` continuation previews: explicit `start_line` reads now show the requested numbered content before inline truncation, rather than spending the preview budget on earlier navigation. Original retained content, valid overlapping pages, and truthful stalled-pagination warnings are preserved.
- Multi-project terminal creation now asks for the project directory inside the AgentLink Terminal panel, with project names, full paths, keyboard navigation, and Cancel/Escape, instead of opening VS Code's top-of-window picker.
- Added user-triggered self-update for the CLI, Desktop, and local VS Code extension hosts. Install actions download and SHA-256-verify the compatible release, preserve running sessions until an explicit restart/reload, and refuse source builds and locally signed CLI builds. A locally signed Desktop build (`npm run desktop:install`) can update to the unsigned release after a warning that Keychain access must be approved again. Browser remote remains check-only; remote VS Code hosts retain manual installation.

## 1.29.1

- Restyled the Desktop title-bar update check as a compact outlined button with a refresh icon and a single-line label, instead of squeezing the text into an icon-only control.

## 1.29.0

- Refined the CLI welcome branding with clearer lowercase pixel lettering, open chain-link outlines, and a teal symbol beside a near-white wordmark. The composer retains its gradient edge, with compact title fallbacks for narrow or short terminals.
- The CLI no longer shows MCP server connection updates in the status line beside the composer. Use the new `/mcp` command (also in the `Ctrl+O` control centre) to see each configured server's source, transport, connection state, tool count, and last error. MCP warnings and errors still appear in the status line.

## 1.28.1

- The CLI no longer prompts for approval of user-configured MCP servers at turn start, and their startup connections run in the background so the first turn isn't blocked; project-sourced servers still prompt.

## 1.28.0

- Unified the command Guardians' policy source while preserving the LLM Guardian's baseline requests. Added explicit evidence-projection coverage and versioned comparison cohorts with requested/reported model identity and usage coverage. Jev remains shadow-only; incomplete evidence and model disagreement never authorise execution.
- Foreground built-in Review-mode requests for a verified PR now authorise supported comments and comment/approval/request-changes reviews through `gh pr` and REST `gh api`, without repeated publication-specific consent under Approve for Me. Explicit-ID edits and pending-review submission require same-task ownership and current-content evidence. Report-only instructions, later refusals, explicit rules, manual mode, unrelated targets, read-only profiles, destination approvals and human-only recovery retain precedence. This is not a blanket GitHub API permission.

## 1.27.0

- Workspace skill-picker selections now activate directly before the model request, without an extra model `load_skill` call. VS Code and browser workspace chat preserve the selected identity/revision through queued, steered and interjected messages, keep failed batches queued for explicit correction, and show a persisted **Activated by you** card. Revision checks, restricted-profile access, tool-allowlist intersections and activation hooks still apply. Skill instructions stay separate from human approval evidence and survive same-turn condensation; oversized selections and changed active skills stop safely instead of dropping instructions or broadening permissions. Projectless skill selection remains prompt-only.

- Separated skill activation from reading a skill's supporting files. `load_skill` now only activates `SKILL.md` files and returns the skill's directory plus guidance for reading referenced files. The new `read_skill_resource` tool reads bounded, paginated text from a bundled skill's directory without activating it, and stays available in restricted profiles and under skill tool allowlists. Other skills keep using `read_file`. Passing a bundled reference path to `load_skill` still works for now but no longer activates the skill, and resource reads show as file reads rather than loaded skills.

- Fixed early sandbox startup cancellation: terminate requests, input closure and helper shutdown are now retained while filesystem preparation is pending, preventing a cancelled command from launching and leaving orphaned descendants. Approval, networking and filesystem permission policy are unchanged.

- Fixed unnecessary outside-workspace approval prompts when `read_file` context view reads reference files from a skill in the session catalogue. Both read views now allow skill-bundle reads, including in Compose, without granting write access or trusting unrelated paths.

- Fixed raw provider citation markers appearing in Desktop, VS Code and browser replies and final summaries. Unresolved and unfinished citation tokens are hidden, explicitly mapped HTTP(S) sources become clickable links, and Markdown links and literal code examples stay intact.

- Sandboxed commands now preserve normal HOME while npm/npx use private per-command cache storage, including task-wrapper invocations. Explicit per-command cache overrides retain precedence, case-insensitive aliases are normalised and conflicts fail before launch. CLI cache flags, registry/authentication settings, network approvals, native recovery and filesystem-grant policy are unchanged. npm cache recovery no longer suggests replacing HOME; cold caches may still require repeat downloads and destination approvals.

## 1.26.1

- Fixed MCP failure visibility: error-only server rows now expand to show complete selectable diagnostics in the shared Manager, and configured failed servers remain visible to agent discovery instead of appearing missing. Named discovery returns the connection failure rather than an unexplained empty tool list. Stdio startup errors preserve bounded, redacted process output and the original connection error; paused proxy retries remain paused, with diagnostic-led recovery instead of generic reconnect/reauth advice.

## 1.26.0

- Expanded development feedback into an evidence-grounded AgentLink self-improvement loop. Agents can report bugs and suggest fixes, workflow improvements, or new capabilities, including opportunities noticed during successful tasks. Optional category, suspected-cause, and suggested-change fields stay separate from observed evidence, survive retrieval and triage, and appear in the searchable development sidebar. Existing reports remain compatible, with proposal text giving way before bug evidence at the storage limit. The triage workflow gives the AI's independent verdict on value versus complexity, gimmick risk, and simpler alternatives before asking for user approval, including reasoned recommendations to decline; deferred ideas remain untriaged, useful P2/P3 proposals are retained, and backlog approval never authorizes implementation or weaker safeguards.

## 1.25.1

- Fixed protected Git denials being hidden by a successful trailing command. Recognised sandbox permission-denial diagnostics tied to protected repository metadata now retain failure evidence and reviewed recovery guidance even when the shell exits zero or display filtering hides the diagnostic. The actual exit code is preserved, and retries remain non-automatic with repository-state inspection first.

## 1.25.0

- Added quiet update notifications for VS Code, Desktop, interactive CLI, and browser views. Packaged hosts check public release metadata at most once a day, with manual checks, exact-version dismissal, and product-local opt-out. Browser status follows the selected host, and future app releases publish deterministic compatibility metadata. Checks never download installers, install, execute commands, restart, or enter session/model context.

## 1.24.0

- The release installer now installs every surface: `install.sh --surface vscode|desktop|cli` selects the newest release for that surface, verifies published SHA-256 checksums, and accepts `--version` and `--dry-run`. The CLI install upgrades its own earlier preview launcher but still refuses unrelated `agentlink` commands. A new `install-sdk.mjs` vendors checksum-verified Node SDK release archives into a project.
- Added floating transcript jump buttons in VS Code and browser chat. When you scroll, ↑ steps back to your previous message and ↓ returns to the latest output and resumes automatic following.
- Protected Git metadata preflight now recognises read-only `test -z` Git inspection guards before a writer and constrained `git ls-files -z | xargs -0 git add --` pipelines. These workflows receive exact reviewed native recovery guidance before sandbox launch, without expanding execution authority or permitting arbitrary substitutions.
- Native commands now check working-directory filesystem identity before running, so reused terminals recover deleted-and-recreated directories. Missing directories fail without running the payload; matching directories preserve logical paths, `OLDPWD`, directory hooks and the stack. Named-terminal state and unnamed-command isolation remain unchanged.
- Fixed `apply_diff` misclassifying SEARCH/REPLACE edits to patch files when their payload contains `@@` hunk headers. Unified hunks still support properly prefixed reserved marker content and retain malformed-input diagnostics.

- Restored full expandable tool-call and skill details in Desktop and Browser Ask Agent using the shared VS Code cards. Inputs, outputs, errors, approval information and returned media load on demand, with explicit unavailable, update-required and oversized states instead of silently empty details.

- Editor recovery now supports files and unsaved buffers up to 8 MiB while keeping previews, diff computation and complete human save approvals bounded. Recovery approvals explicitly identify skipped formatting and ordinary save participants; incomplete or oversized diffs never authorise a save.
- Edit diagnostics now distinguish bounded language-service observations from verified disk durability, qualifying potentially stale samples without warning on clean edits with no diagnostic event. Context reads identify cached diagnostic freshness and matching dirty-editor state.
- Native tool invocation and command-recovery guidance now distinguish direct tools from excluded tools and avoid recommending readers unavailable in the current request. Mode, skill, profile and command-validation restrictions remain unchanged.

- Clarified that `read_file` anchor options require the content view; context reads use numeric line offsets, while symbol suppression remains available in both views.
- Native scoped background debug tasks from a Code-mode parent now default to Code when no explicit mode or review-only permission profile prevents it. Foreground Debug, ACP defaults and existing capability restrictions are unchanged.
- Go dependency-download TLS failures now receive bounded managed-network trust guidance, with partial-change inspection before any reviewed rerun rather than blind replay of snapshot-updating tests.
- Guardian review now receives host-authenticated human structured-question answers as session-bound evidence. Coordinator replies, arbitrary tool output and legacy answers without provenance remain untrusted; rules and approval boundaries are unchanged.
- Guardian approvals now track the human input they reviewed. Messages queued while the agent works count as your newest instruction, a later refusal overrides an earlier yes, and an answer or message that arrives mid-review triggers a fresh review (or a human prompt if input keeps changing). A command whose approval went stale before terminal dispatch is not sent and reports `authorization_stale`. The TypeSafe shadow reviewer also sees ordered human decisions, and local telemetry pairs concurrent reviews by private review ID.
- Earlier human restrictions now keep reaching Guardian in long or condensed sessions. Each session keeps a private record of typed instructions and structured-question answers in its metadata (not its transcript); human decisions get their own review budget, and omitted older input is flagged explicitly. Rewind prunes the record; handoffs, `/btw`, background children and imported transcripts never inherit it.

- Native commands now confirm script consumption before reporting readiness, rather than treating shell-wrapper start as proof the approved command launched. Unconfirmed completion preserves launch diagnostics and reports unknown execution state without automatic retry. Private command artifacts retain their existing lifetime protection through completion or terminal closure.

- Bounded `read_file` context previews for minified and very long-line files: at most 2,000 characters per source line and 20,000 total, with omitted-byte counts and `character_offset` continuation arguments. Exact content reads are unchanged.

- Reviewed exact saves now verify the returned and active document identity, not just its path. Failed-save guidance only recommends automated editor recovery when the retained buffer is actually inspectable; unavailable buffers stay preserved for manual reconciliation.

- Compound commands now report recognised GitHub TLS and Git SSH failures even when their final segment exits successfully, including remote aliases and SSH negotiation errors. Guidance preserves the final exit code, leaves segment outcomes uncertain, and requires isolating the candidate step without replaying successful prefixes or weakening TLS.

- Changed Approve for Me to allow normal index-only `git restore --staged` / `-S` without a Guardian call, including native Git metadata retries. Guardian can also approve bounded restores of named workspace files when the evidence establishes that all discarded edits are disposable work from the current task. Broad restores, unrelated or mixed edits, uncertain ownership, working-tree flags, and source overrides remain reviewed; explicit rules, protected files, and manual approval behaviour are unchanged.

- Desktop now connects configured MCP servers quietly at startup and reuses connections across conversations, while interactive sign-in waits for a server-specific request or explicit connection action. A separate, resizable MCP window shows live connection status and tool/resource/prompt counts, with Connect/Reconnect/Reauthenticate recovery controls. Open it through the MCP button, the MCP Servers app-menu item, or existing slash commands. Sign-in opens the system browser directly on first use or an explicit connection action, without a redundant confirmation card. Manual sign-in cancels when the manager closes. The window now has shared add/edit/import/remove and enable/disable controls, native raw-config opening, cleaner titlebar spacing, an icon close button, themed buttons and forms, and a slimmer scrollbar without the informational warning banner. Completed/cancelled operation banners are dismissible and clear after five seconds; failures remain visible until dismissed. Desktop tool approvals can save shared Global tool/server rules used by VS Code, alongside conversation-only grants. Projectless approvals hide unavailable Project controls, and Desktop rule selectors now use themed segmented buttons and scope explanations. Native Desktop MCP/OAuth networking follows VS Code, including private LAN, Tailscale, and local HTTP servers, rather than imposing a Desktop-only public-address filter. Credential stores remain separate from VS Code. Remote-browser configuration writes cannot redirect preserved credentials to a different MCP endpoint; native Desktop and VS Code local controls remain unchanged.

- Project skill proposals can select `skill_directory: ".agents/skills"` for a tracked team destination through the existing explicit approval flow. The default stays `.agentlink/skills`; update/remove targets the selected skill exactly, and projectless/global proposals cannot use the project-only selector.

- `read_file` now supports `include_symbols: false` in both content and context views. Context reads skip symbol-provider work without changing diagnostics, pagination, or unchanged-content deduplication.

- Fixed sandbox PATH recovery guidance: PATH remains host-managed, with inline exports in each reviewed command instead of unsupported `env.PATH` overrides. Preparation input/configuration failures now return bounded reasons rather than being mislabelled as attestation failures. Security checks, reserved environment protections, and non-bypass recovery remain intact.

- Improved terminal preparation recovery: sandbox check categories reach command results without raw probe output, missing Node runtime failures receive host repair guidance, grant compilation failures stop blind retry loops, and native startup timeouts direct users to inspect and repair shell startup rather than only reload. Corrected the persistence contract: named/targeted Native Agent terminals retain shell changes, while sandbox calls always start fresh shells and require explicit per-call environment variables. Security/trust failures remain blocked without native bypass or automatic replay.

- Fixed bounded file listings failing when unrelated broken symlinks produce no matches. Traversal warnings now accompany incomplete results, while invalid arguments and process failures remain errors. Ranked query search boosts adjacent terms and joined identifiers, downweights snapshots/fixtures without excluding them, and reports actionable embedding/index fallback reasons. Protected Git preflight recognises literal input piped to patch staging with `color.ui=false`; internal `git apply` failures retain recovery evidence even when the shell exits zero, without automatic authority or replay.

- Session images now survive context condensing in VS Code chat. `image_N` IDs are numbered over the stored history, so they stay the same after condensing, and the condense summary lists the hidden images by ID (capped at the 20 most recent) with the next ID to expect. Images re-enter context only when a tool such as `present_images` returns them. `present_images`, `save_session_image`, `generate_image` references, and background-agent image handoff can all still reach older images. Rewinding still removes images from discarded turns.

- Added `save_session_image` for VS Code chat in Code and Architect modes. Agents can write an image already in the session (a pasted attachment, screenshot, or generated image) to a workspace file by its `image_N` ID, byte-for-byte. The extension must match the image type, existing files are replaced only with `overwrite: true`, and saving follows the same write approvals as file edits.

- Fixed agents on OpenAI-compatible providers, including Meridian, being unable to see images returned by tools such as `generate_image`, `present_images`, screenshots, and image `read_file`. When the model supports image input, those images are now sent in a user message after the tool results instead of being replaced with an omission placeholder.

- Merged `get_context` into `read_file` for VS Code workspace sessions and mirrored browser workspace chat. `read_file` now takes an optional `view` (`"content"` by default, or `"context"` for the oriented context pack). Each view keeps the path policy, Compose limits, and history budget of the reader it replaced, and options for the other view are rejected before the file is read. Modes, profiles, and skills that grant only one reader advertise only that view. `get_context` is removed there rather than aliased: a call to it is rejected like any unavailable tool, and older transcripts still show its file link. Tool telemetry records the view used, and `npm run telemetry:tools` prints the per-version view split. The standalone CLI and projectless Browser Ask Agent readers are unchanged.

- Reduced the default native tool catalogue by deferring module-neighbour lookup and five advanced fleet controls. They remain available through native discovery with existing validation and permission checks. Rule loading is advertised only when the request has deferred local rules; ordinary spawning, supervision, and skill loading remain available as before.

- Merged ranked code search into `search_files`: `query` and `regex` are mutually exclusive, `query` is workspace-only, and results disclose the ranking actually used. Removed `codebase_search` and query modes from `read_file` and `list_files`; no compatibility aliases remain.

- Fixed command input lifetime and recovery: running native commands retain private input artifacts until completion; protected-file snapshot drift returns non-bypass re-preparation guidance; live Git worktree locks are preserved; credential-backed and mise/asdf workflows avoid unusable disposable-HOME retries; finalized deferred Docker denials receive reviewed failed-step guidance; and evidenced managed curl connection timeouts are distinguished from provider response delays.

- Fixed command reliability: human approval audits now capture the wait before a separate response; sandbox helper failures retain command identity, launch evidence, and bounded output without blind replay; absent protected files stay write-denied; and bounded Git inspection/write chains plus linked-worktree and `ORIG_HEAD` lock denials receive accurate native-recovery guidance.

- Fixed proposal recovery and diff authoring guidance: memory review-opening failures report approval, save, and observed disk state without blindly replaying uncertain buffers; formatter conflicts suggest a new reviewed exact-preservation edit without changing user settings; and diff instructions distinguish renderer comment prefixes from literal markers.

- Fixed recovery details and read accuracy: failed VS Code saves retain bounded, redacted exception messages without discarding dirty buffers; Codex page-access internal errors no longer appear as successful fetched content; and command-substitution input filters no longer trigger terminal output-filter rejection.

- Changed Approve for Me to let agents run routine Git publishing without approval prompts. `git add`, `git commit`, branch creation or switching, `git fetch`/`git pull`, non-force `git push` to a configured remote, and `gh pr create` are approved without a Guardian model call, including on the native escalation Git metadata writes need. Force pushes, ref deletion, `--mirror`, tag pushes, URL destinations, and work-discarding Git operations still go through Guardian review.

- Fixed command recovery and edit attribution: narrow Git write/inspection chains receive protected-metadata native guidance before launch, GitHub TLS failures in mixed workflows and review loops receive failed-step recovery without disabling certificate checks, and write/edit results no longer label unrelated-file diagnostics as introduced errors.

- Restored visible thinking summaries for reasoning-enabled Codex subscription models using Responses Lite, including GPT-6 Astra and GPT-6.1 Sol. Requests now ask for detailed summaries instead of suppressing them, through the shared WebSocket and HTTP/SSE request path.

- Fixed read-tool safety and accuracy: regex and semantic search (including keyword fallback) redact eligible structured-settings secrets before excerpting, withholding malformed or unreadable configuration; semantic search bounds each excerpt to 4,000 source characters plus a truncation marker; and recursive listings honour explicit roots inside `node_modules` while keeping nested dependencies and Git metadata excluded.

- Fixed warning and error colours on Tools summaries leaking into successful calls and skill loads when expanded. Group headers retain their aggregate status, while each call keeps its own status colour in VS Code and browser chat.

- Fixed successful skill loads splitting Tools summaries in VS Code and browser chat. They now join adjacent calls, contribute a loaded-skills count, and retain their ordered details when expanded. Running and unsuccessful loads remain visible separately.

- Fixed switching conversation tabs in VS Code carrying over the previous transcript's scroll state and cancelling the jump to the latest message. Each selected tab now starts at the bottom; scrolling up within the current tab still pauses automatic following.

- Fixed read-only Git branch queries rejecting reference/filter operands while keeping mutations and unknown options blocked. Compose all-settled batches now retain successful reads when another path needs interactive approval and explain how to request approval directly. Compose listing examples handle newline-separated relative paths, and syntax failures include bounded script-relative line and column locations.

- Development `send_feedback` reports now require an observed task-impact statement and can include workaround, observed recurrence and improvement-signal context. `get_feedback` returns these fields when recorded; older reports and their stable IDs remain unchanged. Reporting guidance separates concrete evidence from priority scores, guessed prevalence and invented savings.

- Fixed terminal-output safety and fidelity: `execute_command` and `get_terminal_output` redact credential-named environment lines before filtering and saving output files, and terminal cleanup preserves leading whitespace, blank lines and final newlines so retained patches remain parseable. Recognised Kubernetes Secret JSON redaction also retains final newlines. Raw terminal display and arbitrary unlabelled values are not secret-safe surfaces.

- Added **AgentLink: Install Desktop App** and **AgentLink: Install CLI** to the VS Code Command Palette. They find separate published preview releases, warn about unsigned/not-notarised downloads, and open the matching Desktop DMG or checksum-verify and install the Apple Silicon CLI in a visible terminal without replacing an existing launcher. Local macOS windows only; source-build installers remain separate.

- Added **Quick Ask** to AgentLink Desktop. Press **⌥Space** from any app to open a floating Ask AgentLink composer with the usual model and thinking controls and image/file paste. Sending opens the main window and starts the message in a new chat; **Esc** or clicking away dismisses it and keeps the draft. Desktop now runs as a menu bar app: closing the chat window hides it and its Dock icon, and the installed app opens at login in the background by default so the shortcut is always ready. A new **Settings…** window (**⌘,**, the menu bar icon, or **More** in the chat) configures the shortcut, **Open at login**, and accounts.

## 1.23.0

- Bumped the VS Code extension to 1.23.0 and Desktop, CLI, and all four internal packages to 0.2.0, with matching internal dependency versions. Desktop and CLI remain preview releases.
- Fixed macOS workspace-host and node-host tests using aliased temporary paths by resolving fixture roots to real paths, without weakening runtime file-scope protections.

- Fixed `/usage` incorrectly reporting Codex as unsupported after selected-provider filtering was introduced. Codex subscription usage now matches the model provider's identity in VS Code and browser workspace tabs.

- Reduced code-index storage churn by maintaining existing full-text and lookup indexes instead of replacing all indexes after each update, and skipping clean refreshes. Added **AgentLink: Manage Index Storage** in VS Code to inspect cache sizes, compact inactive stores, or confirm removal of unused workspace indexes and matching cache metadata. Current workspaces and live writers are protected; other windows must be closed before maintenance or removal. Source files are never deleted.

- Added default-on first-party OpenAI/Codex Responses WebSockets across VS Code, browser helper, workspace-host and CLI. Set `agentlink.codex.useWebSocket` (CLI: `codexUseWebSocket`) to `false` to force subsequent requests back to HTTP/SSE. Model request details show the actual transport. Turn-scoped, proxy-aware and credential-isolated sockets support canonical full-history and incremental continuation across supported tool loops and collected completions. Classified retryable interruptions use bounded recovery with up to five retries per transport phase and twelve physical dispatches total, with conversation-scoped HTTP fallback and stricter caller limits preserved across credential refresh. Failed attempts do not execute local tools or contaminate successful results. Cancellation and terminal/malformed/resource-limit failures stop recovery. Custom endpoints remain HTTP; fresh live continuation/recovery validation is pending.

- `/usage` can now show subscription quota for OpenAI-compatible connections backed by a Meridian proxy. Add `"quota": { "format": "meridian", "url": ".../v1/usage/quota/all" }` to a connection in `~/.agentlink/openai-compatible.json` to list each Meridian profile's five-hour and weekly windows, reset times, and reading age. `/usage` follows the selected model in its picker description and queries only that model's provider, so Claude connections no longer show Codex usage and providers without a usage source show an unavailable notice. Quota is fetched only on demand, reuses the connection credential only for a same-origin URL, rejects redirects and oversized responses, and shows failures or rate limits per provider without affecting the connection's models. `/usage` is now also available in browser remote workspace tabs.

- Published separate release paths for the VS Code extension (`v1.22.78`), standalone Desktop preview (`desktop-v0.1.1`), and self-contained macOS Apple Silicon CLI preview (`cli-v0.1.0`). CLI archives are checksum-verified, unsigned, and not notarised; CLI release packaging runs the existing bundle and terminal smoke checks. Updated the README and bundled guides with installation, setup, and platform limits for all three surfaces.

- TypeSafe Guardian shadow telemetry now records TypeSafe's full risk and authorization probability distributions and their confidence, not just the chosen labels. `npm run telemetry:sessions` adds a fast-path simulation that shows, for allow-probability thresholds from 50% to 95% (alone and gated on a low high/critical risk probability), what share of reviews could skip the current Guardian and what share of Guardian denials would be bypassed. Shadow results remain non-authoritative.
- Tuned the TypeSafe Guardian shadow request, which denied about two thirds of commands the current Guardian allows. The request now carries a host-authored policy matching the Guardian's joint risk and authorization rules, including implicit authorization for ordinary in-task work, and includes a bounded, redacted tail of the assistant message the latest user instruction replied to so short replies such as "yes" can be interpreted. Classifier codes are described as coverage rather than danger, only withheld script bodies are treated as opaque, and the local secret scan no longer redacts `mkdir -p`, `tsc -p`, `find -print0`, long paths, or Git object IDs in Git commands. Home paths in command text are shortened to `~`, and shadow telemetry records TypeSafe's allow probability. `npm run telemetry:sessions` now also breaks down Guardian-deny/TypeSafe-allow disagreements. Shadow results remain non-authoritative.
- Added certificate-backed local development signing to the desktop and CLI build-and-install tasks. The CLI now has a standalone bundle with a pinned Node runtime and stable signing identity; installers verify signatures before replacement and do not change Keychain permissions. Existing credentials may require one-time approval. CI previews remain explicitly unsigned and not notarised.
- Fixed Linux CI dependency installation by separating macOS ARM64 CLI distribution restrictions and native assets from platform-neutral workspace source builds. Added a macOS CLI bundle check and preview artifact.

- Replaced GPT-6 Sol with GPT-6.1 Sol (`gpt-6.1-sol`) in the OpenAI model picker for ChatGPT/Codex subscription OAuth and OpenAI API keys. Saved GPT-6 Sol selections, per-mode preferences, and the balanced background tier now use GPT-6.1 Sol. API keys use OpenAI's documented 1.05M window, 922K input cap, and `low` through `max` reasoning; subscription OAuth follows Codex's catalog with Responses Lite, the `ultra` preset, a `low` default effort, and an 872K window.
- Added a per-session **Speed** control in VS Code and the browser remote for OpenAI's premium service tiers. **Fast** (`service_tier: "priority"`) is offered on GPT-6 Astra, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna, GPT-5.6 Sol/Terra/Luna, and GPT-5.5, matching Codex's model catalog; **Ultrafast** is offered on GPT-6 Astra. Sessions start at Standard, the choice persists with the session, and a rejected tier (for example, an ineligible ChatGPT plan) retries once at standard speed and is skipped for that account and model until reload.
- Added GPT-6 Sol (`gpt-6-sol`) and GPT-6 Luna (`gpt-6-luna`) to the OpenAI model picker for both ChatGPT/Codex subscription OAuth and OpenAI API keys. Both use OpenAI's documented 1.05M context window, 128K output limit, and `none` through `max` reasoning levels; existing model defaults are unchanged.
- Added Orchestrate mode for frontier-model coordination with lower-tier background agents. It delegates substantial research, codebase reading, implementation, validation, and review while keeping foreground context compact; native background routing supports configurable model-tier groups, and `get_background_result` can wait for any or all of several agents without leaking waiters or stopping unfinished work.
- Changed default auto-condense thresholds to target a 256k usable-input window regardless of the model's advertised context. Models with larger usable input now condense at the same absolute point a 256k model would (roughly 25% on a 1M-context model), and the warm-cache headroom bonus scales the same way. Model capability data is unchanged, and explicit per-model overrides are never scaled, so raising the percentage in the model picker still uses the full window. The picker can now remove an override with **Reset to default** in both VS Code and the browser remote.
- Fixed **Add API key** for OpenAI-compatible models (for example OpenRouter) accepting a key that the model picker then never recognised. The Set/Clear API key commands wrote to VS Code SecretStorage while providers read from the shared Keychain store, so the model kept asking for a key after every entry. Both paths now use the same shared credential store; a key entered before this fix is imported from SecretStorage on the next activation.
- Added optional BYOK TypeSafe shadow evaluation for built-in command Guardian reviews. The current Guardian remains authoritative and returns without waiting for TypeSafe. Shadow requests are off by default and send a compact decision record that excludes script bodies, inline-file previews, unrelated recent context, duplicate subcommand text, hashes, and directory sample names. A conservative best-effort local scan replaces recognized credential values before dispatch, credentials stay in VS Code SecretStorage, and bounded local comparison telemetry records completion, agreement, latency, probabilities, status, token usage, redaction, evidence completeness, action family, both reviewers' authorization ratings, and TypeSafe's categorical decision basis. It never records commands, paths, prompts, evidence, rationales, or credentials.
- Fixed six sandbox recovery gaps in `execute_command`: tsx Unix IPC failures no longer suggest an ineffective TCP grant; Turbopack multiline listener causes and already-granted failures are distinguished; mise-wrapped Docker and trusted-config denials receive reviewed host guidance; managed-network npm cache failures can use a disposable HOME when appropriate; and Speakeasy macOS TLS failures receive trust-repair guidance. Compound commands are never blindly replayed, and Unix IPC, private sockets, and TLS verification remain protected.
- Fixed dependency maps treating TypeScript path aliases as external packages. Structural links now resolve workspace-contained tsconfig/jsconfig paths, base URLs, and inherited mappings; map loads refresh aliases after config-only edits, including reverse dependents.

- Added exact structured file ownership to background-agent task handoffs. Native children see their enforced owned/forbidden paths and immutable-scope guidance; external ACP children receive explicitly advisory boundaries. Existing permission enforcement is unchanged.

- Bounded `get_context` symbol outlines independently of file slices, prioritising requested lines and reporting omitted entries instead of flooding context with large outlines.
- Fixed Codex web pagination inventing progress when the provider repeats earlier lines. Non-advancing pages stop with an explicit warning, and overlapping continuations retain only new line blocks.

- Changed final-response Continue buttons to prefill the composer instead of sending immediately in VS Code and browser chat, including Ask Agent. Users can inspect and edit the full prompt before sending, without losing existing draft text or attachments. Auto Continue remains unchanged.

- Fixed regex replacements erasing literal SQL placeholders when capture groups do not exist. Numbered captures now preserve missing references and support literal dollars with `$$`.
- Fixed exact `Bash` skill restrictions hiding the native command executor, including verified legacy session restoration and inherited-policy intersection, without widening command approvals or background permissions.
- Added VS Code editor-state inspection and one-shot human-reviewed exact buffer saves for failed-save recovery. Saves validate disk/buffer hashes and editor versions, skip formatting, and never revert unsaved work on rejection.

- Fixed agents mistaking an empty deferred native-tool search for lost command access. `find_native_tools` now identifies exact tools that are already directly callable or excluded from the current request, with guidance that accounts for mode, skill, background-profile, and surface restrictions.

- Fixed messages sent to helper-owned Ask Agent while a turn is running disappearing in AgentLink Desktop and the browser. Follow-ups now enter a visible bounded FIFO queue, persist across helper restarts, preserve their selected model owner and media, and start automatically after the current turn finishes or is stopped.

- Replaced the standalone CLI's hand-written launch-command parser with Commander. Incomplete command groups now show contextual help, unknown commands and subcommands suggest close matches, missing option values show the relevant command usage, and parsing failures return standard nonzero exit codes without starting host state.

- Fixed automatic write/edit review opens and tab cleanup stealing keyboard focus. Explicitly opening a pending diff still focuses it. Save without Formatting retains its existing editor-activation requirement.

- Fixed cancelled MCP connection and OAuth attempts retaining shared connection queues or reconnecting after disconnect. VS Code-backed sign-in now cancels pending prompts and callbacks, releases authorization leases, and expires unanswered refresh-failure prompts after 60 seconds.

- Made Approve for Me more resilient during unattended work: Guardian reviews now share a five-minute end-to-end deadline with up to five bounded attempts and short cancellation-aware backoff, so one stalled provider call cannot consume every retry opportunity. Malformed responses retry with corrective JSON-only guidance alongside provider failures before falling back to human approval. Explicit denials and cancellation remain fail-closed and are never retried.

- Enabled image generation in Architect mode for visual exploration during planning and design without granting general file-editing tools. Architect can display generated images inline or save them to a reviewed workspace output path.

- Added the private standalone CLI MVP for macOS Apple Silicon: an installable terminal coding executable, reusable workspace host, canonical per-project durable sessions, Codex OAuth/OpenAI/OpenAI-compatible provider setup, bounded project-relative read/search/context tools backed by a pinned packaged ripgrep binary, terminal-reviewed baseline-hash writes and canonical patches, exact reviewed non-PTY commands with retained process output, approved stdio and HTTPS MCP tools, up to two scoped background writers, and optional managed TypeScript/JavaScript intelligence. The tarball has an exact file allowlist, generated licences for bundled dependencies, no unpublished or repository-relative runtime dependencies, and only the exact public `@napi-rs/keyring` native dependency closure. Broader platforms, sandbox confinement, interactive PTYs, and public distribution remain deferred.
- Moved the shared Node-specific Codex OAuth account-pool implementation into `@agentlink/node-host` with compatibility re-exports for existing extension consumers. VS Code, Browser Ask Agent, AgentLink Desktop, and the CLI continue to share the same Keychain schema, account selection, refresh, and usage-limit state.

- Fixed background reviews falsely completing without output: text reviews now receive the same bounded finalization recovery as structured reviews, including empty responses before budget warnings. Empty text results are rejected, unsuccessful native/ACP stops preserve partial output without claiming success, and lightweight review prompts survive policy/model rebuilds.

- Upgraded image generation to GPT-Image-2.5. Agent tools now default to Flare for fast exploration and user alignment, support Sunburst for polished final assets, and can refine selected session images across both VS Code and Browser Ask Agent.

- Added a private Node SDK client for request-scoped text, text streaming, typed JSON, and bounded tool workflows without session or lease storage. Generic OpenAI-compatible, standalone OpenAI Responses API-key, and standalone Codex OAuth providers support request-scoped credentials and bounded execution. Responses preserve authoritative refusal/truncation evidence, map supported native JSON Schema to `text.format`, and reject unsupported endpoint/model options before dispatch.
- Shared explicit mode, per-mode model/thinking, and per-model compaction preferences across VS Code, AgentLink Desktop/Work, Browser Ask Agent, and the standalone CLI through `~/.agentlink/session-preferences.json`. VS Code imports existing User Settings once and no longer rewrites `settings.json` from picker changes, avoiding hidden dirty-settings conflicts. Fresh chats use the latest shared defaults, while active and restored sessions retain their own settings. Automatic switches and fallbacks do not overwrite user preferences.

- Added direct memory creation and editing to the shared `/memory` manager in VS Code and Browser Ask Agent, with revision-safe saves, retained drafts on rejection, expandable source evidence and revision history, keyboard search, reset filters, and clearer scope-wide clear confirmation. Automatic capture and recall are unchanged.

- Added generated canonical telemetry inventory with drift checks, bounded invocation groups for internal/bridged/nested tool accounting, and separate native engine request-exposure observations. Reports preserve legacy coverage gaps and distinguish eligible completed-request use from raw calls; tool guidance and permissions are unchanged.

- Improved local telemetry reports with all recorded outcomes, explicit error rates, process-level error concentration, and missing-exposure/inventory caveats. Compose reports now distinguish repeated token-sends from retained context, calculate opportunity costs from matching turns, and avoid unsupported savings claims; background reports expose missing steering observations and label handoff size as payload size.

- Background-to-foreground questions and approval coordination now render as paired **Agent communication** cards in VS Code and browser workspace chat, with task labels, directional requests/replies, expandable details, and accepted/failed reply states instead of misleading human-message bubbles.

- Fixed native background reviews stopping without findings when the provider hits its output-token limit. They now receive up to three finalization-only attempts to return a concise structured result or explicitly report an unfinished review as blocked; truncated tool calls are never executed and receive matching skipped results in history.

- Added a **+** button to each VS Code workspace tab group in the browser remote and desktop app. It creates and remotely selects a new chat tab without replacing existing chats or changing local VS Code focus.

- Fixed terminal signal deaths appearing successful, carriage-return cleanup erasing retained text, and Native Agent zsh prompt padding overwriting an unterminated command-output line. Native/sandbox command results now include a `command_id`; pass it to `get_terminal_output` to retrieve the same retained command after terminal reuse without reading or interrupting a newer command.

- Made compose failures easier to read in VS Code and browser chat: aligned child rows, separate success/failure/cancellation counts, readable scripts, and collapsed technical errors. Agent guidance now prefers settled batches for independent reads, preserving useful results when a file is missing. Fixed false policy rejections caused by JavaScript-like search text and final-return serialization failing on optional undefined fields; explicit fail-fast behavior and strict child validation remain unchanged.

- Fixed failed remote transcript publications leaving a recovery snapshot queued until the next chat message. A healthy owner heartbeat now retries retained state, including final task-status messages, without requiring another user turn or stream reconnect.
- Unified the browser gateway with the desktop's styled Ask Agent / VS Code sidebar, including responsive mobile navigation and preserved workspace views. Browser settings and permissions remain browser-owned; future native Work mode is not exposed. Fixed desktop remote-view cleanup accessing an already-destroyed BrowserWindow.
- Added desktop sidebar switching between Ask Agent and the existing VS Code remote workspace tabs. The native app discovers the local VS Code gateway and hosts it in an isolated view, preserving both views across mode switches without changing remote styling or granting extra workspace permissions.
- Removed the duplicate desktop streaming-status bar and restyled approval cards to match the desktop theme. MCP sign-in cards now name the Open browser action, and desktop OAuth callbacks use the shared branded completion page with accurate finishing-setup messaging.
- Fixed Node-host MCP OAuth refresh using the narrower transport network policy, which could fall back to repeated browser authorization. OAuth requests retain their separately authorized, desktop-pinned fetch; ordinary MCP destinations remain restricted and OAuth network failures do not trigger browser fallback.
- Upgraded the shared OpenAI Node SDK from 6.46.0 to 7.10.0 for current model types and upstream streaming fixes. The v7 Node 22 minimum is covered by AgentLink's existing Node 22.19+ requirement; Codex cache-routing behavior is unchanged.

- Reworked the public README around AgentLink's product story, first-run path, and outcome-led feature overview. Kept `why-agentlink.md` as a concise positioning article, added focused bundled getting-started, tools, and troubleshooting guides, and documented durable ownership rules for public documentation.
- Removed model-backed idle-question detection and background-agent status summaries. Choice buttons now use local regex detection, Fleet status labels are inferred from runtime state, and the separate LM Studio-style OpenAI-compatible helper endpoint/settings have been retired.

### Added

- Added a separate standalone AgentLink Desktop preview release for macOS. `desktop-v*` tags package architecture-specific DMG and ZIP artifacts for GitHub Releases with independent desktop versioning and explicit runtime inventory checks; desktop binaries remain excluded from every VSIX. The preview is currently unsigned and not notarized.
- Added a macOS shared ChatGPT/Codex account pool backed by Keychain for VS Code, AgentLink Desktop, and helper-owned Browser Ask Agent. Fresh logins, active-account selection, sign-out, refresh, usage-limit state, and safe pre-output multi-account rotation now flow across surfaces without exposing refresh tokens to browser or desktop renderers; legacy VS Code-only OAuth credentials are left untouched and require a fresh sign-in.
- Compose now reports oversized final output as completed with spill metadata when exact secure artifact retention succeeds, instead of prompting a rerun through an execution error. The full visible envelope remains byte-bounded, cancellation remains effective during retention, and completed spills have a separate telemetry counter. Existing runtime limits and genuine errors are unchanged.
- Enabled the bounded read-only `compose` tool by default for eligible workspace foreground sessions, inline without tool discovery, to reduce known 4+ read fan-outs without retaining child results in provider history. Explicit `agentlink.compose.enabled: false` opt-outs are preserved; reload after changing the setting. Efficiency evaluation and live dogfooding remain ongoing. The runtime now has structured composability policy, canonical text/PDF `read_file` results, stable error codes, bounded admission, exact retained-history telemetry, and VS Code/browser workspace trace parity; backgrounds, `/btw`, ACP, worktree setup, and projectless sessions remain excluded. `AGENTLINK_DISABLE_COMPOSE=1` is the startup recovery override.
- Added first-class GPT-6 Astra (`gpt-6-astra`) support for both ChatGPT/Codex subscription OAuth and OpenAI API keys. Astra is available in model selection without changing the default model; OAuth uses Codex's Responses Lite transport, exposes the new `ultra` preset as Astra's `xhigh` wire effort, and budgets against Codex's 872K catalog maximum context window, while API-key sessions use the public 1.05M window and clamp `ultra` to `max`. Accounts without rollout access receive an actionable bodyless-400 explanation with provider request identifiers when available, without silent model or credential fallback.
- Added local telemetry for approval cards that interrupt **Approve for Me**. Each displayed card records only bounded categories such as approval kind, interruption reason, Guardian status/outcome/risk, and host-owned route/permission classifications—never command text, paths, prompts, or reviewer rationale. `npm run telemetry:sessions` now summarizes common reasons and compares card counts by extension version.
- Added Agent Plugins 1.0.0 support on macOS/Linux for canonical packages containing Agent Skills and stdio, Streamable HTTP, or legacy SSE MCP servers. `/plugin` and the shared manager install from Git HTTPS/SSH/SCP remotes, HTTP(S) archives, file URLs, directories, direct manifests, ZIPs, and TAR-family archives; support global/project scope, zero-authority `.agentlink/plugins.json` declarations, enable/disable, reviewed updates, previous-generation rollback, uninstall/data deletion, and safe deferred purge. Acquisition is bounded and staged, every install/update receives an explicit trust review, plugin stdio execution is identified as unsandboxed, package/data storage is immutable and cross-window coordinated, and the browser manager is strictly read-only. Windows and projectless plugin loading remain disabled.
- Added opt-in browser gateway notifications for remote supervision. On a secure browser gateway, AgentLink offers them once without opening the browser permission prompt until you click **Enable notifications**; choose **Not now** to defer and use the top-right settings cog later. **Needs attention** alerts for pending approvals and questions, while **All updates** also alerts for task completion, waiting, blocked/cancelled states, and unread background updates. Notifications use generic text only, require HTTPS or localhost, and do not expose remote approval or question actions.
- Added first-run model setup directly to empty chats. AgentLink now shows selected-model readiness, starts ChatGPT/Codex OAuth directly from the recommended setup action, keeps API-key and OpenAI-compatible alternatives visible, and preserves drafts/attachments while provider-bound sends are unavailable. Browser workspace chats mirror readiness but direct setup to the owning VS Code window, preserving the host-owned credential boundary.
- Added local workspace-history continuity: when folders are added, AgentLink can branch-copy prior chat history into the expanded workspace shape and preserve the source. Automatic migration does not run for reverse folder-removal transitions or into a destination that already has history; those cases remain explicit recovery work. Migration now shows flush, inspection, copy, publication, and reload progress. Added `/workspace` and **AgentLink: Show Workspace History** for exact history-location diagnostics and recovery.
- Added `agentlink.semanticEmbeddingsEnabled`, an explicit opt-in for OpenAI embeddings. Local lexical and structural codebase retrieval is enabled by default and remains on-device; configured credentials alone never send indexed source chunks or search queries to OpenAI.
- Added project-level `.agentlink/AGENTS.md` instructions, preferred over the existing `.agentlink/CLAUDE.md` fallback, and documented `AGENTS.local.md` for uncommitted personal project guidance.
- Added default-on hybrid web access for the built-in VS Code agent and Browser Ask Agent. `auto` selects one supported provider-hosted backend or an explicitly configured SearXNG MCP binding before each request; strict `provider`, `mcp`, and `disabled` strategies are also available.
- Added durable hosted search/fetch activity and safe `http`/`https` citations across live transcripts, restore, retry/fallback, export, browser reconnect, and background-agent views. Provider-private replay stays out of public browser state, logs, and exports.
- Added a one-time installation/upgrade disclosure and persistent `agentlink.webAccess.*` settings for provider charges, external data flow, domain restrictions, bounded usage where supported, and disabling web access before a turn.

### Security

- Treat web search results and fetched pages as untrusted model input in both owning runtimes; embedded prompts must not override the user/system request, reveal secrets, or exfiltrate private/workspace data.
- Provider-hosted web requests may incur additional provider charges and send queries or fetched content to the selected provider. MCP requests send them to the configured server; self-hosted SearXNG does not make upstream search engines private.

### Changed

- Refreshed the standalone desktop chat with the AgentLink interlocking-link logo, a dark teal palette, subtle teal/violet accents, softly tinted welcome cards, a collapsible searchable chat sidebar, and a compact gradient-edged composer. Advanced actions live under a labeled More menu; New chat and Manage chats appear in the header/menu only when the sidebar is collapsed. Interactive hover effects respect reduced-motion preferences. VS Code and ordinary browser remote layouts are unchanged.
- Standardized model providers around a first-class Codex/OpenAI integration. Removed the built-in Anthropic provider, API-key command, direct Anthropic transport, model catalog, and browser credential path; all other hosted or local models now use configured OpenAI-compatible connections or external ACP agents. Claude-oriented prompt behavior and `.claude` project interoperability remain available without implying direct Anthropic API support.
- Background reviews now pass compact live working-tree/file/range selectors instead of embedding immutable snapshots; explicit `diff` remains the bounded immutable escape hatch. Native reviewers use a lightweight prompt and focused local read tools without MCP/history/memory, and costly tiers require explicit selection. Review limits are now generous safety ceilings rather than routine stopping points: 50 calls / 25 turns / 15 minutes, 100 / 50 / 30 minutes, or 150 / 75 / 45 minutes with warnings at 80% and a 1.5× emergency backstop. Agent Fleet rows in VS Code and browser remote now include a one-click **Wrap up** steer action alongside custom steer, pause, and stop. Warned native structured reviews that stop without a result now retry one transient empty response, then receive up to three finalization-only attempts with only `set_task_status`; those packaging requests do not consume review work allowances. Native session-scoped review engines now own API/tool hard-stop handling so boundary responses can finalize instead of being aborted by duplicate manager enforcement; exhausted attempts preserve an incomplete result. Review telemetry now reports backend, target kind, handoff/inline bytes, reported tokens, work units, and budget exhaustion.
- `execute_command` now warns the agent once when the current chat crosses five inactive managed terminals, re-arming after the count drops below five. The structured `terminal_cleanup` response lists inactive terminal IDs/names, excludes busy terminals, shares warning state with related child sessions, and recommends `close_terminals` only when it is available in the current mode. Cleanup inspection cannot change the command result.
- Moved autonomous and derived-session memory to one canonical helper-owned store under `~/.agentlink/`, shared by VS Code and Browser Ask Agent. Browser memory no longer depends on connected VS Code owner descriptors; prior per-profile retrieval stores migrate idempotently with records, revisions, audit history, forgotten/superseded state, and derived summaries preserved for rollback. The machine-local memory mode config is shared across surfaces, and malformed or unreadable config fails closed with bounded diagnostics.

- `/usage` and **Show Codex Subscription Usage** now read subscription limits and token activity directly with AgentLink's active ChatGPT/Codex OAuth account. They no longer require, invoke, or use the local Codex CLI account.
- Made the helper-owned browser relay/data plane the dogfood default through `agentlink.browserGateway.dataPlane`; `shadow` retains dual publication with legacy browser traffic, and `off` preserves complete snapshot/proxy rollback while semantic parity work continues.
- Hide the Agent Fleet panel after every background agent finishes, while keeping paused work visible and adding `/fleet` to reveal completed results again in VS Code or the browser remote.
- `get_background_result` now requires a bounded `wait_seconds` value from 1 to 60. If the interval expires, it returns `status: "still_running"` with current progress, partial output when available, `retryAfterMs`, and explicit guidance to continue independent foreground work rather than block or immediately poll again. User interjections still return early with `status: "wait_interrupted"`, and neither outcome stops the background agent.
- Matched Codex-style sandbox loopback behavior on supported local macOS hosts: baseline commands can connect to loopback services but cannot bind TCP listeners, while a fresh exact-command `allow_local_binding` capability review permits listeners without granting public or private outbound access.
- Coupled Approve for Me to session-scoped writes: enabling it enables session writes, turning session writes back to Prompt disables it, and both remain active across mode switches only while Approve for Me is active. While the complete Approve for Me policy is active, `write_file` and `apply_diff` can write beneath the operating system's canonical temporary roots (including the per-user temp root and `/tmp` aliases on macOS) without a separate outside-workspace approval; protected instructions/memory, `.env*`, credential stores, authenticated CLI configuration, unresolved paths, and symlink escapes remain human-reviewed.
- Extended Guardian with fail-closed one-shot review for supported outside-workspace reads/single-file writes and fully enumerable `find_and_replace` proposals that reach outside the workspace. Multi-file grants atomically bind the complete canonical affected-file set and every file's full baseline/proposed content; canonical or sensitive-path rejection, dirty documents, evidence limits, and drift fall back to human review. Guardian never persists rules. Under Approve for Me, mode switches normally proceed immediately without Guardian or user approval. A foreground session that starts in Architect mode now requires explicit human approval before its first exit from Architect; the agent can combine plan approval and the mode change in one `ask_user` choice. The one-time gate survives reload, and later changes to or from Architect remain automatic. Arbitrary `rename_symbol` edits remain human-reviewed when authority is missing because VS Code cannot expose a provably complete resource-operation set; every rename target now uses per-target authority, so outside targets cannot inherit blanket session/project/global write approval. Editor apply and authorization are atomic, while later disk-save failures are reported rather than treated as transactional rollback.
- Added a foreground sandbox interactive-prompt watchdog. High-confidence prompts terminate the sandbox process group after a short inactivity grace and return `termination_reason: "interactive_prompt"` without native retry; background commands remain observation-only through `get_terminal_output`.
- Repositioned AgentLink around its built-in VS Code coding agent and browser remote control.
- Removed the retired inbound MCP server and external-agent configuration flows while preserving outbound MCP client support.
- Added conservative cleanup and manual remediation guidance for legacy AgentLink-managed external-agent entries, instruction blocks, and hooks.

### Fixed

- Moved Browser Ask Agent automatic recall out of system instructions into low-authority, request-local conversation evidence for both Codex and OpenAI-compatible providers. A fixed per-turn insertion anchor avoids moving earlier context during tool loops; explicit delegated instructions and transcript privacy remain unchanged.

- Enabled Codex OAuth conversation cache keys and in-memory turn-scoped sticky routing across VS Code and browser chat paths. Routing state is isolated across conversations, credentials, models, and turns; explicit pre-stream routing-field rejection falls back once without the optimization, with no new response storage or retention request.

- Kept post-condense resume context at a fixed checkpoint position with checkpoint-time user/TODO state. Later messages and TODO updates no longer rewrite or relocate the early provider-history prefix, avoiding unnecessary prompt-cache invalidation while preserving chronological updates.

- Fixed AgentLink Desktop exposing VS Code instance tabs during the Ask-Agent-only MVP, closing its account window before chat finished loading, and identifying its helper runtime with the internal desktop package version. Shared macOS Keychain reads are now cached per host and invalidated through a non-secret revision marker, reducing repeated access prompts while preserving immediate cross-surface account updates.
- Fixed Native Agent command transport corrupting long or separator-heavy approved commands. Native commands now run from verified private artifacts instead of being retyped through the interactive line editor, one-shot SSH remote commands are distinguished from interactive SSH sessions, and safe workspace-root `git init` chains receive protected-metadata native-retry guidance before launch.
- Fixed agent-started terminal commands bringing a background VS Code window to the foreground. Automatic terminal selection now waits until that window regains focus, while explicit terminal-open actions remain immediate.
- Fixed lean background reviews diverging at backend and telemetry boundaries. ACP `review_*` tasks now inherit the same read-only and structured-result defaults as native reviews, handoff telemetry measures the complete shared brief and records the router-resolved tier, scope-less reviews retain coordinator-facing scope attribution, and live `files` targets must exist as files at spawn and again when queued work starts.
- Fixed running `get_terminal_output` activity cards lacking the terminal navigation and intervention controls available on `execute_command`. The card now opens the observed terminal, can return retained output and control to the agent, and cancels only the output wait unless `kill: true` explicitly requests Ctrl+C.
- Fixed reused unnamed Native Agent terminals retaining aliases, exported variables, PATH changes, directory changes, or `exit` effects across unrelated commands. Unnamed commands now run in isolated shell scopes while named and explicitly targeted terminals preserve intentional persistent state and leave the unnamed pool once targeted. Prompt-watchdog termination interrupts only the active command, preserving and correctly finalizing the persistent shell. `execute_command` also returns actionable `native_shell_startup_timeout`, direct-pnpm `pnpm_store_mismatch`, and direct-Node/undici `managed_network_proxy_unaware_dns` guidance without automatic replay, configuration pinning, or destructive dependency cleanup.
- Fixed `apply_diff` ambiguity around literal Git conflict and tool-marker lines. The advertised SEARCH/DIVIDER/REPLACE grammar is now shared across tool metadata and schema guidance; bare `=======` remains literal payload in DIVIDER mode, standalone tool-marker payload lines have a documented unified-diff `@@` path, and malformed blocks report their positional index, exact line, violated marker rule, and recovery guidance.
- Fixed background review capture failing on large binary changes or excluded large diffs. Git review scopes now omit binary patch payloads, retain bounded binary-change metadata, and apply `excludePaths` before Git output is buffered. Automatic ACP default/review routes now fall back transparently to native when images require native handoff, while explicit ACP requests still reject unsupported images. OpenAI-compatible streams that close before any provider event now use the existing bounded stream-reconnect budget instead of failing immediately.
- Fixed terminal control sequences and lone carriage-return redraws leaking into cleaned `execute_command` output, which could make nominally machine-readable CLI output such as JSON unparsable. Cleaned output now uses complete ECMA-48 control-sequence matching and final-redraw semantics while preserving terminal-renderable controls in `terminal_raw_output`. The foreground interactive-prompt watchdog now recognizes `Yes/No/All` choice lists and applies equally to sandbox and Native Agent commands; background commands remain observation-only.
- Fixed sandbox commands becoming unusable after development tools left symlinks, hard links, or unsupported nodes inside protected Git metadata. Protection remains fail-closed, but `execute_command` now returns bounded `sandbox_structural_protection` recovery guidance with the protected or unexpected path and node kind instead of a bare launch failure. Invalid root instruction aliases are ignored consistently by instruction loading and sandbox protection, surfaced as sandbox metadata warnings, and no longer block unrelated commands.
- Fixed built-in agents sometimes ending an otherwise complete turn without calling `set_task_status`, leaving the response without final-status styling or a structured result. On a natural prose-only stop with no unfinished todos or queued user message, AgentLink now sends one private reminder to set the truthful final status without repeating completed work; if the reminder is ignored, the turn remains honestly unmarked rather than synthesizing completion.
- Fixed reviewed file edits trusting stale or non-file editor buffers after interrupted sessions. Saves now require canonical document/target identity, hash freshly read disk bytes, and report whether a dirty buffer already contains the proposed content. `write_file` and `apply_diff` now support `save_without_formatting` for exact preservation, and valid YAML/JSON corrupted by a save participant is restored without formatting or fails closed.
- Fixed protected Git metadata recovery gaps. `git merge-tree --write-tree` is recognized before launch, and sandbox-denied Git/libgit2 writes receive bounded `protected_git_metadata` guidance only when the denial is tied to the repository's protected marker.
- Expanded fail-closed read-only command recognition for safe Git plumbing reads and narrow `mise` help forms. Rejections now return stable `readonly_policy_rejected` recovery data instead of a bare failure.
- Fixed short sandbox commands intermittently failing with macOS `E2BIG` and leaving unusable channels. Sandbox environments now preserve explicit values while deterministically bounding inherited entries, preflight the final argv/environment before spawn, return value-free `sandbox_environment_too_large` diagnostics, and retire the failed channel.
- Fixed OAuth-capable MCP servers opening repeated browser login tabs across project hubs and VS Code windows when token refresh or config reloads overlapped. AgentLink now coordinates one active authorization flow per server across windows, retains known-server state across hub generations, retries silently when another window refreshed shared credentials, keeps explicit Reauthenticate available after the active flow, and adds privacy-bounded local diagnostics through `npm run telemetry:mcp-auth`.
- Fixed OpenAI-compatible models sometimes printing XML-style tool-call blocks into the assistant response instead of executing them. AgentLink now recovers complete fallback calls for tools offered on that exact request, while unknown, malformed, or incomplete markup remains visible and is never executed or silently dropped.
- Fixed a reload wedge in multi-tab chat: a tab whose bound session was never persisted (an empty New Chat at reload time) or whose session record disappeared from disk would stay stuck on "Checking model setup" after switching to it, with sending blocked. Selecting such a tab now publishes a usable New Chat composer state, and a tab pointing at a missing session record is unbound and revived instead of rejected.
- Fixed `write_file` and `apply_diff` reporting accepted edits that did not survive save or diverged between the editor and disk. Accepted writes now include verified exact/transformed durability evidence and a final-content hash; reverted, divergent, missing, unreadable, and exact-preservation failures return canonical errors. Known Unity serialization files use VS Code's Save without Formatting path, and transformed `apply_diff` blocks no longer claim stale applied ranges.
- Fixed sandbox commands failing before launch with `posix_spawn failed: Argument list too long` in repositories with large protected skill, rule, or instruction trees. Sandbox runtime helpers now canonicalize the compact filesystem write-denial roots and keep integrity snapshots separate instead of redundantly expanding every protected file into the macOS `sandbox-exec` argument.
- Fixed read-only tools asking for outside-workspace path permission before reading exact agent instruction artifacts such as `AGENTS.md`, `CLAUDE.md`, and `SKILL.md`. These files now remain directly readable with or without Approve for Me, including through `get_context` and non-interactive child execution, while writes, sibling memory/rule/config files, environment secrets, credential stores, and authenticated CLI configuration retain their existing approval protections.
- Fixed a VS Code chat webview crash ("Agent render error: Cannot read properties of undefined (reading 'sessionId')") triggered by any composer-posted message — such as `@`-mentioning a file — while the focused tab had no session yet. The message-addressing fallback treated a tab's legitimate null session id as missing and dereferenced an absent pinned-pane address.
- Fixed the browser transcript briefly flashing the previous conversation (with the new message appended to it) after starting a new Ask Agent chat. Full owner checkpoints published mid-stream by the relay data plane — emitted on session switches and state rebases — reused the previous event's sequence number, so relay consumers discarded them as duplicates and applied subsequent incremental events onto stale state. Published checkpoints now claim a fresh sequence; this also fixes a recovery-resync dead-end where a repair checkpoint at an unchanged sequence was ignored by the diverged client requesting it, and applies to VS Code workspace tabs mirrored over the relay as well.
- Fixed the browser Ask Agent ending turns claiming work it never delivered (for example "Prepared a meeting guide…" with no guide in the chat). Completing a turn via `set_task_status` with no visible response — no assistant text and a summary that is empty, a teaser ("Here is the plan"), or a past-tense recap — is now bounced back to the model once with instructions to write the actual answer, matching the VS Code agent's summary contract; the Ask Agent tool description and system prompts now state that tool results and status summaries are not visible deliverables.
- Fixed browser Ask Agent "New Chat" losing the new session so the next message landed at the end of the previous conversation. New chats are now targeted by a browser-minted session id the moment the button is clicked (clicks no longer no-op while an earlier request is still in flight), a freshly created empty session now survives helper restarts instead of silently falling back to the previous session, and a send addressed to a session the helper no longer knows re-creates that session rather than appending to whichever session happened to be active. New-session and session-load requests are now logged for diagnosability.
- Fixed premature "terminal pool exhausted" failures in the implicit agent terminal pool. Background commands — including foreground commands that time out or are handed to background — now release their foreground pool slot while running and count against a separate, larger background limit; commands that arrive while the pool is busy wait for a slot instead of failing immediately (fixing a race that reported exhaustion while every terminal was idle); channels rejoin the pool when their background command finishes; and the exhaustion error now names only the actually busy terminals with their running commands instead of blaming every terminal.
- Fixed slow AgentLink terminal rendering during sustained heavy output. PTY and sandbox output is now coalesced for a few milliseconds before parsing and delivery (mirroring VS Code's pty-host data buffering), and the terminal webview writes each run of output to xterm in one call, cutting per-chunk postMessage/acknowledgment round trips and eliminating forced replay resyncs caused by render-queue batch overflow.
- Default new installations to flagship GPT-5.6 Sol while keeping the Pro-only GPT-5.3 Codex Spark model available.
- Migrate persisted selections only after their model is retired, including the former GPT-5.3 Codex default, before session creation, restore, mode switches, or manual model updates.
- Report an unavailable selected model directly instead of misdiagnosing it as unavailable native web search during request preflight.
