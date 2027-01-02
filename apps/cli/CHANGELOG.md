# Changelog

## Unreleased

## 0.107.0

- feat: capture secrets from web pages without showing the agent

## 0.106.0

- feat(tools): fill browser fields with held secrets without showing them

## 0.105.0

- feat(tools): send held secrets to MCP tools without showing them

## 0.104.0

- feat(terminal): add autocomplete and validation for tasks.json
- feat(tools): hold secrets from MCP results without showing them
- fix: show shared question context before the user answers (#148)

## 0.103.0

- Agents are now told to treat passwords, API keys and tokens as secrets: not to print them, put them in commands or files, or ask you to paste them in chat, and to tell you if one is exposed.

## 0.102.2

- Sandboxed commands on macOS now prefer tools you put before `/usr/bin` on `PATH`. Previously, Xcode’s bundled tools could override your chosen versions.

## 0.102.1

- fix: send feedback to Assistant as written, minus credentials

## 0.102.0

- feat: add pinned task buttons to the terminal toolbar

## 0.101.1

- Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.

## 0.101.0

- feat(tools): generate speech with generate_audio
- fix(tools): stop single-line speech clips coming back silent

## 0.100.1

- fix(chat): show large web images at full size

## 0.100.0

- feat(tools): search the web for images by topic

## 0.99.6

- fix(updates): compare local build versions without throwing

## 0.99.5

- ci(release): publish a verified draft stranded by a failed publish call
- refactor: share MCP tool dispatch and model result formatting (#130)

## 0.99.4

- After you remove a custom mode, the CLI now shows Code and its write policy when you start or restore a session that used that mode. Selecting Code explicitly saves it even when it is already shown as the fallback. The first session also respects a project's read-only Code override.

## 0.99.3

- Memory searches now find forgotten records even when active memories match the same words. Automatic recall still excludes forgotten records.
- Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.

## 0.99.2

- refactor: share usage event conversion across SDK streams and headless turns (#124)

## 0.99.1

- The default Codex/OpenAI model is now GPT-6.2 Sol instead of GPT-6.1 Sol. It is used when no model is chosen, and in place of most retired models on ChatGPT/Codex sign-in. Where available, image generation and web tools lent to other providers' models use it too. Saved GPT-6.1 Sol selections are unchanged, and GPT-6.1 Sol stays in the model picker.

## 0.99.0

- Set `"cwd": "${workspaceFolder}"` on a trusted stdio server in your global `mcp.json` to start it in each project's root. Sessions without a project skip that server.
- Code maps refresh faster in large workspaces where many files use only relative imports and re-exports.
- Repository maps and module lookups refresh faster after edits in large standalone projects by avoiding a second read of an unchanged index.

## 0.98.0

- feat(assistant): ask the owner clear questions and take answers in VS Code

## 0.97.6

- Chat history searches are faster when many long messages match the query.

## 0.97.5

- fix(chat): mark collapsed audio results with a speaker badge

## 0.97.4

- Setting `output_tail: 0` now shows no command output lines instead of returning the entire selection. The total line count is still reported.

## 0.97.3

- The CLI uses less CPU while the spinner runs, especially when recent tools have large inputs.
- The CLI uses less CPU and allocates less memory while you type or wait for a reply with large images visible in the transcript.
- The CLI stays more responsive when typing or streaming replies in long chats with many tool calls.

## 0.97.2

- build(deps): bump marked (#77)

## 0.97.1

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#75)

## 0.97.0

- Use MCP servers from a project's root `.mcp.json`. `agentlink mcp status` lists them, `agentlink mcp review NAME` approves or ignores one, and `agentlink mcp revoke NAME` withdraws that decision. Approved servers start when an agent first uses them, and a changed definition asks again. If a project's `.agentlink/mcp.json` is only a link to `.mcp.json`, its servers now need this approval too. Set `readProjectMcpConfig` to `false` in the CLI config to stop reading the file.

## 0.96.1

- Repository map and module neighbor requests use less CPU while another session rebuilds a large project index. Previously, waiting sessions reread the entire unchanged index every 200 milliseconds.
- MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.

## 0.96.0

- New ChatGPT/Codex browser sign-ins now also request the `api.connectors.read` and `api.connectors.invoke` permissions, matching Codex, so features that use ChatGPT's hosted tools can work. Existing sign-ins keep working and do not need to be replaced.

## 0.95.0

- feat: sync Assistant feedback status to the VS Code sidebar (#64)

## 0.94.1

- fix(assistant): stop factory tasks waiting for approvals

## 0.94.0

- Set `"oauthForceDcr": true` on an MCP server to sign in with Dynamic Client Registration when the server advertises client metadata support but rejects AgentLink's client URL without redirecting back.

## 0.93.5

- Cancelling an MCP server sign-in while the browser is still opening no longer crashes the CLI. The same crash could happen when the sign-in timed out or the CLI shut down at that moment. The sign-in now fails with its normal error straight away.

## 0.93.4

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#55)
- chore(cli): refresh third-party notices

## 0.93.3

- build(deps-dev): bump jsdom from 30.1.3 to 31.3.0 (#48)
- build(deps): bump tar from 7.5.22 to 8.1.8 (#49)
- refactor: remove unused private class members

## 0.93.2

- fix(agent): retry a malformed Meridian tool call once

## 0.93.1

- fix(approvals): default the TypeSafe reviewer to Jev 1.16

## 0.93.0

- feat(assistant): search and read earlier chats in the current project
- feat(assistant): forward opt-in development feedback to the Inbox

## 0.92.0

- The bundled Node and workspace hosts support opt-in per-session snapshots that keep approvals and turn ownership with each chat. Existing hosts keep their shared snapshot by default.

## 0.91.0

- Workspace hosts can report session storage usage and set a per-project byte limit. The default remains 16 MiB.

## 0.90.1

- Session storage limits now retain their specific error codes instead of appearing as a revision conflict when saving a turn or a generic failure when starting a scheduled job.

## 0.90.0

- feat(web): detect approximate location from the system timezone

## 0.89.1

- The standalone CLI bundle now ships Node.js 24.24.0 (was 22.23.3), picking up current Node security fixes. Nothing changes for you: the bundle still does not need Node on your PATH.

## 0.89.0

- build(deps-dev): bump node-pty from 1.2.0-beta.15 to 1.2.0-beta.19 (#31)
- build(deps): bump @agentclientprotocol/sdk from 1.8.0 to 2.15.0 (#32)
- feat(web): use more of the Codex web search API

## 0.88.2

- build(deps-dev): bump node-pty from 1.2.0-beta.15 to 1.2.0-beta.19 (#31)

## 0.88.1

- build(deps-dev): bump electron from 44.7.0 to 45.6.0 (#33)

## 0.88.0

- feat(sidebar): show feedback list only in the AgentLink project

## 0.87.1

- build(deps): apply the minor-and-patch group (dependabot #45)

## 0.87.0

- feat(mcp): load workspace-approved server skills on demand

## 0.86.0

- feat(vscode): import portable MCP servers and compare checkpoints in Timeline

## 0.85.1

- The shared MCP client now lets hosts skip OAuth setup for servers that support direct connections but not OAuth. Existing hosts keep their default behavior.

## 0.85.0

- Global AgentLink instructions can now live in `~/.agentlink/AGENTS.md`, the standard filename. It takes priority over `~/.agentlink/CLAUDE.md`, which is still read when `AGENTS.md` is missing or empty, so existing setups keep working. Approved global instruction proposals edit whichever of the two is loaded and create `~/.agentlink/AGENTS.md` when neither exists. Previously AgentLink read and wrote only `~/.agentlink/CLAUDE.md`.

## 0.84.0

- fix(mcp): reject stale named discovery and report failed workspace refreshes
- feat(agent): allow scoped GitHub PR reads for native background research and review

## 0.83.0

- GPT-6.3 Astra replaces GPT-6.2 Astra in the first-party model list and takes over saved GPT-6.2 Astra selections. GPT-6.2 Sol remains available. Since GPT-6.3 Astra does not support Ultrafast, sessions with that speed selected run at Standard.

## 0.82.0

- GPT-6.3 Astra is available through ChatGPT/Codex sign-in and OpenAI API keys, with Fast mode where eligible. AgentLink prefers it for deep-reasoning Codex tasks. Your default model and saved selections stay the same.

## 0.81.0

- feat(mcp): let servers opt into extra modes via mcp.json modes

## 0.80.0

- The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.

## 0.79.0

- feat(indexer): show index disk usage in the sidebar and slim other workspaces' indexes

## 0.78.0

- feat(indexer): skip linguist-generated files in the code index

## 0.77.3

- More context-window rejections now trigger the automatic condense-and-retry instead of failing the turn. AgentLink now recognises llama.cpp ("exceeds the available context size"), LM Studio ("greater than the context length") and Gemini OpenAI-compatible ("exceeds the maximum number of tokens") errors, the `context_length_exceeded` error code, and these messages in any letter case. Before, those errors ended the turn even though condensing could have fixed them. Rate-limit and `max_tokens` output-limit errors are unaffected.

## 0.77.2

- Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
- Context condensing now sends the conversation to the summarising model as one quoted, labelled transcript instead of replaying it as real chat turns. Before, tool output reached the summariser as if the user had said it, so text planted in a file or web page could pose as a user instruction while the checkpoint was being written.

## 0.77.1

- Context condensing now produces a checkpoint with fixed sections (objective, user directives, important details, work state, next steps and relevant files) and frames it as historical context that later messages override. Re-condensing merges the previous checkpoint with an explicit rule so unfinished work isn't silently dropped. Before, a "User Corrections" section written by the summarising model was copied into a standing system reminder, so text planted in a tool result could survive a condense as a permanent instruction.
