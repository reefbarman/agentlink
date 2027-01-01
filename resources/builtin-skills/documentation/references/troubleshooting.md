# Troubleshooting AgentLink

Use this guide for common setup and runtime problems. For exact settings and limits, use the [package contract](package-contract.md).

## I cannot install AgentLink

- The simplest path is the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlink.agentlink): install **AgentLink** (`agentlink.agentlink`) from the Extensions view. It requires VS Code 1.140.0 or newer; an older VS Code cannot install the current release.
- Make sure the `code` command is available for the VS Code installation you want to use.
- If you install from GitHub instead, download the VSIX that matches the machine running the VS Code extension host, not necessarily the machine where you typed the command.
- For remote or emulated hosts, set `AGENTLINK_VSCE_TARGET` explicitly when using the installer.
- If you install manually, run `code --install-extension agentlink-*.vsix --force`, then reload VS Code.

See [installation](getting-started.md#install) for commands and [platform notes](complete-reference.md#platform-notes) for target details.

## Desktop or CLI preview will not open on macOS

Desktop GitHub releases are signed with an Apple Development certificate but not notarised; CLI releases are unsigned and not notarised. Download the build for your Mac (Desktop and CLI: Apple Silicon only; Intel Macs are no longer supported). For Desktop, open the DMG, drag the app to Applications, then right-click **AgentLink** and choose **Open** if macOS warns about the first launch. For CLI, verify the archive against its release `.sha256` file before extracting, keep the extracted directory intact, and run its `bin/agentlink` launcher. See [Desktop setup](getting-started.md#standalone-desktop-preview) and [CLI installation](standalone-cli.md#github-release-preview). The local development-signed CLI installer deliberately rejects the unsigned public preview archive.

## Desktop's Assistant view cannot connect

If **Could not reach the Assistant** appears while a browser on the same Mac opens the Assistant address fine, macOS is probably blocking Desktop's **Local Network** access. Open **System Settings → Privacy & Security → Local Network**, turn **AgentLink** off and on, then quit Desktop with **⌘Q** and reopen it. A generic icon next to that entry means it belongs to a differently signed copy of the app, which happens after replacing an unsigned build. If AgentLink is missing from the list, reopen Desktop and choose **Allow** when macOS asks. Signed releases keep this permission across updates. For certificate errors instead, see the Assistant view section in [Desktop setup](getting-started.md#standalone-desktop-preview).

## Desktop Ask Agent stays on “Sending…”

- Ask Agent confirms delivery when it accepts your message, without waiting for the agent to finish. Long-running turns continue normally after that acknowledgement.
- If delivery stalls, Desktop and Browser Ask Agent retry the acknowledgement once using the same message ID. This checks the original submission rather than starting another turn.
- Ask Agent clears sent text and attachments when the send response, live transcript or queue confirms delivery. It keeps edits made while waiting. If **Delivery not confirmed** appears, retry the unchanged draft in the same open chat to reuse its message ID. The earlier request may already have been accepted, so do not copy it into a new chat as a workaround.
- Ask Agent's pending messages do not show a **Remote** badge. That badge identifies messages sent to a VS Code session, not delivery status.

## The chat says a model needs setup

Use the setup action shown in the empty chat:

- **Continue with ChatGPT/Codex** signs in with ChatGPT/Codex.
- **Use OpenAI API key** opens secure credential setup for the first-class OpenAI provider.
- **Configure another provider** opens guided OpenAI-compatible setup for every other provider.

A configured credential does not prove the provider request will succeed. Check quota, billing, network access, and whether the key was revoked if the first request fails. Browser workspace chats show the same readiness but direct credential changes to the owning VS Code window.

For OpenAI-compatible setup, see [the complete reference](complete-reference.md#configure-openai-compatible-models).

## Changing models mentions unsaved User Settings

Current AgentLink releases save picker defaults in `~/.agentlink/session-preferences.json`, not VS Code User Settings. VS Code imports older AgentLink defaults once, then model, mode, thinking-level, and compaction changes should not touch `settings.json`.

If an installed build still says it could not save a shared default because User Settings has unsaved changes, reload every VS Code window after updating and confirm the new extension version is active in each window. The message comes from the older User Settings persistence path.

## My ChatGPT/Codex accounts disappeared after updating on macOS

AgentLink now uses a shared macOS Keychain account pool for VS Code, AgentLink Desktop, and helper-owned Browser Ask Agent. Legacy OAuth credentials that existed only in VS Code SecretStorage are deliberately not imported or deleted. Sign in again from VS Code or **AgentLink Desktop > Manage Accounts**; subsequent account additions, active-account changes, sign-outs, refreshes, and usage-limit rotation are shared on that Mac.

If Keychain is locked or unavailable, AgentLink fails closed and keeps the stored account data intact. Unlock Keychain and retry rather than repeatedly adding the account. macOS may ask once for each distinct AgentLink host executable (for example VS Code and AgentLink Desktop). AgentLink caches successful reads within each host and uses a non-secret local revision marker to notice account changes from another surface, so reopening account menus should not repeatedly access Keychain; continued prompts from the same host after choosing **Always Allow** indicate a Keychain access-control problem rather than a missing login.

## macOS keeps asking for Keychain access to AgentLink credentials

On macOS, each time a program signed by one developer writes a Keychain item, macOS resets the item so only that developer's programs are trusted. VS Code is signed by Microsoft and the CLI and Desktop by AgentLink, so a sign-in refresh in one surface used to make the others ask again ("Code Helper (Plugin)" or "node" wants to use your confidential information), even after **Always Allow**.

Signed macOS builds now read and write shared credentials through one small program, **AgentLink Credentials**. Each surface ships its own copy, named for it:

- **AgentLink Credentials (VS Code)**
- **AgentLink Credentials (CLI)**
- **AgentLink Credentials (Desktop)**

The prompt names the copy, so it says which surface is asking. The item it asks about is labelled with what it holds, for example "AgentLink: Codex sign-in (shared by VS Code, CLI and Desktop)". All copies share one signature, so choosing **Always Allow** for a particular item lets every surface use that same item, and later writes no longer reset its access. macOS grants this per Keychain item, not once for every AgentLink credential.

- Expect one more prompt per pre-helper credential the first time a helper uses it. Choose **Always Allow**. OpenAI-compatible providers read only the API-key item on the normal startup path; their non-secret migration state is read from a private local file, so it does not cause a second password prompt. A write-only Keychain mirror keeps older VS Code or Desktop versions compatible but is not opened during that startup path.
- The CLI and Desktop Ask Agent now use one standalone MCP OAuth Keychain item while keeping separate logical records for each surface's principals, servers, OAuth client registrations, and callback URLs. An existing surface-specific MCP item is imported lazily and retained as a compatibility replica for older preview builds, so it can require one final prompt when that surface first migrates. VS Code's established MCP OAuth storage is unchanged.
- The helper only serves VS Code and AgentLink's own signed CLI and Desktop. It accepts no code and does nothing but get, store and delete AgentLink's items.
- Builds without the helper (unsigned previews, Linux, Windows, source runs) use the Keychain directly, as before, and can still prompt after another surface writes.
- If prompts continue from **AgentLink Credentials** after **Always Allow**, check whether the copy was rebuilt with a different signing certificate.
- Helper requests from every window wait in one queue. If a host crashes while holding it, AgentLink takes the queue back as soon as the host and the helper it started are both gone, or right away after a restart. If it cannot tell whether a helper is still prompting, it waits out the five-minute prompt window first. Until then, credential reads wait and chat can show "Checking model setup".

### Credentials on Linux

The VS Code extension keeps its credentials in VS Code's own secret storage on Linux. AgentLink's shared OS credential storage (used by standalone and SDK hosts) requires a Secret Service keyring such as GNOME Keyring or KWallet. It never falls back to plain text or to the kernel keyring, which loses credentials on reboot. A `LinuxCredentialStoreUnavailableError` means:

- `no_session_bus`: there is no D-Bus session for this user, which is common on headless machines and plain SSH logins. Sign in to a desktop session, or start a session bus and keyring for the user.
- `secret_service_unavailable`: a session exists but no keyring is running or unlocked. Start or unlock GNOME Keyring or KWallet (on a Steam Deck, use Desktop Mode), then retry.

## A GPT-6 model is selected but the request fails

AgentLink lists GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Astra, GPT-6.1 Sol, GPT-6.1 Terra, and GPT-6 Luna for ChatGPT/Codex OAuth and OpenAI API-key users without probing whether the current subscription account or API project has rollout access. If access is not enabled yet, AgentLink leaves the selected model unchanged and shows the provider's normal error instead of silently changing models or credentials.

- Confirm the intended ChatGPT account or OpenAI API project has access to the selected model and available quota. OpenAI announced a gradual same-day rollout for Sol and Luna, so a newly released model may appear later for some accounts.
- The ChatGPT backend can return `The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account` after that account exhausts its Codex allowance. AgentLink treats that exact contradiction as a usage limit, rotates to another signed-in account when available, and otherwise shows usage-limit guidance instead of repeating the misleading provider message.
- A body-less OAuth `400` does not by itself prove an entitlement problem; it can also represent another ChatGPT/Codex backend rejection. For Astra, AgentLink identifies that exact failure, explains that the server supplied no exact reason, and includes the OpenAI request ID or Cloudflare Ray when the response exposes one.
- OAuth exposes Astra's `ultra` preset and sends its catalog-mapped `xhigh` wire effort. API-key requests clamp a saved `ultra` preference to `max`, and the UI shows that effective effort.
- AgentLink budgets OAuth Astra against Codex's 872K catalog maximum context window; the bundled 272K value is the CLI's smaller base window, not its maximum.
- AgentLink does not retry a different account specifically for Astra entitlement, switch to an API key automatically, or remap Astra to another model.
- OpenAI announced a gradual GPT-6.3 Astra rollout for Plus, Pro, Business, Enterprise and Edu, and for API keys. If your account or API project does not have access yet, select an older model that is available to you.
- GPT-6.2 Sol is AgentLink's default Codex/OpenAI model. OpenAI offers it on Plus, Pro, Business, Enterprise and Edu ChatGPT plans; in managed workspaces an admin may need to enable it. If it fails on your plan, pick another model your account can use, such as GPT-6.1 Sol, which stays in the picker.
- GPT-6.1 Sol replaced GPT-6 Sol, and saved GPT-6 Sol selections migrate to it. If your account does not have GPT-6.1 Sol yet, pick another model; AgentLink does not fall back to GPT-6 Sol automatically.

## Codex responses keep retrying

Each automatic Codex retry warning names its cause, the retry number, the scheduled delay and the transport the next attempt uses, for example `Codex is overloaded (503). Retry 2 of 11 in 1.1s over WebSocket.`

- **Overloaded, rate limit or server error:** the problem is on the provider's side. Nothing in your setup needs fixing; wait, or switch model or provider if it persists.
- **Timed out, connection interrupted or stream interrupted:** check your network if it keeps happening. A response that repeatedly makes no progress stops after one retry instead of using the full budget.
- A Codex response gets up to 11 retries: five over WebSocket, then a switch to HTTP (`WebSocket retries exhausted`) and five more. Authentication and content-policy rejections are never retried.
- The AgentLink Agent output log keeps the provider's original error line (`[codex] stream() error: status=...`) before each warning.

## Retrieved memory omitted

The default browser relay omits the request ledger needed for this notice. VS Code chat and legacy browser snapshots can show it.

Expand a request marked **Retrieved memory omitted** to see the estimated size of the memory block that did not fit in the remaining input space. The whole block was left out of that request. The notice does not cover individual records filtered out before the block was assembled.

When the chat is idle, use `/condense` to summarize conversation history and free space for future requests. To inspect the latest completed request, run `/context-doctor`. It may describe a different request from the one you expanded.

## Fast or Ultrafast does not seem faster

For new VS Code requests and their browser remote view, the request-info summary shows the speed evidence when Fast or Ultrafast was selected. **Fast (confirmed)** means the provider reported `service_tier: priority`; **Fast requested (unconfirmed)** means AgentLink sent `priority` but the provider did not report the tier used. **Standard (Fast not used)** means the final attempt omitted the premium tier, for example after a rejection or for an unsupported model. Expand request info to see the selected speed, sent wire tier and provider-reported tier separately. Older requests have no speed record. Confirmation identifies the service tier, not a guaranteed latency improvement.

The Speed control only applies to models that offer OpenAI's premium service tiers: Fast on GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Astra, GPT-6.1 Sol, GPT-6.1 Terra, GPT-6 Sol, GPT-6 Luna, GPT-5.6 models, and GPT-5.5, and Ultrafast on GPT-6 Astra and GPT-6.2 Sol. It is hidden for other models, and a session tier the current model does not support runs at Standard. ChatGPT subscriptions allow premium tiers only on eligible plans, and OpenAI supports Ultrafast only for US or global processing. When the endpoint rejects a tier (including a body-less ChatGPT `400` while a premium tier was requested), AgentLink retries that request once at standard speed, records the `service_tier` rejection in the AgentLink output log, and skips that tier for that account and model until the window reloads. A rejected Ultrafast does not stop Fast from being tried. Each request's log line shows `serviceTier=priority` (Fast), `serviceTier=ultrafast`, or `serviceTier=default`. OpenAI recommends WebSocket transport for the full latency benefit. AgentLink prefers WebSockets for supported first-party Responses requests; expand the request details to check the actual transport. HTTP/SSE may indicate an explicit disable, an unsupported endpoint/history shape, or automatic fallback. See [transport and recovery](capabilities.md#models-and-providers).

## AgentLink has no workspace tools

Open a folder or workspace in VS Code. Projectless chats intentionally have no workspace files, path attachments, shell, editor tools, MCP, checkpoints, or approval controls.

## Codebase search is unavailable or incomplete

- Open a workspace folder.
- Check that local codebase indexing is enabled and allowed to finish.
- Local lexical and structural retrieval run on-device without credentials.
- Vector and hybrid retrieval additionally require OpenAI embedding credentials and an explicit `agentlink.semanticEmbeddingsEnabled: true` opt-in. Turn it on from the sidebar's **Codebase Index** section, then rebuild so existing files get embeddings. See [semantic search](semantic-search.md).
- Check the query result's `ranking`, `ranking_reason`, and `guidance`. `embeddings_disabled` means intentional local lexical search. Embedding HTTP/network failures point to service availability or credentials; missing, unavailable, or unhealthy indexes point to local setup, repair, or rebuild. Keyword fallback remains usable while those problems are addressed.
- Snapshot and fixture paths are downweighted, not hidden. Use query-mode `exclude_globs` when those files are out of scope, or narrow `path` to the relevant source directory.

See [indexed query search setup](complete-reference.md#code-search-setup).

## Workspace indexes use too much disk space

The sidebar's **Codebase Index** section shows how much disk space the current window's index uses (for example, **Using 14.2 GB on disk**). The figure updates after each indexing run or maintenance pass.

For the workspace open in the current window, click **Free Up Space** in that section once the index has been built. It removes duplicate embedding copies left in indexes built by older versions, compacts that workspace's index and deletes database history older than ten minutes, without re-reading or re-embedding any files, then reports how much space was reclaimed. It runs in this window's indexer, so it is unavailable while indexing is in progress. Indexing also performs the same maintenance automatically at the start of each run and about every 30 minutes during long runs.

For other workspaces, run **AgentLink: Manage Index Storage** from the Command Palette, even when indexing is disabled. It lists current-generation workspace caches and their file sizes. Older caches without workspace identity metadata may appear as **Unknown workspace**.

- **Compact and prune** removes duplicate embedding copies left by older versions, then performs database-aware maintenance while retaining ten minutes of table history. It preserves indexed content and may not reclaim every orphan file.
- **Remove workspace index** deletes the selected cache and matching index metadata, not source files. Search for that workspace is unavailable until it is indexed again. Enabled embeddings may incur regeneration cost.
- **Remove N orphaned indexes** appears at the top of the list when some caches belong to workspace folders that no longer exist (marked **workspace folder missing**). It removes all of them after one confirmation and reports any it could not remove. A folder on a disconnected drive also counts as missing, so check the list in the dialog first. **Unknown workspace** caches have no recorded folder and are never treated as orphaned; remove those individually.
- Close all other VS Code and AgentLink windows before any of these actions, then confirm in the dialog. The current workspace and stores with live writer processes are blocked. This local maintenance command is not available through browser remote.
- Normal indexing maintains existing search indexes rather than replacing every index after each change. Automatic pruning still retains recent versions for concurrent readers. Do not manually remove files inside a LanceDB table by age.

## Chat history is missing or cannot be resumed after renaming or moving a project folder

Saved sessions record their project by its exact folder path, so after a rename (for example `iPlayGFN` to `iPlayNow`) old sessions either disappear from the list or cannot be resumed in the new folder.

- AgentLink records each folder's location in `.agentlink/location.json`. When you open a renamed or moved folder whose previous location no longer exists, it offers **Migrate history** once. Choose **Don't ask again** to stop the offer for that pair of folders.
- Run **AgentLink: Migrate Session History from a Previous Folder** at any time. It lists previous locations found in the location file, in saved sessions, and in workspace history manifests, or you can enter the old path yourself.
- Migration flushes active sessions, copies the history to `.agentlink/backups/history-migration-<time>/` first, updates each session's project record (and moves workspace-keyed history under `.agentlink/workspaces/` when needed), verifies the result, then reloads the window. If verification fails, the original history is restored from the backup.
- Paths mentioned inside old transcripts are not rewritten; they remain a record of what happened.
- Migration is refused when the folder already has its own separate history, or while sessions are still running.

## The extension host keeps crashing out of memory

Image-heavy chats, including background agents, can retain large image histories even when their previews are collapsed. Collapsing a preview does not remove images from the model's context. AgentLink avoids duplicate full-history Codex translation, rejects oversized WebSocket continuation snapshots before serializing their image data, and measures tool-result characters without allocating a per-character array. These reduce memory spikes without deleting saved images or removing model-visible history, but do not impose a total image-history memory limit. If crashes persist, stop the image-heavy chats and start a fresh chat with only the images needed for the next task.

If a window's extension host restarts repeatedly (VS Code logs "crashed with code 5", or a JavaScript heap out-of-memory error), turn on `agentlink.diagnostics.heapProfiling` and reload the window. AgentLink then samples heap allocations and, each time heap use first passes 35%, 60% and 85% of the limit, writes a `.heapprofile` (open it in Chrome DevTools' Memory tab) plus a `.txt` summary of the top allocating functions to `~/.agentlink/diagnostics`. Reproduce the crash once, then share those files. Turn the setting off afterwards. Session history files are not changed by a crash, but chats created and not yet saved before it can be lost.

## A background command disappeared after a VS Code reload

For Native Agent and sandbox terminals, call `get_terminal_output` in the launching session with `terminal_id` for the latest saved background command. Add `command_id` for an exact match. If the result says `outcome_unknown`, check the process or its effects before retrying: it may still be running. VS Code compatibility terminals do not save command history across reloads.

## A sandbox helper failed during a command

- Read the `sandbox_helper_failed` result's failure category and launch evidence. `unknown` means AgentLink cannot establish whether the command started, not that retrying is safe.
- Pass its `terminal_id` and `command_id` to `get_terminal_output` to inspect the retained command, not a newer command in the same terminal. The failure result's output is only a bounded preview. If raw output was dropped, repeat the original output filter to recover streamed matches even if the retained tail looks empty.
- Check whether the command changed files or remote state before deciding on a new execution. A helper failure never authorises automatic replay or native fallback.
- Command output never makes the helper's messages invalid: NUL and control bytes are kept and invalid UTF-8 is shown as U+FFFD. A `protocol_validation` failure therefore means a real helper fault, not unusual command output.
- For `protected_git_metadata`, inspect repository state before using the reviewed native option. Retry without the original `terminal_id`, `terminal_name` or `split_from` (the option lists them under `omit_parameters`): the terminal the sandbox ran in cannot run native commands. Temporary HOME cannot fix protected Git lock writes, including linked-worktree locks. An interactive Git staging command can exit zero after printing `git apply` failed, and a later command can mask an earlier protected Git denial. Treat `failure_evidence` (`git_apply_failed` or `protected_git_write_denied`) as evidence that the workflow did not fully succeed, even when `exit_code` is `0` or output filtering hides the diagnostic. Earlier steps may already have changed files, the index, or the current branch; do not blindly replay the whole workflow.

For a pre-launch Git apply stop (`command_sent: false`, `process_launched: false`), use the offered reviewed-native request rather than retrying in the sandbox. Standalone `--check` without `--apply` does not trigger this preflight, but a check-then-apply chain does because its later stage writes metadata. If inline files were supplied, resubmit `command_template` with the original `files` payload: the materialised temporary paths have already been cleaned up. Guidance does not include full file contents or authorise their execution. If a human edit leaves no reusable template, submit a new explicit command with fresh inline files; do not revert to the pre-edit command.

## A command or edit is waiting for approval

That is expected when the requested action crosses a configured boundary. Review the operation, edit it or add a follow-up if necessary, then approve or reject it. Use command/path/write rules only when you understand the scope they grant.

Click the approval status in the VS Code status bar to focus the chat that needs a decision. Inline approval cards and their status indicators are cleared when answered or when their session run is cancelled, including cancellation outside the chat's Stop button. If an older build leaves a status indicator behind with no pending card, reload the window to clear it.

For approval behavior and rules, see [approvals](capabilities.md#approvals) and [the complete approval reference](complete-reference.md#approval-system).

In development builds, use `diagnose_activity` in the owning VS Code-backed session to inspect host-recorded MCP and managed-network approval provenance. It distinguishes recorded grants, human decisions, and automatic reviewers without exposing arguments or destinations. Missing evidence, including older activity and sockets opened after a command tool returns, does not prove that approval was skipped. See [authorization provenance](tools.md#inspect-authorization-provenance) for coverage and limits.

## A sandboxed command failed with permission or TLS errors

If `xcodebuild` reports both missing Swift macros and `swift-plugin-server produced malformed response`, check for `sandbox_host_integration` guidance before editing the source. A reviewed native build can help distinguish a macOS sandbox conflict from an actual plugin or dependency problem.

Follow the returned `retry_guidance` rather than changing permissions or replaying the command blindly. AgentLink distinguishes narrow TCP listener access from Unix IPC, keeps Docker/Colima sockets behind reviewed native execution, and never recommends disabling TLS verification. A disposable `temporary_home` is suitable only when the failed step does not need your normal credentials or configuration. For a host-HOME write denial in a credential-dependent command, choose the separately reviewed native option instead; it preserves your host HOME but runs outside the sandbox only after independent approval. For compound commands, confirm which step failed and retry that step alone because earlier steps may already have succeeded. If Turbopack still reports a listener denial after local binding was granted, use the unresolved-capability guidance rather than repeating the same grant.

Normal sandbox launches preserve HOME and redirect npm/npx cache and default log writes to private per-command storage. This replaces inherited/shell-policy cache variables and `.npmrc` cache settings only. A per-command `env` cache override or CLI `--cache` can still select another location, but it does not grant write permission there. Equal case-insensitive `env` aliases collapse; conflicting aliases fail before launch with `conflicting_npm_cache_overrides`. Keep one `npm_config_cache` entry or remove it to use sandbox storage. Equally empty aliases also select sandbox storage, matching npm's unset-value handling. Caches are deleted after the process tree finishes, so downloads and exact destination approvals may repeat.

An npm denial under `~/.npm/_cacache/tmp` is a host-HOME write denial, not a system `/tmp` write. Follow `sandbox_npm_cache_write` guidance when present: inspect explicit cache overrides, inline exports, CLI `--cache` and separately configured `logs-dir`; repair only the failed step and request fresh review. Do not replace HOME or change registry/authentication settings to fix a cache write. A remaining mise/asdf trust-state failure is distinct and retains its existing reviewed host guidance. A disposable HOME can lose toolchain trust state; do not automatically trust configuration. An unrelated shim directory on PATH alone does not establish that dependency.

- For `sandbox_metal_toolchain_lookup`: with Xcode's downloadable Metal Toolchain, `xcrun metal` (and `metallib` and similar) can report `cannot execute tool 'metal' due to missing Metal Toolchain` inside the sandbox even when it is installed, because the sandbox blocks the MobileAsset lookup xcrun uses to find it. Do not reinstall the component on that evidence. Run the tool directly from `/private/var/run/com.apple.security.cryptexd/mnt/com.apple.MobileAsset.MetalToolchain-*/Metal.xctoolchain/usr/bin/` and pass `-fmodules-cache-path=` with a writable directory, or use the reviewed native retry when offered. If that option has `requires_original_files: true`, submit the listed `$AL_FILE(...)` command with the original `files` payload. The temporary paths shown in the first attempt cannot be reused.
- For `sandbox_protected_root_drift`, inspect the reported snapshot change and retry with a new preparation. If changes continue, resolve the concurrent mutation before retrying. This does not authorise native bypass.
- For a symbolic-link lock in `.git/worktrees/`, check its owner and keep live locks intact. Use the exact separately reviewed native option when offered, not lock deletion as a workaround.
- For Docker socket denials in deferred tests, collect finalized output with both command and terminal IDs. Eligible results include failed-step native guidance; it never changes socket permissions or replays successful prefixes.
- On macOS, `uv_uptime returned EPERM` can mean the sandbox blocked Node's `os.uptime()`. Inspect the failing call rather than adding network access. For a Gradle `libnative-platform.dylib.lock (Operation not permitted)` error under `~/.gradle/native`, use a writable project-local `GRADLE_USER_HOME` only if it has the dependencies needed for an offline build. Do not delete the host lock.
- If Git reports SSH errors for an HTTPS URL, check `url.<base>.insteadOf` rules. Git can rewrite the URL before connecting. Verify the effective transport locally without sharing credentials from remote URLs.
- For `managed_network_connect_timeout`, curl's timing evidence says no connection or TLS handshake was established, not that the provider was slow or the proxy was necessarily broken. Inspect managed connectivity or request a reviewed native connectivity check without disabling TLS verification.

## An approved edit failed to save or conflicts with unsaved work

- If an accepted exact write warns that VS Code has not reloaded the file, the disk content was verified. Don't repeat the edit. Check the file on disk before acting on old text in the editor.
- Auto-approved edits avoid VS Code's "file is newer" Compare/Overwrite dialog by never saving through a copy of the file that is out of date with disk; they write to disk directly instead (`commit_path: "direct_write_stale_editor"`, without format-on-save). If that dialog still appears for a file the agent edited, prefer **Compare** to inspect both versions. **Overwrite** replaces the disk file with VS Code's copy and can discard changes made by another program or agent. The AgentLink output channel logs each `[edit-commit]` decision, which helps report the cause.
- Auto-approved edits recover their own failed saves first. They check for a late save, retry once, and finally revert a buffer that holds only that edit to disk (`auto_recovery: "buffer_reverted_to_disk"`). When the file changed on disk meanwhile, they skip the retry and revert straight away. After a revert, re-read the file and retry the edit. The steps below apply when that recovery could not run, for example because the buffer changed during the save.
- Do not overwrite or discard the dirty editor to clear the error. Both `read_file` views (content and context) show disk content, which can differ from the unsaved buffer.
- Ask the VS Code workspace agent to inspect `get_editor_state`, then use `save_editor` with the returned hashes/version if the existing buffer is correct. You must approve the exact save once; it skips formatting and preserves the buffer on rejection. These tools only work for an open file-backed target editor. If a review retained a stale, closed, or non-file buffer, inspect it directly in VS Code before closing it, then re-open the target and compose the edit again after reconciling the buffer.
- If the buffer contains unrelated or incorrect edits, reconcile it in VS Code first. State changes invalidate the old save request.
- A transformed save can succeed while changing much more than the reviewed edit. Check the reported reviewed and save-participant line counts, follow any reread warning, and inspect the full saved diff before committing. If formatting was unintended, compose a new reviewed edit with `save_without_formatting: true`; do not repeat the same ordinary save or change formatter settings automatically.
- Large files/diffs or protected instructions require native editor or instruction-workflow handling. The tools cannot repair a filesystem/save-participant failure; a failed recovery still reports failure and preserves unsaved work where VS Code allows it.

See [editor recovery tools](tools.md#recover-unsaved-editor-changes) for limits and surfaces.

## The browser remote cannot do something VS Code can

The browser is a supervision surface. It can view sessions, questions, background activity, and read-only diffs, but it intentionally has no remote shell or write/edit path. Use the owning VS Code window for changes and terminal work.

See [browser remote control](capabilities.md#browser-remote-control).

## An MCP server is offline or keeps requesting authentication

Saving configuration and connecting are separate. Confirm the server command or URL, then use `/mcp` to inspect status or `/mcp-refresh` to reconnect. HTTP OAuth flows are coordinated across windows; use **Reauthenticate** when AgentLink offers it rather than repeatedly reloading configuration.

See [MCP](mcp.md).

## An Agent Plugin will not load

Agent Plugins load on macOS and Linux only. Check the manager diagnostics, review the package source and declared commands, and remember that projectless sessions do not load plugin components. Windows plugin loading is currently disabled.

See [Agent Plugins](customization.md#agent-plugins).

## A terminal tool call hangs or times out

AgentLink reports recognized launch and environment failures with structured recovery guidance. Foreground commands stopped at an interactive prompt return prompt evidence instead of waiting forever; background commands remain observable through their retained output.

For sandbox preparation failures, inspect `preparation_diagnostic.phase` and `.category` before trying another command. Reserved-variable failures name the rejected keys, including host-managed locale keys such as `LANG` and `LC_ALL`. Remove those overrides rather than moving them inline. Unknown failures remain classified as unknown; no diagnostic authorises bypassing protections or automatic native fallback.

- **`sandbox_unavailable`, runtime unavailable:** check `agentlink.terminal.nodePath` on the host. Replace a removed version-specific Node executable with an existing standalone Node path, or clear the setting to allow discovery. Reload the owning VS Code window after repair to clear cached runtime resolution, then retry. Eligible default Approve for Me requests can still offer one exact native approval; sandbox-only capability requests cannot.
- **Failed sandbox security/trust check:** inspect the returned `sandbox_diagnostic.category` (when available) and the AgentLink output channel. Verify the installed extension/runtime assets and workspace trust. Repair the host setup before retrying. Raw probe output is not returned to the agent, and neither failed checks nor invalid grants permit native bypass.
- **Repeated `helper_protocol_failed` across unrelated commands:** a sandbox helper/runtime compatibility failure can fail the shared startup self-check before your command launches. Failed checks are cached in the owning extension host, so repeating commands does not repair them. Use a corrected extension/runtime package and then reload the owning window to clear the failed check. Reloading the same incompatible package alone is not a fix; strict proxy-wrapper checks and sandbox confinement remain enforced.
- **Sandbox feature/host unavailable:** `feature_disabled` means enable `agentlink.terminal.enabled` on the owning host. `remote_host` and `unsupported_host` mean this sandbox request requires a supported local macOS or Linux extension host. Node-path changes or repeated reloads cannot add sandbox support to an unsupported host. Ordinary approved commands still run without the sandbox: in the AgentLink Terminal on local glibc Linux, and in a VS Code terminal on Windows, Alpine and remote hosts. Only sandbox-only requests are blocked.
- **`linux_sandbox_prerequisites_missing`:** this Linux host failed AgentLink's bubblewrap check. The AgentLink output channel lists each `Linux sandbox check` with its fix: install bubblewrap, socat, ripgrep or `which`, use a Linux VSIX that includes `apply-seccomp`, or allow unprivileged user namespaces. On Ubuntu 23.10 and later the usual cause is `kernel.apparmor_restrict_unprivileged_userns=1`; lifting it is a host-wide security change that AgentLink never makes for you. A Node.js older than 20 (Ubuntu 24.04 packages 18) shows up as runtime unavailable instead; install a newer Node or set `agentlink.terminal.nodePath`. Reload the window after fixing the host. See [Linux command sandbox](capabilities.md#linux-command-sandbox).
- **`sandbox_capability_launch_failed`, `compile_failed`:** stop repeating the command. Check the requested capabilities, command environment and host sandbox policy for mismatches before checking installed runtime assets. The AgentLink output channel records the bounded `compile_failed` reason, not the raw compiler exception. Correct the identified request, policy or runtime problem, then request a fresh reviewed execution. Do not assume reinstalling will fix an invalid request, reuse failed grants or broaden permissions.
- **Native dispatch ended without script confirmation:** a shell-wrapper start is not proof the approved script was consumed. A completed unconfirmed result reports `failure_stage: "launch"`, leaves `process_launched` unspecified, and sets `retry_safe: false`. Inspect the captured launch diagnostic and any local or remote effects before requesting a new execution. Do not repeat a mutation merely because the wrapper ended or the final exit code is unavailable. Launch diagnostics remain available through the normal retained-output path without marking the command ready.
- **`native_command_environment_mismatch`:** no command launched. `environment_keys` names variables whose values changed, were added or were omitted, without revealing values. Use the original environment on that terminal, or omit `terminal_id` and `terminal_name` to select a compatible terminal with the requested environment.
- **`native_shell_launch_failed`:** no command was sent. For `shell_missing`, check the selected terminal profile or host shell path. For `cwd_missing`, restore the directory or choose an existing one. For `spawn_enoent_unresolved` or `spawn_failed`, check the shell and installed native terminal runtime. Repair the cause before retrying; closing and reopening terminals alone does not repair it.
- **`native_shell_startup_timeout`:** no command launched, and the failed terminal is closed. `startup_diagnostic` identifies the safe shell/profile and launch-phase categories, with a suspected prompt category when available. Raw startup output is withheld because it may contain credentials. Check the selected host terminal profile in a normal VS Code terminal for startup prompts or hangs, including `.zshrc`/`.bashrc` and toolchain initialisers. Repair startup before retrying in a new terminal. Reloading alone does not repair a shell startup blocker; AgentLink does not silently bypass your startup files.
- **`sandbox_preparation_failed`:** no command launched. `reserved_path_override` means remove `env.PATH` and use an inline `export PATH="/desired/bin:$PATH" && command` instead. `reserved_environment_override` means remove host-managed overrides (for example HOME, temporary directories, proxy settings, or loader settings). `unsupported_shell_profile` means the host's `agentlink.terminal.shellEnvironment.useProfile` setting is unsupported by the attested helper and must be disabled before a fresh reviewed execution. Generic `preparation_failed` requires checking managed terminal availability, the requested environment, capabilities, workspace/protected-path integrity, and host policy. Untyped integrity failures stay blocked under this generic category. The output channel records only the bounded category, not raw exceptions or environment values. These are preparation failures, not failed availability attestations; they never permit native bypass or automatic replay.
- **`sandbox_structural_protection` naming an agent folder:** no command launched. Before every sandboxed command, AgentLink checks each workspace folder's `.agentlink`, `.agents`, `.claude` and `.codex` folders so commands cannot change skills, rules, commands or instruction files. A symlinked entry such as `.agents/skills -> ../.claude/skills` is followed when it resolves into one of those folders in the same workspace folder. A link pointing anywhere else, a broken link, a symlinked or non-folder `.agents`/`.claude`/`.codex`/`.agentlink`, or a symlinked `.agentlink` runtime folder (`history`, `transcripts`, `debug`, `checkpoints`) is refused, and the error names the path. Because every workspace folder is checked, one bad link blocks sandboxed commands in the whole window. Fix or remove the reported link with a normal terminal, then retry.
- **An exported `PATH` disappeared:** sandbox calls use fresh shells even in named or targeted terminals. Include `export PATH="/desired/bin:$PATH" && command` in each reviewed sandbox call, or combine dependent steps in one command. `env.PATH` is reserved and rejected. Only named/targeted Native Agent terminals retain intentional shell changes.

For terminal requirements, recovery codes, and the custom AgentLink Terminal, see [the complete reference](complete-reference.md#agentlink-terminal) and [tool reference](tools.md#run-and-inspect-commands).

## I need a complete technical reference

The [complete product reference](complete-reference.md) remains the comprehensive compatibility reference while focused guides are being split out. Use it when a focused guide does not yet cover the required detail.
