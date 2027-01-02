# Changelog

## Unreleased

## 0.159.0

- feat: capture secrets from web pages without showing the agent

## 0.158.0

- feat(tools): fill browser fields with held secrets without showing them

## 0.157.0

- Shared context above a question now appears while you answer, including when viewing a VS Code chat in the browser. Previously, short explanations and embedded audio players could stay hidden until you submitted your answer. Replies also stay separate from the question context when a background task finishes.
- Automatic memory recall no longer loads the full edit and audit history before each turn, reducing delays in long-lived memory stores.
- Retrying a failed Quick Ask shortcut change now saves the preference. Previously, a shortcut you turned off could come back after restarting Desktop. If Desktop can’t restore the previous shortcut after a failed save, the menus no longer show it as active.
- Saving Desktop settings in quick succession no longer undoes an earlier change, such as a new Assistant address, when you restart.

## 0.156.1

- fix(terminal): keep the tab you are using selected when agents run commands

## 0.156.0

- Agents are now told to treat passwords, API keys and tokens as secrets: not to print them, put them in commands or files, or ask you to paste them in chat, and to tell you if one is exposed.

## 0.155.3

- Sandboxed commands on macOS now prefer tools you put before `/usr/bin` on `PATH`. Previously, Xcode’s bundled tools could override your chosen versions.

## 0.155.2

- fix: send feedback to Assistant as written, minus credentials

## 0.155.1

- Fixed a delay that could cause a browser chat message to be sent after the request had already timed out. Sends cancelled before they start now report failure instead of leaving the outcome uncertain.

## 0.155.0

- feat: add pinned task buttons to the terminal toolbar
- feat(assistant): hold small findings for related work, and plan larger refactors first

## 0.154.2

- Desktop stops checking for the VS Code gateway while the chat window is hidden and checks again when you reopen it with VS Code selected.
- Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.

## 0.154.1

- fix(tools): save quiet generated speech at a normal level

## 0.154.0

- feat(tools): generate speech with generate_audio
- fix(tools): stop single-line speech clips coming back silent

## 0.153.1

- Large web images, such as full-size Wikimedia originals, now show in replies. Images up to 20 MB and 64 megapixels are scaled to fit the chat, and opening or downloading one gives the original. Before, anything over 4 MB or 16 megapixels was not shown. Images sent to the model keep the smaller limit, and the agent is now told it can still show a larger one.

## 0.153.0

- Agents can now search the web for images by topic with `search_images`, then show them in the chat with a link to the page each one came from. It works in VS Code and Ask Agent when you are signed in with ChatGPT/Codex, including in chats that use another model. Your allowed and blocked domains apply to both the image and its source page.

## 0.152.3

- fix(terminal): reuse any idle user terminal for tasks

## 0.152.2

- "Context condensed" rows now stay where condensing happened when you reopen or switch back to a chat. Previously, rows from the middle of a turn could move to the end, making a finished chat look as if it had been condensed again.

## 0.152.1

- fix(chat): keep the transcript in sync when switching tabs mid-turn

## 0.152.0

- feat(vscode): recover background command outcomes after reload (#128)

## 0.151.4

- `close_terminals` now rejects unknown arguments. Previously, a misspelled `names` argument could close every managed terminal and interrupt running commands.

## 0.151.3

- `execute_command` and `get_terminal_output` now return streamed matches and the capture warning even when the retained output contains only terminal formatting codes. Previously they returned an empty result.
- Memory searches now find forgotten records even when active memories match the same words. Automatic recall still excludes forgotten records.
- Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.

## 0.151.2

- Opening a transcript image or document that exceeds the browser's download limit now uses less memory and reports the size limit faster.

## 0.151.1

- The default Codex/OpenAI model is now GPT-6.2 Sol instead of GPT-6.1 Sol. It is used when no model is chosen, and in place of most retired models on ChatGPT/Codex sign-in. Where available, image generation and web tools lent to other providers' models use it too. Saved GPT-6.1 Sol selections are unchanged, and GPT-6.1 Sol stays in the model picker.

## 0.151.0

- Allowing an MCP tool or server globally from Ask Agent now works when the shared configuration uses `${workspaceFolder}` as the server's `cwd` and Ask Agent overrides it. Previously the approval failed to save.
- Changing the Assistant address or trusted CA while Desktop is connecting now stops the old connection and reconnects automatically using the latest saved settings. Previously, Desktop could show the old page or a connection error instead.
- Code maps refresh faster in large workspaces where many files use only relative imports and re-exports.
- Repository maps and module lookups refresh faster after edits in large standalone projects by avoiding a second read of an unchanged index.

## 0.150.1

- Sandboxed commands on macOS now accept common bash habits in zsh: `echo === name` and `[ "$a" == "$b" ]` work, and a glob that matches nothing is passed through as text. Before, zsh stopped with errors such as `== not found` or `no matches found` and could skip the rest of the command.
- Fixed the first model in the dropdown being unclickable when the menu overlapped the window title bar in a short Desktop window.
- Approval cards for files that always need approval, such as `AGENTS.md`, `CLAUDE.md` and skills, no longer show **Allow Folder for Session** or **Auto Approval Rules**. Before, choosing them saved a rule that never applied to those files, so the next write asked again.

## 0.150.0

- feat(assistant): ask the owner clear questions and take answers in VS Code

## 0.149.5

- fix(assistant): recover coding tasks when a GitHub download drops

## 0.149.4

- Chat history searches are faster when many long messages match the query.
- Searching workspace history uses less CPU when results include long chats.

## 0.149.3

- fix(terminal): accept the bundled node-pty version

## 0.149.2

- Collapsed tool calls and groups now show a speaker icon when they contain generated audio. Remote chat clients can request the audio count without loading the result or the clip.
- Fixed MCP sign-in through VS Code for servers such as ElevenLabs that require OAuth `state`. Each attempt now accepts only its own browser callback, so an old or unrelated tab cannot interrupt sign-in.

## 0.149.1

- Terminal results now warn when a line or byte limit shortens the preview and AgentLink cannot save the full output to a file. Previously, a failed save left capped previews without a warning.

## 0.149.0

- Play a saved clip directly from an expanded `generate_audio` result in a VS Code chat, including when viewing it remotely. Previously, you had to wait for the agent to include a player in its reply or open the WAV yourself.

## 0.148.0

- Setting `output_tail: 0` now shows no command output lines instead of returning the entire selection. The total line count is still reported.
- In VS Code workspaces, `find_and_replace` now reports an error when it cannot open an explicit path instead of claiming it searched the file and found no matches. Glob searches count unreadable files separately.
- MCP Manager now asks you to reopen a server editor if the configuration changed while you were editing. Previously, a background refresh could let an older draft overwrite newer settings.

## 0.147.0

- Editing a local MCP server in Guided setup now preserves its command arguments and leaves the Arguments field blank when there are none. Numeric arguments in hand-written configurations open as text. Previously, saving an unrelated change could split multiline arguments, trim spaces or drop empty arguments.
- MCP JSON imports now keep excluded servers and conflict choices across status refreshes. Previously, a refresh could silently select excluded servers again and discard renames. A successful rename no longer shows a duplicate-name error when the saved server appears. After an import finishes, you can change your choices and apply another batch without pasting the JSON again.
- Background agents can now restore their own approved edits after formatting changes an owned file. Previously, AgentLink mistook the temporary proposal for a second write destination and blocked the restore.
- feat(assistant): pause and resume automatic work

## 0.146.0

- feat(assistant): let automatic improvement work do much more in a day
- build(deps): bump marked (#77)

## 0.145.1

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#75)

## 0.145.0

- feat(mcp): use servers from a project's .mcp.json after approval

## 0.144.0

- Repository map and module neighbor requests use less CPU while another session rebuilds a large project index. Previously, waiting sessions reread the entire unchanged index every 200 milliseconds.
- Diagrams in chat now use Mermaid 13. Entity relationship tables are readable: every other row used to be pale text on white. Gantt charts now use a fixed layout width, so their dates no longer overlap in a narrow chat, but their text is smaller there. Use **Pop Out** to see them larger. Mermaid 13 no longer includes some less common features by default: `$$` maths and Font Awesome icons in labels show as plain text, complex HTML such as tables in labels is not rendered, and the hand-drawn style and ELK layout fall back to the standard ones.
- MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.

## 0.143.0

- New ChatGPT/Codex browser sign-ins now also request the `api.connectors.read` and `api.connectors.invoke` permissions, matching Codex, so features that use ChatGPT's hosted tools can work. Existing sign-ins keep working and do not need to be replaced.

## 0.142.0

- feat: build feature ideas, review Dependabot PRs and forward all feedback

## 0.141.0

- feat: sync Assistant feedback status to the VS Code sidebar (#64)
- feat(assistant): follow up on pull requests from every task

## 0.140.1

- fix(assistant): stop factory tasks waiting for approvals

## 0.140.0

- Set `"oauthForceDcr": true` on an MCP server to sign in with Dynamic Client Registration when the server advertises client metadata support but rejects AgentLink's client URL without redirecting back.

## 0.139.0

- fix(assistant): keep triaging feedback while its pull requests are open
- feat(assistant): build bug and performance findings without asking

## 0.138.2

- fix(assistant): keep triaging feedback while its pull requests are open

## 0.138.1

- AgentLink no longer asks you to approve a mistyped path to one of its own temporary output files. When an agent miscopied the random temp folder name, you got an outside-workspace approval for a file that did not exist. The agent now gets a "file not found" error straight away, with the correct path when the output exists.

## 0.138.0

- feat(assistant): build code review findings within limits of their own

## 0.137.1

- Pressing Stop just as an Ask Agent approval appears no longer causes an unhandled error in the background helper.
- build(deps-dev): bump jsdom from 30.1.3 to 31.3.0 (#48)
- build(deps): bump tar from 7.5.22 to 8.1.8 (#49)
- refactor: remove unused private class members

## 0.137.0

- The command tool now allows `git revert --no-commit` and `git revert -n`, including grouped short flags, which were wrongly refused as potentially opening an editor even though they do not create a commit. Revert recovery commands `--abort` and `--quit` are also no longer wrongly refused.
- Local telemetry now records how long the Guardian takes to review each MCP call and network connection, and whether the optional TypeSafe Jev first pass ran beforehand. Previously only Jev's time was recorded, so you could not tell whether it saved time or just added a delay. Run `npm run telemetry:sessions` in the AgentLink repository to see both, with an estimate of the time saved or added. Request contents are never recorded, and approval decisions are unchanged.

## 0.136.0

- When Claude through Meridian writes a tool call with invalid arguments, AgentLink now retries the response once automatically. The broken call never runs. Previously the turn stopped with "Reached maximum number of turns (1)" and you had to click **Retry**, and background agents failed. If the retry fails too, the error now says what went wrong. This needs a Meridian version that labels these errors.
- Approve for Me no longer throws away a Guardian decision because its explanation is too long. Explanations over 500 characters are now shortened and the decision stands. Previously the Guardian retried up to five times, then asked you with "Command reviewer returned an invalid response", even when it had approved the command.

## 0.135.1

- fix(assistant): close the gaps the first factory trial exposed

## 0.135.0

- Each chat tab now keeps its own unsent message, including attached files and pasted images. Switching tabs shows that tab's draft. Previously one draft followed you from tab to tab.
- Partly completed question cards now keep your answers, notes, attachments and current step when you switch chat tabs. Previously, switching away before submitting could discard them.

## 0.134.2

- fix(vscode): support constrained feedback CAs with opt-in standalone Node

## 0.134.1

- fix(vscode): explain feedback retries without exposing sensitive errors

## 0.134.0

- feat(assistant): mark all project chats read from the sidebar

## 0.133.0

- Assistant's Tasks panel now has an improvement backlog for filtered feedback and suggestions from a selected scheduled job. Review the evidence, record a decision and explicitly approve one AgentLink coding task per candidate. Publishing stays manual.

## 0.132.0

- feat(assistant): search and read earlier chats in the current project
- feat(assistant): forward opt-in development feedback to the Inbox
- feat(assistant): pair and manage devices from settings
- feat(assistant): download text files from the read-only viewer

## 0.131.0

- The bundled Node and workspace hosts support opt-in per-session snapshots that keep approvals and turn ownership with each chat. Existing hosts keep their shared snapshot by default.

## 0.130.1

- Clicking any part of a URL that wraps across terminal rows now opens the full address instead of just the first row.

## 0.130.0

- Workspace hosts can report session storage usage and set a per-project byte limit. The default remains 16 MiB.

## 0.129.1

- Session storage limits now retain their specific error codes instead of appearing as a revision conflict when saving a turn or a generic failure when starting a scheduled job.

## 0.129.0

- Collapse the browser chat composer without losing your draft. On narrow screens, tapping the main area closes the sidebar. The gateway also transfers less data and saves only changed Ask Agent sessions.
- Editing one MCP server no longer restarts unrelated healthy connections in idle project hubs across VS Code windows.
- ChatGPT/Codex web searches now use your country and timezone, worked out locally from your computer's timezone, so searches like "weather this weekend" return local results instead of US ones. Nothing is looked up online, and nothing is sent when the country can't be worked out. Fields you set in `agentlink.webAccess.approximateLocation` take priority. Turn it off with `agentlink.webAccess.detectApproximateLocation`.

## 0.128.2

- When the Codex `web_fetch` reader reports a query-string or API URL as not accessible, the error now explains that this reader serves previously crawled pages rather than fetching live, and points straight to an MCP page reader. Previously the generic message left agents retrying or re-encoding the URL.
- ChatGPT/Codex `web_search` with extra `queries` now shows results for every query. Previously the first query's results filled every slot, so a search for two topics could return nothing about the second.
- `web_fetch` again passes URLs to the Codex page reader as written. The percent-encoding added in 1.129.0 did not fix the `not_accessible` failures on query-string API URLs. The reader only serves pages it has already crawled, so for those URLs use an MCP page reader.

## 0.128.1

- build: move to Node 24
- build(deps): bump unpdf from 1.9.1 to 3.1.0 (#34)

## 0.128.0

- ChatGPT/Codex web tools now make more of the provider API: `web_search` can run up to four extra `queries` in one call, each result shows a result id that `web_fetch` can open directly, searches can use your approximate location from the new `agentlink.webAccess.approximateLocation` setting, and searches on a Codex model include a short slice of the conversation to improve ranking. All web calls in a chat now share one provider request instead of starting a new one each time.

## 0.127.2

- build(deps-dev): bump node-pty from 1.2.0-beta.15 to 1.2.0-beta.19 (#31)

## 0.127.1

- build(deps-dev): bump electron from 44.7.0 to 45.6.0 (#33)

## 0.127.0

- `execute_command` no longer rejects a read-only `sed -n` pipeline as `sed -i` because a later command in the pipe has a flag such as `swiftc -swift-version`. Sandboxed `swiftc` typechecks that fail because Swift's macro plugins cannot start their own nested sandbox, and Terraform runs whose provider plugin cannot bind its Unix socket, now return the reviewed native retry option instead of only cascaded compiler or plugin errors.
- `web_fetch` now percent-encodes characters such as `[`, `]`, `{` and `}` in a URL's path, query and fragment before opening it. Previously URLs like `?game_versions=["26.3"]` failed as not accessible with the Codex page reader.

## 0.126.0

- feat(hooks): add Notification lifecycle hook for attention events
- feat(hooks): pass a focus-session open_url to Notification hooks

## 0.125.0

- Fixes Ask Agent keeping your text and attachments in the composer after the first message of a new chat was sent. A live update could briefly report no current chat until that first message was saved, and the composer read that as switching chats, so it kept the draft even though the message had gone through. The live view now keeps a new chat in place, and a chat that briefly disappears and comes back no longer stops the composer from clearing.
- Pressing Cmd+Q (or Ctrl+Q on Linux) in AgentLink Desktop now hides all open windows to the menu bar by default so the Quick Ask shortcut stays active. Use Option+Cmd+Q (Alt+Ctrl+Q), Quit AgentLink in the menu bar icon, or Dock Quit to exit completely, or turn off **Keep running on Quit shortcut** in Settings to restore standard Cmd+Q quitting.
- Speed up browser gateway startup and page loads by starting mDNS advertisement after the helper server is ready, avoiding full transcript serialization during `/api/instance-status` polling, and returning workspace tab summaries directly in the instance list instead of fetching every window's full snapshot on each poll.

## 0.124.0

- Automatic code and plan reviews now run at the same model tier as the foreground model, on the opposite provider when one is available. An Opus 5.5 session is now reviewed by GPT-6.3 Astra, and a GPT-6.3 Astra session by a deep-reasoning Claude model. Previously reviews ran one tier lower, so Opus 5.5 work was reviewed by GPT-6.2 Sol. An explicit `modelTier`, `model` or `agentlink.background.reviewTarget` still takes precedence.

## 0.123.0

- feat(mcp): load workspace-approved server skills on demand

## 0.122.0

- feat(vscode): import portable MCP servers and compare checkpoints in Timeline

## 0.121.2

- Fixed a plain HTTP MCP server blocking chat requests and retries with `mcp_oauth_serverUrl_invalid`. Desktop now connects without attempting OAuth on those servers.

## 0.121.1

- fix(review): make GitHub review decisions explicit in slash command briefs

## 0.121.0

- Global AgentLink instructions can now live in `~/.agentlink/AGENTS.md`, the standard filename. It takes priority over `~/.agentlink/CLAUDE.md`, which is still read when `AGENTS.md` is missing or empty, so existing setups keep working. Approved global instruction proposals edit whichever of the two is loaded and create `~/.agentlink/AGENTS.md` when neither exists. Previously AgentLink read and wrote only `~/.agentlink/CLAUDE.md`.
- Sandboxed commands now flag possible Git HTTPS-to-SSH rewrites instead of suggesting the same HTTPS retry. On macOS, completed commands also explain blocked Node uptime queries and Gradle native cache locks, including in background output.
- `/review` in VS Code now accepts a Linear issue, project or other web link on its own. The reviewer can check linked PRs together against the requirements. A GitHub PR URL still checks out the PR head.
- New scheduled fleet workflows can wake the creating chat with each result so the agent can follow up or stop recurring checks. Where fleet scheduling is available, set `wakeOnResult: false` to keep runs unattended.

## 0.120.0

- Workspace agents can now request local listener binding without public network access for sandboxed tests. Command guidance also covers macOS UDP binds and explains how to pass inline files to scripts that need shell expansions.

## 0.119.1

- Saving MCP settings in a VS Code workspace no longer starts a second round of connections when the file watcher has already applied the save. Explicit refresh still reconnects.
- `execute_command` now lets `node --test` discover tests without a file list instead of rejecting it as an interactive Node session.
- When a sandboxed `xcodebuild` reports missing Swift macros and a malformed plugin response, AgentLink explains the possible sandbox conflict and offers a reviewed retry without changing compiler flags.

## 0.119.0

- Fixed direct file edits sometimes reporting a save failure even though the approved content was written to disk. If VS Code's clean editor still shows the pre-edit text, AgentLink verifies the disk write and warns that the editor has not reloaded yet. Unsaved or conflicting editor changes still surface as errors.
- `execute_command` now warns about shell syntax that conflicts with inline files before the agent runs a command and shows how to pass files to an inline script instead.
- Repeated startup and file notifications no longer restart a VS Code workspace's MCP connections when the effective configuration hasn't changed. Explicit refresh still reconnects.

## 0.118.0

- Ask Agent now clears sent text and attachments when the live transcript or queue confirms delivery, even if the send response stalls.
- Native background reviewers and read-only researchers in VS Code sessions can now fetch metadata and diffs for GitHub pull requests explicitly named in your request and in their assignment under Approve for Me. Normal command approval rules still apply. Turn off `agentlink.background.githubPrReads` to keep remote PR reads with the foreground coordinator.
- In VS Code-backed chats, `find_mcp_tools` now reports a stale connection instead of listing a named server's old tools after its configuration changes. `/mcp-refresh` warns when a project fails to reload.

## 0.117.1

- `git merge --ff-only <ref>` now requests review before launch when the sandbox protects Git metadata. `call_mcp_tool` now reports a disconnected server’s connection error instead of saying the tool was not found.

## 0.117.0

- Native background runs in VS Code sessions can now continue on another signed-in provider when a usage limit blocks a response, including reviews with a configured target. Set `agentlink.background.preferredFallbacks` to choose substitutes before same-tier routing, or turn off `agentlink.background.usageFallback` to prevent automatic switching to a potentially metered provider.
- GPT-6.3 Astra replaces GPT-6.2 Astra in the first-party model list and takes over saved GPT-6.2 Astra selections. GPT-6.2 Sol remains available. Since GPT-6.3 Astra does not support Ultrafast, sessions with that speed selected run at Standard.

## 0.116.0

- GPT-6.3 Astra is available through ChatGPT/Codex sign-in and OpenAI API keys, with Fast mode where eligible. AgentLink prefers it for deep-reasoning Codex tasks. Your default model and saved selections stay the same.
- feat(mcp): let servers opt into extra modes via mcp.json modes

## 0.115.0

- The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.

## 0.114.0

- feat(indexer): show index disk usage in the sidebar and slim other workspaces' indexes

## 0.113.0

- The codebase index now skips files marked `linguist-generated` in `.gitattributes`. Generated code (API clients, SQL bindings, protobuf output) can make up a large share of a repository and was bloating indexes and crowding search results. Skipped files are still found by exact-text search. Set `agentlink.indexGeneratedFiles` to `true` to index them again.

## 0.112.5

- Codebase indexes take far less disk space. Each chunk's embedding was stored twice, once as a vector and again as text, and every maintenance pass rewrote the whole index while keeping old copies for an hour, so a large repository's index could reach tens of gigabytes (one reached 120 GB). Embeddings are now stored once, existing indexes are slimmed in place on their next maintenance pass, old copies are kept for 10 minutes, and small incremental updates no longer trigger a full rewrite. "Free up space" now reports the space actually freed on disk. Before, it often showed 0 B.

## 0.112.4

- More context-window rejections now trigger the automatic condense-and-retry instead of failing the turn. AgentLink now recognises llama.cpp ("exceeds the available context size"), LM Studio ("greater than the context length") and Gemini OpenAI-compatible ("exceeds the maximum number of tokens") errors, the `context_length_exceeded` error code, and these messages in any letter case. Before, those errors ended the turn even though condensing could have fixed them. Rate-limit and `max_tokens` output-limit errors are unaffected.

## 0.112.3

- fix(background): reject steering for ACP background agents

## 0.112.2

- Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
- Codebase indexing no longer fails with "Staged chunk materialization verification failed" on files that contain very long lines of emoji or other characters outside the Basic Multilingual Plane. Previously, splitting such a line could cut a character in half, the stored text no longer matched what was written, and every following index run reported the same error without publishing that file or the rest of its batch.
- Context condensing now sends the conversation to the summarising model as one quoted, labelled transcript instead of replaying it as real chat turns. Before, tool output reached the summariser as if the user had said it, so text planted in a file or web page could pose as a user instruction while the checkpoint was being written.

## 0.112.1

- Context condensing now produces a checkpoint with fixed sections (objective, user directives, important details, work state, next steps and relevant files) and frames it as historical context that later messages override. Re-condensing merges the previous checkpoint with an explicit rule so unfinished work isn't silently dropped. Before, a "User Corrections" section written by the summarising model was copied into a standing system reminder, so text planted in a tool result could survive a condense as a permanent instruction.
