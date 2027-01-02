# Changelog

## Unreleased

## 0.87.0 — 2027-01-02

- feat: capture secrets from web pages without showing the agent

## 0.86.0 — 2027-01-02

- feat(tools): fill browser fields with held secrets without showing them

## 0.85.0 — 2027-01-02

- feat(tools): send held secrets to MCP tools without showing them

## 0.84.0 — 2027-01-02

- feat(tools): hold secrets from MCP results without showing them
- fix: show shared question context before the user answers (#148)

## 0.83.0 — 2027-01-02

- Agents are now told to treat passwords, API keys and tokens as secrets: not to print them, put them in commands or files, or ask you to paste them in chat, and to tell you if one is exposed.

## 0.82.2 — 2027-01-02

- Sandboxed commands on macOS now prefer tools you put before `/usr/bin` on `PATH`. Previously, Xcode’s bundled tools could override your chosen versions.

## 0.82.1 — 2027-01-02

- fix: send feedback to Assistant as written, minus credentials

## 0.82.0 — 2027-01-02

- feat: add pinned task buttons to the terminal toolbar

## 0.81.1 — 2027-01-01

- Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.

## 0.81.0 — 2027-01-01

- feat(tools): generate speech with generate_audio
- fix(tools): stop single-line speech clips coming back silent

## 0.80.1 — 2027-01-01

- Large web images, such as full-size Wikimedia originals, now show in replies. Images up to 20 MB and 64 megapixels are scaled to fit the chat, and opening or downloading one gives the original. Before, anything over 4 MB or 16 megapixels was not shown. Images sent to the model keep the smaller limit, and the agent is now told it can still show a larger one.

## 0.80.0 — 2027-01-01

- feat(tools): search the web for images by topic

## 0.79.4 — 2027-01-01

- refactor: share MCP tool dispatch and model result formatting (#130)

## 0.79.3 — 2027-01-01

- Memory searches now find forgotten records even when active memories match the same words. Automatic recall still excludes forgotten records.
- Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.

## 0.79.2 — 2027-01-01

- refactor: share usage event conversion across SDK streams and headless turns (#124)

## 0.79.1 — 2026-12-31

- The default Codex/OpenAI model is now GPT-6.2 Sol instead of GPT-6.1 Sol. It is used when no model is chosen, and in place of most retired models on ChatGPT/Codex sign-in. Where available, image generation and web tools lent to other providers' models use it too. Saved GPT-6.1 Sol selections are unchanged, and GPT-6.1 Sol stays in the model picker.

## 0.79.0 — 2026-12-31

- Set `"cwd": "${workspaceFolder}"` on a trusted stdio server in your global `mcp.json` to start it in each project's root. Sessions without a project skip that server.

## 0.78.1 — 2026-12-31

- Sandboxed commands on macOS now accept common bash habits in zsh: `echo === name` and `[ "$a" == "$b" ]` work, and a glob that matches nothing is passed through as text. Before, zsh stopped with errors such as `== not found` or `no matches found` and could skip the rest of the command.

## 0.78.0 — 2026-12-31

- feat(assistant): ask the owner clear questions and take answers in VS Code

## 0.77.5 — 2026-12-30

- Chat history searches are faster when many long messages match the query.
- Searching workspace history uses less CPU when results include long chats.

## 0.77.4 — 2026-12-30

- Collapsed tool calls and groups now show a speaker icon when they contain generated audio. Remote chat clients can request the audio count without loading the result or the clip.

## 0.77.3 — 2026-12-30

- Setting `output_tail: 0` now shows no command output lines instead of returning the entire selection. The total line count is still reported.

## 0.77.2 — 2026-12-30

- refactor: share the lazy headless turn stream lifecycle (#85)
- refactor: remove the unused tool authorization set (#84)

## 0.77.1 — 2026-12-29

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#75)

## 0.77.0 — 2026-12-29

- Hosts can offer MCP servers from a project's root `.mcp.json` with approval for each server: `@agentlink/node-host` adds `resolveProjectMcpConfigs`, `decideProjectMcpServer`, `revokeProjectMcpServer` and `ProjectMcpApprovalStore`, and shared MCP tools accept `watchProjectFile`. Hosts that do not adopt it are unchanged.

## 0.76.1 — 2026-12-29

- MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.

## 0.76.0 — 2026-12-29

- New ChatGPT/Codex browser sign-ins now also request the `api.connectors.read` and `api.connectors.invoke` permissions, matching Codex, so features that use ChatGPT's hosted tools can work. Existing sign-ins keep working and do not need to be replaced.

## 0.75.0 — 2026-12-28

- feat: sync Assistant feedback status to the VS Code sidebar (#64)

## 0.74.5 — 2026-12-27

- fix(assistant): stop factory tasks waiting for approvals

## 0.74.4 — 2026-12-27

- fix: allow dynamic OAuth registration per MCP server (#58)

## 0.74.3 — 2026-12-24

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#55)

## 0.74.2 — 2026-12-24

- refactor: remove unused private class members

## 0.74.1 — 2026-12-24

- OpenAI-compatible request errors now carry the provider's `reason` as `providerReason`, and a `malformed_tool_call` reason (sent by Meridian when Claude writes a tool call with invalid JSON arguments) is marked `retryable`. Previously it looked like any other permanent provider error. The SDK still does not repeat a request by itself once output has started.

## 0.74.0 — 2026-12-21

- Node hosts can opt into workspace chat search and bounded transcript excerpts over a host-authorized history source. Search results can be paged beyond the first five sessions without storing a history index on disk.

## 0.73.0 — 2026-12-21

- The bundled Node and workspace hosts support opt-in per-session snapshots that keep approvals and turn ownership with each chat. Existing hosts keep their shared snapshot by default.

## 0.72.0 — 2026-12-20

- Workspace hosts can report session storage usage and set a per-project byte limit. The default remains 16 MiB.

## 0.71.1 — 2026-12-20

- Session storage limits now retain their specific error codes instead of appearing as a revision conflict when saving a turn or a generic failure when starting a scheduled job.

## 0.71.0 — 2026-12-19

- feat(web): detect approximate location from the system timezone

## 0.70.0 — 2026-12-19

- **Breaking:** The AgentLink SDK packages now require Node.js 24.11 or newer (`engines.node` was `>=22.19.0`). Upgrade the Node runtime that hosts the SDK before updating; installs with `engine-strict` fail on Node 22.

## 0.69.0 — 2026-12-19

- feat(web): use more of the Codex web search API

## 0.68.0 — 2026-12-19

- feat(sidebar): show feedback list only in the AgentLink project

## 0.67.1 — 2026-12-19

- build(deps): apply the minor-and-patch group (dependabot #45)

## 0.67.0 — 2026-12-18

- Node hosts can opt into MCP Skills with `enableSkills`, list manifests on connected servers and verify individual text files on demand. Hosts control which skills users approve.

## 0.66.1 — 2026-12-18

- The shared MCP client now lets hosts skip OAuth setup for servers that support direct connections but not OAuth. Existing hosts keep their default behavior.

## 0.66.0 — 2026-12-17

- Global AgentLink instructions can now live in `~/.agentlink/AGENTS.md`, the standard filename. It takes priority over `~/.agentlink/CLAUDE.md`, which is still read when `AGENTS.md` is missing or empty, so existing setups keep working. Approved global instruction proposals edit whichever of the two is loaded and create `~/.agentlink/AGENTS.md` when neither exists. Previously AgentLink read and wrote only `~/.agentlink/CLAUDE.md`.

## 0.65.2 — 2026-12-12

- fix(mcp): reject stale named discovery and report failed workspace refreshes

## 0.65.1 — 2026-12-11

- GPT-6.3 Astra replaces GPT-6.2 Astra in the first-party model list and takes over saved GPT-6.2 Astra selections. GPT-6.2 Sol remains available. Since GPT-6.3 Astra does not support Ultrafast, sessions with that speed selected run at Standard.

## 0.65.0 — 2026-12-11

- GPT-6.3 Astra is available through ChatGPT/Codex sign-in and OpenAI API keys, with Fast mode where eligible. AgentLink prefers it for deep-reasoning Codex tasks. Your default model and saved selections stay the same.

## 0.64.0 — 2026-12-11

- feat(mcp): let servers opt into extra modes via mcp.json modes

## 0.63.0 — 2026-12-10

- The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.

## 0.62.0 — 2026-12-09

- feat(indexer): show index disk usage in the sidebar and slim other workspaces' indexes

## 0.61.3 — 2026-12-09

- More context-window rejections now trigger the automatic condense-and-retry instead of failing the turn. AgentLink now recognises llama.cpp ("exceeds the available context size"), LM Studio ("greater than the context length") and Gemini OpenAI-compatible ("exceeds the maximum number of tokens") errors, the `context_length_exceeded` error code, and these messages in any letter case. Before, those errors ended the turn even though condensing could have fixed them. Rate-limit and `max_tokens` output-limit errors are unaffected.

## 0.61.2 — 2026-12-09

- Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
- Context condensing now sends the conversation to the summarising model as one quoted, labelled transcript instead of replaying it as real chat turns. Before, tool output reached the summariser as if the user had said it, so text planted in a file or web page could pose as a user instruction while the checkpoint was being written.

## 0.61.1 — 2026-12-09

- Context condensing now produces a checkpoint with fixed sections (objective, user directives, important details, work state, next steps and relevant files) and frames it as historical context that later messages override. Re-condensing merges the previous checkpoint with an explicit rule so unfinished work isn't silently dropped. Before, a "User Corrections" section written by the summarising model was copied into a standing system reminder, so text planted in a tool result could survive a condense as a permanent instruction.

## 0.61.0 — 2026-12-08

- Adds an Embed Missing Chunks command and sidebar button that embeds only files lacking embeddings, without a full index rebuild.
- Indexing now stops sending embedding requests after fatal OpenAI errors (bad key, no model access, no quota) and shows the error in the sidebar with Set API Key and Open Output actions.
- Ask Agent can now be granted read-only command access to a folder, so it can audit folders containing several Git repositories; edits and escalation are refused there and the command card says Read-only folder.
- Manual MCP sign-in or reconnect now preempts background connects to the same server URL instead of waiting behind them or losing fresh tokens.
- OpenAI-compatible requests no longer replay another provider's thinking as reasoning_content, avoiding rejections after a mid-session model switch.
- AgentLink identifies itself to MCP authorization servers with a Client ID Metadata Document, so sign-in works where Dynamic Client Registration is disabled; Desktop and CLI use a fixed callback path and re-register older clients.
- A reauthentication waiting for a browser sign-in that never returns now shows as connecting with a sign-in hint, and Reauthenticate can replace the stuck attempt.

## 0.60.1 — 2026-11-27

- Web search/fetch results list each citation once, unscoped research background agents run read-only instead of being rejected, spawn results report a read-only command policy, and unrequested transparent images are flagged.

## 0.60.0 — 2026-11-25

- VS Code gains commands and sidebar controls to turn semantic search embeddings on or off, an Embeddings health section, lazy loading of large transcript images for remote views, and faster crashed-window credential queue recovery and indexer stability fixes.

## 0.59.1 — 2026-11-24

- Auto-approved edits to an already open, quiet document no longer wait for the diagnostic delay, and local tool telemetry now records per-step edit timings reported by telemetry:tools.

## 0.59.0 — 2026-11-23

- Read-only sessions can now run tsc/tsgo --noEmit --incremental false type checks, background and read-only research agents get workspace session-history tools, and git rm --dry-run is treated as a Git metadata writer.

## 0.58.1 — 2026-11-23

- Thinking blocks from OpenAI-compatible providers now get a unique ID per response, so thinking after a tool round appears as a new block instead of being appended to the first one.

## 0.58.0 — 2026-11-22

- apply_diff now accepts Codex apply_patch-style hunks with space/-/+ prefixes and bare @@ separators, and failed blocks return a patch_syntax hint with a converted SEARCH/REPLACE diff.

## 0.57.0 — 2026-11-18

- Restores prompt caching for GPT-6.2 Sol and Astra over ChatGPT sign-in by sending tools and instructions as leading input items while keeping full Responses and parallel tool calls.
- Tightens todo_write guidance and system prompts so models skip lists for small tasks, never send todo_write alone, and finish with completeTodos; adds a live TODO eval and bench command for developers.

## 0.56.1 — 2026-11-18

- OpenAI-compatible streamed chat requests now ask for usage data, so servers like Meridian report accurate token and cache counts; stream_options is also reserved against body mapping collisions.
- GPT-6.x Astra and Sol models over ChatGPT sign-in now use full Responses instead of Responses Lite, so they can make multiple parallel tool calls in one reply.

## 0.56.0 — 2026-11-18

- Fixes a bug where a failed disk write while creating the keychain mutation lock left a stale lock behind, which blocked Codex sign-in and token refresh until the lock was removed by hand.
- Adds GPT-6.2 Astra and Sol to the Codex/OpenAI model picker. Also makes GPT-Image-2.6 Flare the default for generate_image, adds a complexity option, a served_image_tool field and the agentlink.imageGeneration.credential setting, and rejects input_fidelity earlier.

## 0.55.1 — 2026-11-12

- Image-heavy sessions on OpenAI-compatible providers no longer exhaust memory, because request bodies are encoded into a single off-heap buffer with identical wire bytes.

## 0.55.0 — 2026-11-12

- MCP stdio servers can set a working directory via cwd, list_mcp_resources and list_mcp_prompts accept an optional server filter, and sandboxed commands timed out into the background keep their network review so watchers continue working.

## 0.54.0 — 2026-11-12

- spawn_background_agent accepts an explicit reasoningEffort for native background agents, overriding configured review and task defaults, with reasoning_effort kept as a legacy alias and ACP agents rejecting it.
- Reduces memory spikes in image-heavy chats by avoiding duplicate Codex history translation, rejecting oversized replay snapshots before serializing them, and loading background-agent images only in panes viewing that transcript.
- Background agents no longer hit elapsed-time budget exhaustion early; the deadline is rechecked and the timer rescheduled if it fires before the hard limit.

## 0.53.0 — 2026-11-10

- Background agent status now shows every running tool (longest-running first), redacted execute_command commands and terminal IDs, pending approvals, and a technical_blocker reason when a worker stops without a recorded denial.

## 0.52.1 — 2026-11-10

- Background agent questions and approvals no longer become resume anchors or pending tasks after condense or resume, so answered questions are not replayed to the coordinator.

## 0.52.0 — 2026-11-10

- Browser gateway relay now shows agent communication cards, handoff chips, and background agent prompts and routing reasons on remote surfaces, negotiated through a new additive transcript-agent-context-v1 feature.
- find_and_replace globs now skip git-ignored files in VS Code (with an include_ignored opt-in and ignored_files_skipped reporting), and the CLI and Assistant glob walk refuses over-limit globs instead of editing a partial set.

## 0.51.0 — 2026-11-08

- Request info now shows the selected, sent and provider-confirmed speed tier (Fast/Ultrafast) for Codex requests, including in the browser remote view, and the SDK exposes the new service tier fields.

## 0.50.0 — 2026-11-07

- Adds a read-only list_models tool so agents can search the configured model catalog for exact model and provider IDs before choosing a background-agent model in VS Code, CLI, Assistant, and the SDK (new model-discovery entry point).

## 0.49.0 — 2026-11-06

- Adds allowlisted Codex request identity diagnostics logged in the VS Code Output channel and helper stderr, and exports opt-in fetch and WebSocket connector wrappers from the SDK core package.

## 0.48.1 — 2026-11-06

- find_and_replace now rejects globs matching over 500 files instead of silently editing a truncated subset, and MCP connections with stale configuration are marked as errors after a rejected tool call.

## 0.48.0 — 2026-11-05

- VS Code chats and the browser remote view can now watch an exact MCP resource per session, with approval-gated notifications, automatic delivery and idle waking, plus new SDK resource-subscription and read-option APIs.

## 0.47.0 — 2026-11-04

- Ask Agent messages queued mid-turn now stay visible in the browser relay view, and the interject-at-next-break controls work again over the relay.
- Connected MCP servers' prompts now appear as /server:prompt slash commands with argument parsing and completions, and their text is added to the chat only after approval, with optional saved rules.

## 0.46.1 — 2026-11-04

- MCP connections that reuse a remembered 2026-07-28 protocol verdict now refresh the server's capabilities once and reconnect if they changed, so servers updated in place are noticed immediately instead of after 7 days.

## 0.46.0 — 2026-11-04

- AgentLink now advertises an MCP session-context extension and sends session id, label, kind and parent session id in tool call _meta to servers that opt in; the VS Code extension supplies the context and the SDK node-host exposes new exports.

## 0.45.0 — 2026-11-03

- MCP URL elicitation requests on the 2026-07-28 revision, which carry no elicitationId, are now shown to the user instead of being silently declined.
- **Breaking:** Where ask_user is available, the agent now asks with an ask_user card instead of ending turns with waiting_for_user, which is no longer offered and is rejected there; hosts like the Assistant keep waiting_for_user.

## 0.44.0 — 2026-11-03

- Adds a manual-smoke MCP testbed server and checklist under node-host test fixtures; it is test-only and does not change any shipped behaviour.
- **Breaking:** MCP form and URL requests now appear as an Activity Shelf card with separate Decline and Cancel actions, readable field labels and optional markers, and the tool row records the answers; progress without a total no longer repeats the count.

## 0.43.0 — 2026-11-03

- MCP connections now negotiate protocol 2026-07-28 with fallback to the older handshake, remember the result per server for 7 days, add a per-server `protocol` setting in mcp.json, and reopen dropped change-notification streams.

## 0.42.1 — 2026-11-03

- MCP client moved to the v2 SDK packages with the same protocol negotiation, adding RFC 9207 issuer checks on OAuth sign-in callbacks and preserving catalog page limits and auth-recovery behaviour.

## 0.42.0 — 2026-11-03

- MCP tool calls now show live progress (bar, percentage and server message) under the running tool row in VS Code and the browser view, with SDK support for progress callbacks and a new data-plane feature.}

## 0.41.1 — 2026-11-02

- Updates 18 minor and patch dependencies (MCP SDK, openai, undici, unpdf, preact, react, keyring, electron-builder and others) across all shipped components.

## 0.41.0 — 2026-11-02

- Auto Continue prompts and the hidden TODO continuation now reach the model labelled as automated AgentLink messages, not user approval, while the transcript still shows the plain prompt, and the default continuation no longer mentions approval.

## 0.40.0 — 2026-11-02

- `SystemPromptCapabilities` adds `backgroundAgentImages` and `backgroundAgentModeRouting`. `deriveSystemPromptCapabilities` leaves both off, so a host whose `spawn_background_agent` lacks image handoff or explicit `mode`/`permissionProfile` gets VS Code's background agent guidance without them. With every capability on, the prompt is unchanged.

## 0.39.0 — 2026-11-02

- `@agentlink/core/background-agent-tools` adds VS Code's task-class and budget policy: `normalizeTaskClass`, `isReviewTaskClass`, `BASE_REVIEW_TASK_CLASS`, `isResearchTaskClass`, `isSharedBudgetMemberTaskClass`, `inferReviewTier`, `getBudgetHardLimitRatio`, `getEngineHardLimit`, `resolveBackgroundBudget`, the `AGENT_BUDGET_PROPERTY` schema and `AGENT_BUDGET_DESCRIPTION`, and the `parseModelTierInput` and `parseAgentBudgetInput` readers. VS Code delegates to them unchanged.

## 0.38.0 — 2026-11-02

- New browser-safe `@agentlink/core/background-results` subpath: VS Code's background result envelopes (`fleetResultSchemas`, `getFleetResultSchema`, `validateFleetResult`, `isFleetResultEnvelope`), the background `set_task_status` (`backgroundSetTaskStatusTool`, `checkBackgroundTaskStatusResult`), the tolerant envelope parse (`parseFleetResultEnvelopeDetailed`), `formatFleetResultEnvelope`, `withFleetResultInstruction`, and `describeExpectedResultIssue`/`MISSING_TEXT_RESULT_ISSUE` for `incomplete_expected_result` failures. New Node-only `@agentlink/core/review-scope` subpath: VS Code's `captureReviewScope`, `assertReviewScopeAvailable` and `buildReviewHandoff`. `@agentlink/core/background-agent-tools` adds the `REVIEW_SCOPE_PROPERTY` and `EXPECTED_RESULT_PROPERTY` schemas with `parseReviewScopeInput` and `parseExpectedResultInput`. VS Code delegates to all of them unchanged.

## 0.37.0 — 2026-11-02

- Reduces session-history indexing memory use and delays the history backfill; get_background_result failure JSON now includes a recovery explanation when a run is not retryable.
- review_findings results accept an optional bounded checked list of coverage notes, which is requested from reviewers and shown under Checked in results and cards.
- Documents attached to chats on OpenAI-compatible models no longer fail: text documents are inlined, and PDFs are sent as file parts when the new supportsDocuments option is set, otherwise replaced by a note.

## 0.36.1 — 2026-11-01

- set_task_status now rejects continuation fields with waiting_for_user, failed calls no longer end the turn or show as final-status cards, legacy waiting cards hide next-step actions, and prompts steer the agent to finish safe work before waiting.

## 0.36.0 — 2026-11-01

- `@agentlink/core/background-agent-tools` adds VS Code's `appendOwnershipHandoff` (with a `"workspace"` backend for hosts where a child without owned paths cannot write) and the `OWNED_PATHS_PROPERTY` and `FORBIDDEN_PATHS_PROPERTY` schemas. VS Code delegates to them unchanged.
- New `@agentlink/core/background-agent-tools` subpath: VS Code's background agent types (`SpawnBackgroundRequest`, `BackgroundAgentStatusResult`, `BackgroundAgentProvider` and the rest), its `get_background_status`, `get_background_result`, `kill_background_agent` and `steer_background_agent` definitions, `getBackgroundResultToolDefinition({ interruptsOnUserMessage })`, and the result payload builders (`buildBackgroundStillRunningPayload`, `buildBackgroundWaitInterruptedPayload`, `buildBackgroundWaitCancelledPayload`, `buildBackgroundDenialPayload`, `buildBackgroundStatusDenial`, `buildBackgroundFailurePayload`, `buildBackgroundResultsPayload`). VS Code delegates to them unchanged.
- `@agentlink/core/interaction-tools` adds VS Code's `switch_mode`: `SWITCH_MODE_TOOL`, `switchModeToolDefinition({ approveForMe })`, `buildSwitchModeResultPayload`, `buildModeSwitchSkippedPayload`, `buildModeSwitchResumePrompt` and `MAX_MODE_SWITCH_RESUMES`. A host tool's `endTurn` can carry `skippedResult`, the payload later calls in the response receive (default unchanged), and `ignoreInterjections`, which ends the turn even with a queued user message, as VS Code does after a mode switch. VS Code delegates unchanged.
- New `@agentlink/core/command-classifier` subpath: VS Code's command classifier, including `isCommandEligibleForReadOnlyExecution` and `isCommandPathInsideWorkspace`. New browser-safe `@agentlink/core/shell-command` subpath: VS Code's shell lexer and compound-command splitter. VS Code delegates to both unchanged.
- `@agentlink/core/command-output` also exports `COMMAND_OUTPUT_FILTER_SCHEMA_PROPERTIES` (the JSON Schema for VS Code's `output_*` filter parameters) and `parseCommandOutputFilter`.
- New `@agentlink/core/command-output` subpath: VS Code's command output filter (`filterCommandOutput` with `output_grep`, `output_grep_context`, `output_offset`, `output_head` and `output_tail`, the 200-line default and 64 KiB bound) and `redactCommandOutput`.
- `buildBasePrompt` takes `codingAssistant: false` to leave out the "primarily a coding assistant" rule for a general assistant. It defaults to true, so VS Code's text is unchanged.
- Agent modes for hosts: `TOOL_GROUPS` and `getToolsForMode` moved to `@agentlink/core/agent-modes`; `buildModesOverviewSection({ builtInModes, modeSwitching })` describes modes for hosts without `switch_mode`; `buildModePrompt` and `formatModeInstructionBlock` take `capabilities` and drop mode-switching, background-agent, rich-output and (new `reviewTempWrites` capability) Review temporary-file text a host can't honour. Session records gain an optional `mode` slug (`isAgentSessionMode`), set with `createSession({ mode })` or the new `sessions.setMode`, and returned in summaries. VS Code's text and tool groups are unchanged.
- `@agentlink/core/system-prompt`: `deriveSystemPromptCapabilities(toolNames)` maps a host's registered tools to guidance capabilities, `buildSessionHistoryRecallGuidance` names only the recall tools present, and new `autoContinue`, `sessionHistoryRecall` and `workspaceSessionRecall` capabilities drop Auto Continue, `ask_user` and `set_task_status` sentences a host can't honour. VS Code's text is unchanged.
- New `@agentlink/core/system-prompt` subpath: VS Code's system prompt guidance as builders (`buildBasePrompt` for both profiles, `buildModePrompt`, `formatModeInstructionBlock`, `getProviderPrompt`, and the modes overview, Compose routing, background and session-recall sections). `SystemPromptCapabilities` leaves out guidance for tools a host does not register; `FULL_SYSTEM_PROMPT_CAPABILITIES` reproduces VS Code's text. Surface identity and filesystem probes stay with the host.
- New `@agentlink/core/agent-modes` subpath: `BUILT_IN_MODES`, `buildUnionAgentMode`, `getAllModes`, `resolveMode`, and `parseCustomModesJson` / `mergeCustomModeSources` with `CUSTOM_MODE_FILE_PATHS`, so hosts read the files and core applies the priority rules.
- `WorkspaceSessionHistory` commits index backfill in batches through a new optional `WorkspaceSessionHistoryIndex.publishBatch`, retrying a failed batch one session at a time. Reconciliation a search starts now runs on the background budget instead of stopping when the search stops waiting.

## 0.35.0 — 2026-10-26

- Ask Agent dev servers now run inside the macOS sandbox with local port binding, and Approve for Me auto-approves new empty folders under ~/AgentLink; the sandbox launcher gains an additive allowLocalBinding option.</br>

## 0.34.0 — 2026-10-25

- Final status cards in VS Code now include a frozen Work summary with per-file rows and expandable read-only diffs, also served on demand to browser and Desktop remote views and exposed as new protocol types.
- Chat tabs now show Needs input when they own a pending question or approval, including restored questions and ones raised by background agents, and the VS Code and browser tab lists refresh when that changes.

## 0.33.0 — 2026-10-23

- Ask Agent can now run long-running background commands (dev servers, watchers) in granted folders, with new list_commands and stop_command tools, a Background label and time limit on command cards, and edits that wait for commands that can write in the folder.}]}</br>```json is not allowed so I will

## 0.32.0 — 2026-10-23

- Ask Agent commands in granted folders can request internet access with per-destination approval cards, or run unsandboxed with a this-computer-only Full terminal access approval; the sandbox launcher gains a publicNetwork option.

## 0.31.0 — 2026-10-23

- Ask Agent can now run sandboxed commands in folders you grant for commands, each behind an approval card with Run, edit or Reject. New grants can only be added from the same computer, and workspace-host and the approval protocol gain sandbox options.

## 0.30.0 — 2026-10-23

- On Linux, `createKeychainSecretStorage(...)` and everything built on it now default to `linuxStore: "secret-service"` instead of the native default that silently fell back to the reboot-volatile kernel keyring. A missing session bus or Secret Service fails with the new `LinuxCredentialStoreUnavailableError` (`code: "linux_credential_store_unavailable"`, `reason: "no_session_bus" | "secret_service_unavailable"`). Pass `linuxStore: "keyutils"` to keep using the kernel keyring. macOS and Windows are unchanged.
- `@agentlink/sandbox` can now run piped launches under bubblewrap on Linux x64 and arm64: `createNodeSandboxHelperTransportFactory` accepts `platform: "linux"` and an optional `ripgrepPath`, launch metadata reports `backend: "bubblewrap"`, and the new `checkLinuxSandboxPrerequisites` reports whether bubblewrap, socat, ripgrep, `apply-seccomp` and user namespaces are usable. The helper refuses Linux launches when any of them is missing.
- `@agentlink/sandbox` behavioural attestation accepts `backend: "bubblewrap"` with `platform: "linux"` fingerprints, which must report the new `SandboxBehaviorNamespacedNetworkConfinementCheckResult` (host loopback unreachable) instead of Seatbelt's loopback checks; mismatched backend/platform pairs are rejected. `resolveSandboxNodeRuntime` now resolves Linux Node runtimes (the `probe` option receives the platform as a fourth argument), Linux launches share only `/tmp` (no `/private/tmp`), and `LINUX_SANDBOX_WARNINGS` is exported. `TerminalSandboxAttestationSummary.backend` in `@agentlink/protocol` now allows `"bubblewrap"`.

## 0.29.0 — 2026-10-23

- Adds piped sandboxed process launches (launchSandboxedProcess, prepareWorkspaceSandboxLaunch, createSandboxedWorkspaceProcessLauncher) so hosts without a terminal can run commands through the macOS sandbox, with VS Code terminal behavior unchanged.

## 0.28.1 — 2026-10-23

- Moves portable sandbox modules into a new private @agentlink/sandbox workspace package that joins the SDK release unit, with old paths re-exporting it so existing behavior is unchanged.

## 0.28.0 — 2026-10-23

- search_workspace_sessions gains an opt-in include_worktrees flag that also searches saved sessions from sibling git worktrees, with origin labels and a read-only reader that never modifies those histories.
- **Breaking:** CLI and Assistant workspace-host sessions now use read_file with view "context" for first-pass file context, replacing the get_context tool, with Git status, hashes, dedupe, long-line paging, symbols, diagnostics and JSONC redaction.

## 0.27.0 — 2026-10-22

- Failed scheduled MCP server reconnects are now logged instead of crashing the CLI with an unhandled rejection.
- Shared Keychain writes are skipped when the value is unchanged, so VS Code, CLI and Desktop stop re-prompting for Keychain access after another surface rewrites the item.
- Signed macOS builds route shared Keychain access through an AgentLink Credentials helper so one Always Allow covers VS Code, CLI and Desktop; the CLI runtime is renamed to AgentLink CLI and the node-host SDK exports helper configuration functions.
- Credentials helper requests are queued across consumers and processes so macOS does not show a stack of Keychain prompts, and the queue is held until a timed-out helper exits.
- OpenAI-compatible provider migration state is read from a private local file so startup needs only one Keychain prompt, with deletion tombstones preventing legacy keys from being resurrected.
- The CLI and Desktop now share one standalone MCP OAuth Keychain vault, lazily importing their older items and keeping them as compatibility replicas, and node-host exports a new createStandaloneMcpCredentialRepository.
- The core agent engine now forwards all standalone run options (model request controls) to turn preparation instead of only a selected few.

## 0.26.1 — 2026-10-22

- Condensing no longer fails with MCP servers that declare draft-07 input schemas, the CLI /condense threshold shows current values after a VS Code change, and the CLI composer converts carriage returns to newlines.

## 0.26.0 — 2026-10-21

- The VS Code agent can now search and read earlier sessions in the same project through new tools backed by a local index, and the shared service ships as @agentlink/core/workspace-session-history. Continue prompts now wrap commands in backticks.

## 0.25.0 — 2026-10-21

- Guardian- or Jev-approved low/medium-risk public sandbox destinations are saved as exact session-scoped allow rules so later commands to the same site skip review, and tool guidance now steers web research to web_search/web_fetch over curl/wget.

## 0.24.1 — 2026-10-21

- Condensing now works on Codex models, the CLI shows the underlying cause of failed turns, the activity count ignores the Context row, and Escape returns focus to the composer.

## 0.24.0 — 2026-10-21

- The standalone CLI gains /condense and /condense threshold, sharing per-model condense thresholds with VS Code, backed by new SDK condense APIs (manual trigger, sessions.condense, host.condenseSession, condense.thresholds).

## 0.23.0 — 2026-10-21

- The CLI and Assistant now condense long conversations mid-turn and estimate request size like VS Code (about four characters per token), so they condense near VS Code's threshold instead of failing early.

## 0.22.0 — 2026-10-21

- Long CLI and Assistant chats are now automatically condensed with VS Code's summariser near the context limit or after a too-long rejection, and the SDK gains opt-in contextCondenser, a condense option, and condense turn events.

## 0.21.0 — 2026-10-21

- The CLI and Assistant now offer search_session_history and read_session_excerpt once a chat has an earlier turn, and the SDK adds context-condense, todo-tool, and session recall exports and options; VS Code behaviour is unchanged.

## 0.20.0 — 2026-10-21

- The SDK, CLI, Assistant and Ask Agent now share VS Code's instruction, rule and skill discovery, adding load_skill, read_skill_resource and load_rule. The CLI replaces list_artifacts/load_artifact with these tools.

## 0.19.0 — 2026-10-20

- The standalone CLI and Assistant session runners now offer get_repo_map and get_module_neighbors from a shared lightweight structural index, and workspace-host gains an optional structuralIndex option.

## 0.18.0 — 2026-10-20

- The CLI gains web_fetch (public sites only) and web_search (Codex hosted search, or a SearXNG server set in web.searxngUrl). Shared web tools and readable-HTML helpers are now exported from the SDK packages, and the Assistant uses them with its network presets unchanged.

## 0.17.2 — 2026-10-20

- Updates runtime and dev dependencies (ACP SDK, dompurify, marked, openai, zod, keyring, vitest) to newer minor and patch versions.

## 0.17.1 — 2026-10-20

- Fixes Dependabot override resolution for dompurify and normalizes a missing keychain entry (null from newer @napi-rs/keyring) to undefined so secret reads behave consistently.

## 0.17.0 — 2026-10-20

- Ask Agent in Desktop and the browser can now interject queued messages at the next tool break, and confirmed queued messages no longer vanish from the queue panel; retried and answered-question turns now send queued messages when they end.

## 0.16.0 — 2026-10-19

- Auto-condense now prepares the conversation summary in the background shortly before the threshold, so condensing no longer pauses the turn; it can be disabled with the new agentlink.backgroundCondense setting.

## 0.15.2 — 2026-10-19

- MCP servers whose tool lists use boolean property schemas now load, with non-standard tools repaired or skipped individually, and unreadable responses no longer trigger endless automatic retries.

## 0.15.1 — 2026-10-19

- MCP connections now fail with an error when the initial tools/list request fails (e.g. a 401 after handshake) instead of reporting connected with an empty tool catalog.

## 0.15.0 — 2026-10-18

- Workspace-host gains an optional prompt identity and a pluggable command execution backend, and the OpenAI-compatible provider now forwards the Meridian session-affinity option it previously dropped.
- File reads, writes, search and the git status probe can now run through an injected execution backend, with a new filesystem port in node-host; local behaviour is unchanged by default.
- The assistant server can now create workspace sessions, stream turn events over SSE, run server-owned turns and take approvals bound to an exact interaction; core and workspace-host gain supporting exports and options.
- The assistant server gains ChatGPT (Codex) sign-in with codex-login/codex-logout commands, a hardened Docker container deployment, and more robust file locks. The node-host Codex OAuth manager can now use custom storage and finish sign-in from a pasted redirect URL.
- Agents can start read-only background children, such as a reviewer on a role-selected model. The assistant server gains routes to list, steer, stop and approve those children.
- Background agent lifecycle, phase and current-tool changes are pushed to the parent session's event stream, so clients no longer need to poll. The supervisor also tracks tool completion more accurately.
- Assistant chats now run in-project file edits and foreground commands without approval by default, with a per-session approval-mode switch. Recorded tool authorizations are now single-use in the turn kernel.
- The Assistant's chat sidebar and project switcher now show live working, needs-you and unread status, and chats keep running when you switch to another chat.
- Assistant projects get per-project network presets (Open web, Dependencies only, Off) enforced by a signed egress policy, plus read-only web_fetch and web_search tools and an optional SearXNG compose overlay.
- The Assistant shows the open chat's background agents as Agent Fleet cards with transcripts, steering, stopping and child approvals.
- The Assistant web app gains a Jobs panel and an Inbox with an unread badge, live-following of run chats with approval cards, and a server-side inbox for finished, failed, blocked and approval-waiting runs.
- Assistant chats can create, change, delete and list scheduled jobs via new tools, always requiring owner approval with an exact preview card, and the workspace host gains an approvalHostTools option.
- Failed or blocked job runs now keep a redacted description of what actually went wrong, shown in Jobs history and the Inbox, via a new onTurnError hook threaded through the core engine, node host and workspace host.
- feat(assistant): reference repositories on coding tasks
- Chat turns get larger step limits (more for coding tasks), and tasks that hit the per-turn limit automatically continue in the same chat instead of failing.
- feat(assistant): task chats are real chats, and messages steer running turns
- feat(assistant): long-running sessions with Auto Continue and a notify-only runaway guard
- feat(assistant): the assistant chooses how to handle a request, with work here and no card for repeat work
- feat(assistant): session runners, one container per coding task session with models and tools on the control plane
- fix(assistant): keep chats by project ID so restores keep them; tell the owner about chats stopped by a drain
- When the host provides MCP tools through approval tools, the model is told how to use find_mcp_tools and call_mcp_tool instead of being told MCP is not enabled.
- feat(assistant): persona, time zone and quiet hours
- feat(assistant): memory the owner can see, correct and forget
- feat(assistant): deleting a chat deletes it, with stated retention
- feat(assistant): watches that only ask a model when a page changed
- feat(node-host): let Codex account saves check authority under the lock
- fix(core): keep admitted steering messages when a model call fails

## 0.14.0 — 2026-10-18

- Write results now warn when format-on-save changes far exceed the reviewed edit and require a reread, and development builds can inspect host-recorded approval provenance for MCP and managed-network commands via diagnose_activity.

## 0.13.0 — 2026-10-15

- `@agentlink/node-host` adds `createNodeHostWebImageTools(...)`: `inspect_page_images` lists a public page's images and `present_images` retrieves image URLs or candidates so the model can see them and the host can show them with source attribution. Agents show images with Markdown; `resolveImageSource(sessionId, src)` resolves `![alt](source)` in agent output to bytes and attribution (automatically for URLs seen in the session, otherwise after user confirmation), so hosts never load remote URLs in their UI. Retrieval is public-address-only with byte, pixel and per-turn limits; `getImage(...)` returns retained bytes. Adds `undici` and `parse5` as node-host dependencies.
- Adds the browser/edge-safe `browser-runtime` entry for the existing tool loop, execution limits, web contracts and Codex Responses request/stream processing. Full engines and provider factories remain Node-only. Responses byte limits now use the shared platform-neutral UTF-8 helper.
- Adds `codex-device-auth` protocol helpers for Codex's documented device-code flow, including fixed endpoints, bounded challenge/poll parsing and expiry/cancellation checks. Hosts still own polling, token exchange, refresh and secure storage; existing desktop PKCE is unchanged.
- Extends packed-consumer browser/edge checks and adds browser-like multi-step/parser and device-auth fixtures.

## 0.12.0 — 2026-10-10

- `transcribeCodexAudio` now uploads by default through undici with a narrower TLS cipher list, so Electron and other Node hosts no longer hit ChatGPT's Cloudflare challenge (`challenge_blocked`) without a custom `fetch`. Proxy environment variables are honoured. `createCodexTranscriptionFetch()` and `CODEX_TRANSCRIPTION_TLS_CIPHERS` are exported from `@agentlink/core/codex`. Adds `undici` as a dependency, loaded only on first transcription.

## 0.11.0 — 2026-10-10

- web_search and web_fetch now work on any model by borrowing the ChatGPT/Codex OAuth standalone web route when signed in, in VS Code and Browser Ask Agent; tool descriptions advise trying native web first, then MCP web tools.

## 0.10.0 — 2026-10-10

- Adds `@agentlink/core/voice`, a browser-safe entry point for live dictation: `VoiceActivitySegmenter` cuts recorded PCM into utterances at natural pauses, reports meter levels, and signals auto-stop after silence, alongside `resampleToPcm16` and `encodeWavPcm16`. Pair it with `transcribeCodexAudio` to show text as the user speaks.

## 0.9.0 — 2026-10-10

- Adds a composer microphone button for Codex voice dictation in VS Code, browser, Ask Agent and Desktop, plus a new transcribeCodexAudio SDK API in @agentlink/core/codex.

## 0.8.0 — 2026-10-09

- Codex sign-in callback now listens only on loopback and ignores requests with the wrong state, and SDK hosts gain listenForCallback() and a linuxStore option to require Secret Service for credential storage.

## 0.7.1 — 2026-10-09

- Inline images are now counted at a fixed token cost in the OpenAI-compatible usage fallback, preventing repeated automatic condensing after a screenshot.
- Budget-exhausted background results include a completed-tool digest, sandboxed gh keyring failures get host-credential guidance, more config secrets are redacted, and compose telemetry records rejected children.

## 0.7.0 — 2026-10-09

- In multi-project workspaces, the AgentLink Terminal panel now shows its own in-panel directory chooser (keyboard navigable, cancellable) instead of VS Code's top-of-window quick pick.
- Adds per-model prompt profile selection: compatible models accept promptProfile (compatibility or reasoning), applied across VS Code, Browser Ask Agent, Desktop and the CLI, with new Codex defaults and a new SDK prompt-profile entry point.
- send_feedback now preserves complete reports up to 128 KiB, and get_feedback gains id lookup with paging to retrieve the full record, while lists and the sidebar label shortened previews.
- Adds save_without_formatting to find_and_replace, recovers expired Streamable HTTP MCP sessions, indexes tiny files, and lets embedded hosts set maxAttachments to 0.
- Updates AI SDKs (openai, MCP SDK, ACP SDK, zod) and other in-range dependencies, and makes sandbox runtime packaging tolerate hoisted dependencies.
- Bumps pinned runtime dependencies including sandbox-runtime, keyring, ajv, electron, ws and yaml.
- Bumps Node library majors (eventsource, simple-git, https-proxy-agent, commander, marked, osx-sign) and fixes shadow-repo checkpoint creation that was silently failing.
- Bumps the oxfmt formatter and applies formatting-only changes.
- Adds the promptProfilePolicy module to the core package's CommonJS build so its export is available to CommonJS consumers.

## 0.6.1 — 2026-10-07

- The CLI no longer prompts for approval of user-configured MCP servers at turn start, and their startup connections run in the background so the first turn isn't blocked; project-sourced servers still prompt.

## 0.6.0 — 2026-10-07

- Adds a Sign in button for MCP servers awaiting browser sign-in, a 10-minute OAuth window with silent recovery, scoped Review-mode PR publication under Approve for Me, and versioned Guardian policy and telemetry.

## 0.5.0 — 2026-10-06

- Selecting a skill from the slash picker now activates it directly on the host before the model request, with an Activated by you card, stale-revision handling, and queued-message recovery.

## 0.4.1 — 2026-10-05

- Failed MCP servers now show complete, redacted startup errors and process stderr in the MCP manager and stay visible to the agent through find_mcp_tools instead of looking missing.

## 0.4.0 — 2026-10-05

- Dev-mode send_feedback gains optional category, suspected cause, and suggested change fields for bugs, improvements, and feature requests, with sidebar display and search, plus updated agent guidance and an additive FeedbackEntry protocol type.

## 0.3.0 — 2026-10-04

- Adds `createAgentClient` for request-scoped text, text streaming, typed JSON, and bounded tool workflows without session or lease storage, plus generic OpenAI-compatible, standalone OpenAI Responses API-key, and standalone Codex OAuth provider factories. The Responses backends preserve authoritative completion/refusal/truncation evidence, map supported native JSON Schema to `text.format`, enforce bounded output/retry controls, keep credentials request-scoped, and reject unsupported endpoint/model options before dispatch.
- Upgrades the OpenAI SDK to 7.10.0; its Node 22 minimum is compatible with the existing Node 22.19+ runtime requirement. Existing Codex streaming and cache-routing contracts remain unchanged.

- Supports Codex OAuth prompt cache keys and optional runtime-only `CodexTurnState` routing in the shared stream/completion helpers. Hosts allocate a fresh holder per logical turn, bind conversation and private auth identity, and never persist it. The transport captures/echoes the first valid turn-state header and retries explicit pre-stream routing-field rejection once without the optimization.

- Adds runtime, session, and turn reasoning-effort selection with deterministic `turn > session > runtime` precedence and explicit `"none"` disabling.
- Fails closed when an OpenAI-compatible reasoning effort cannot be represented by the selected model or configured wire mode.
- Adds an explicit durable/ephemeral transcript policy. Ephemeral mode keeps ordinary chat in a host-supplied transcript store while durable session records remain transcript-free.
- Requires consumed durable interactions to discard their private continuation while retaining replay-rejection metadata.
- Adds the repository-level `vendor:core-sdk` workflow for content-addressed paired artifacts, a hash manifest with reproducible option/peer-dependency metadata, optional Node-host inclusion, default isolated clean-install verification, and fail-closed opt-in pruning of superseded manifest-owned artifacts.
- Adds high-level session `inspect`, `hydrate`, `cancel`, `recoverInterrupted`, and `delete` operations so hosts can restore pending approvals, stop local turns, recover stale work, and clear session/transcript state without manipulating repositories.
- Adds a framework-neutral Web `Request`/`Response` handler with bounded JSON ingress, explicit authentication/origin/rate hooks, lifecycle dispatch, least-disclosure hydration projection, and NDJSON turn streaming.
- Adds a framework-neutral browser client/controller over create, inspect, hydrate, recover, turn, resume, cancel, delete, NDJSON decoding, exhaustive ordered event reduction, stable errors, and refresh-safe approval resume sequencing.
- Hardens the Node-host file store with configurable byte/session/interaction bounds, consumed-approval retention and pruning, v1-to-v2 migration, private modes, dead-PID lock recovery, and orphan cleanup while preserving atomic CAS/fencing semantics.
- Adds `defineZodTool(...)`, binding generated JSON Schema and one canonical parsed/defaulted/transformed object to approval display, durable resume, and execution, with Zod 4 declared as a compatible host-supplied peer dependency.
- Adds a reusable host approval conformance runner for allow-once, deny, replay, revision tampering, restart, and principal isolation.
- Adds stable coarse public error categories and bounded host-authored tool presentation metadata across core and browser-safe transport events.
- Preserves sanitized provider authentication/rate-limit/unavailable categories and retryability while keeping raw provider messages private.
- Makes embedded Web response-body cancellation settle blocked generators, restores hydrated pending-approval tool blocks, and adds parsed request/session policy data plus configurable message/session validation.
- Adds restart-stable local file-backed turn leases with durable monotonic fencing that advances beyond persisted session fences.
- Completes full E8 packed acceptance with the exact Node-host/core/protocol set and a principal-bound, per-request-authorized remote MCP tool through the core turn loop.
- Extends the shared Codex E2 slice at `@agentlink/core/codex`: model catalog/capabilities, OAuth remapping and migrations, reasoning/text-verbosity policy, Responses API request/message/hosted-tool translation, response-stream parsing and execution, provider replay/citations/usage projection, completion collection, normalized errors, client identity, endpoint/header/cache policy, host-injected OpenAI client construction, and request-scoped credential refresh/account fallback now have package-owned ESM/CommonJS output while existing extension behavior remains behind guarded compatibility facades.

## 0.1.0 — 2026-09-02

Initial private SDK proof release.

- Provides the Node-only conversational engine, principal-scoped model runtime, schema-validated host tools, durable interactions, session repositories, and turn lease/fencing contracts.
- Documents the reviewed root/subpath API surface, production-host responsibilities, data-egress boundaries, validation, and paired-artifact rollback in `README.md`.
- Is proven by the isolated packed-consumer fixture and the non-MCP WealthFlow consumer.

### Compatibility

`0.1.0` is a private pre-release package. Install `@agentlink/core` and `@agentlink/protocol` from the same packed artifact set; include the exact matching `@agentlink/node-host` artifact when using its MCP or host capabilities. Public npm publication, hosted per-user OAuth, and a stable `1.0` compatibility guarantee are deferred.
