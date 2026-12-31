---
name: standalone-cli
description: Install, configure, and use the AgentLink CLI preview on macOS Apple Silicon or Linux (x64, arm64) from a GitHub release or source build. Use for standalone CLI tarballs, Linux and headless servers, environment API keys, terminal coding chat, reviewed file edits and commands, managed TypeScript or JavaScript language intelligence, LSP installation and status, diagnostics, symbols, definitions, references, hover, instructions, skills, MCP configuration, trust, credentials, OAuth, sessions, storage, cancellation, or current limits.
---

# Standalone AgentLink CLI

The standalone CLI preview runs a local multi-turn AgentLink coding session without VS Code or Electron. It supports provider setup, durable project sessions, project-relative file inspection, terminal-reviewed single-file edits, reviewed non-interactive commands with observable retained processes, trusted instructions and skills, approved stdio or HTTPS MCP tools, up to two scoped background writers, and optional managed TypeScript/JavaScript language intelligence.

## Requirements and packaging

- macOS on Apple Silicon, or Linux on x64 or arm64 with glibc (for example Ubuntu, Debian, Fedora, Arch or SteamOS). Alpine and other musl-based systems are not supported yet.
- Node.js 22.19.0 or newer for repository builds and the legacy npm package. The GitHub release bundle includes its own pinned Node runtime.
- An interactive terminal for coding chat and credential entry.
- Public npm registry access only when installing the legacy npm tarball, because `@napi-rs/keyring` is an exact runtime dependency. The GitHub release archive is self-contained.

### GitHub release preview

From a local macOS Apple Silicon VS Code window with AgentLink installed, **AgentLink: Install CLI** in the Command Palette finds the latest published CLI preview. After an unsigned-preview warning, a visible terminal downloads and checksum-verifies the archive, extracts into a unique `~/.local/lib/agentlink/cli-preview.*` directory, and links `~/.local/bin/agentlink`. An existing launcher is never replaced. Add `~/.local/bin` to PATH if needed. This is separate from the signed source-build installer below; it does not bypass macOS security checks, change shell profiles, or alter sessions and credentials. To uninstall, remove that symlink and the unique bundle directory it points to.

From a terminal on macOS or Linux, the release installer does the same without VS Code. It picks the archive for your system (`darwin-arm64`, `linux-x64` or `linux-arm64`; `--arch x64|arm64` overrides the architecture), selects the newest `cli-vX.Y.Z` release (or `--version X.Y.Z`), verifies the SHA-256 checksum, and links `~/.local/bin/agentlink`. Linux archives start with the first release after 0.38.0. It upgrades a launcher that points at an earlier `cli-preview.*` bundle, keeping the old bundle until you delete it, and refuses to replace any other `agentlink` command. Use `--dry-run` to see the selected release first:

```sh
curl -fsSL https://raw.githubusercontent.com/reefbarman/agentlink/main/scripts/install.sh | bash -s -- --surface cli
```

To install manually, download `agentlink-cli-<target>-vX.Y.Z.tar.gz` (`<target>` is `darwin-arm64`, `linux-x64` or `linux-arm64`) and its checksum from the newest [CLI preview release](https://github.com/reefbarman/agentlink/releases?q=cli-v&expanded=true). Releases have a `.sha256` file for the archive; newer releases also have a `SHA256SUMS` file covering every asset. From the directory containing both downloads, verify the archive before extracting (replace `X.Y.Z` with the release version):

```sh
shasum -a 256 -c agentlink-cli-darwin-arm64-vX.Y.Z.tar.gz.sha256
tar -xzf agentlink-cli-darwin-arm64-vX.Y.Z.tar.gz
./agentlink-cli-darwin-arm64/bin/agentlink --help
./agentlink-cli-darwin-arm64/bin/agentlink auth codex
./agentlink-cli-darwin-arm64/bin/agentlink --project /path/to/project
```

On Linux, use `sha256sum -c` instead of `shasum -a 256 -c`, and the `agentlink-cli-linux-x64` or `agentlink-cli-linux-arm64` directory.

The archive includes Node 22.23.3, the OS credential-store runtime, and ripgrep. It needs no separate Node or npm installation to run. Keep the extracted directory together; the `bin/agentlink` launcher resolves its sibling runtime. For a command on your PATH, link that launcher from a directory on PATH without moving the bundle's contents. Quit active CLI sessions before replacing an extracted bundle. This public preview is **unsigned and not notarised**; macOS may warn or refuse to run downloaded executables. Only use it if you trust the release and have verified the checksum. It is not a signed installer and does not alter existing CLI installations, sessions, or credentials. There is no Intel macOS, musl Linux, or Windows build yet.

### Linux and headless servers

The Linux CLI keeps API keys and Codex sign-in in your desktop keyring through Secret Service (GNOME Keyring or KWallet). It never falls back to plain text or to the kernel keyring, which loses credentials on reboot.

A server or SSH session usually has no keyring. The CLI still starts there: it reports `"credentialStore": "unavailable"` in `agentlink status`, and lists no Codex accounts. Supply API keys through the environment instead:

- OpenAI: `AGENTLINK_OPENAI_API_KEY`, or `OPENAI_API_KEY` if that is not set. Either one takes precedence over a stored key.
- OpenAI-compatible endpoints: add `"apiKeyEnv": "VARIABLE_NAME"` to the provider in `~/.agentlink/cli/config.json`, for example `"apiKeyEnv": "OPENROUTER_API_KEY"`. That variable is read before the stored key.

`agentlink status` shows whether each key came from the environment or the credential store. Without a keyring, `agentlink auth openai`, `agentlink auth codex` and MCP credential storage fail with an error that explains why. Codex subscription sign-in needs a keyring: sign in from a desktop session, or start a session bus and an unlocked keyring for that user.

The Linux sandbox and the Native Agent terminal are not part of the CLI yet. Commands run as reviewed, unsandboxed local processes, the same as on macOS.

### Update notifications

`agentlink updates` explicitly checks the CLI release stream and prints the running version, target, result, release notes, and installation-guide links. It needs no project, session, or provider login and does not install anything unless you pass `--install`. `agentlink updates --install` authorises downloading, checksum-verifying, and installing the compatible preview. It works noninteractively, without restarting the current process. New invocations use the updated bundle; existing sessions keep their current version. Use `agentlink updates --dismiss` to hide the current version's passive notice, and `agentlink updates --automatic off` (or `on`) to persist automatic-check preferences in CLI config.

Packaged interactive chat checks metadata in the background at most once a day and can show one bounded notice in the terminal UI, outside stdout and the persisted transcript. `/updates` opens details with check, **Install update** (with confirmation), dismissal, links, and automatic-check controls. Source builds, CI, non-TTY execution, help/version, auth/config, and machine-readable paths do not automatically check or show passive notices. Manual checks remain available in source builds on supported targets.

Release compatibility requires valid published `agentlink-update.json` metadata and the correct packaged target. Older releases without that metadata remain installable, but do not produce a compatible-update notice. Failed checks retain cached candidates as stale, and manual checks respect GitHub cooldowns. Cache and dismissal live under `<AGENTLINK_HOME>/cli/updates`, separate from sessions. The public preview is still unsigned and not notarised. Self-update requires the installer-managed `~/.local/lib/agentlink/cli-preview.*` bundle and matching `~/.local/bin/agentlink` symlink. It verifies `SHA256SUMS`, GitHub's digest when available, and the extracted bundle inventory and hashes before atomically switching the launcher. The old bundle remains for active sessions and recovery. Source builds, signed local installs, and unknown launchers are never replaced; use their original installation workflow. The install lock lives at the installation root, independent of `AGENTLINK_HOME`. Checksums establish download integrity, not independent publisher authenticity.

### Signed local installation

From the repository, run `npm run cli:install` or the AgentLink **Build and install CLI** task. It builds a standalone bundle containing Node 22.23.3, the Keychain runtime, and ripgrep, installs it under `~/.local/lib/agentlink/cli`, and links `~/.local/bin/agentlink`. Add `~/.local/bin` to PATH if needed. The installed command always uses its own Node, not Homebrew or another Node on PATH. The build downloads a checksum-pinned Node archive; running the installed bundle needs no npm install.

Local packaging defaults to `AGENTLINK_MAC_SIGNING=development`. It requires exactly one valid **Apple Development** identity, or an explicit full name/fingerprint in `AGENTLINK_MAC_SIGNING_IDENTITY`. Inspect available identities with `security find-identity -v -p codesigning`. Missing or ambiguous identities fail the build. The signing tool can ask once for private-key access. Do not share private keys or passwords in chat or commit them.

`npm run cli:bundle` packages without installing. `AGENTLINK_MAC_SIGNING=unsigned npm run cli:bundle` creates an unsigned preview under `cli-releases/`, like the public release archive; the signed local installer refuses that preview. Set `AGENTLINK_CLI_TARGET=linux-x64` or `linux-arm64` to build a Linux bundle from any host: its Node, ripgrep and keyring assets are downloaded and checked against pinned hashes. Linux bundles are always unsigned and have no credentials helper. On Linux, `npm run cli:install` installs the bundle built for that machine. Apple Development signing is local development identity, not Developer ID distribution signing or notarisation.

The signed bundle reads and writes shared Keychain credentials through **AgentLink Credentials (CLI)**, a signed single-purpose helper shipped next to `agentlink.js`, so macOS prompts name the CLI and one **Always Allow** is shared with VS Code and Desktop. See the troubleshooting guide's Keychain section. Unsigned previews have no helper and use the Keychain directly. The bundled runtime is named `AgentLink CLI` (it was `node`) and keeps the identifier `com.agentlink.cli.node`, so existing approvals still apply. Existing Keychain items may require **Always Allow** once for that caller. Rebuilds with the same signing identity should preserve access, but certificate changes, locked keychains, or item policies can still prompt. No item permissions are changed automatically. The dedicated runtime is still a general-purpose interpreter, so Keychain trust applies to that executable, not exclusively to AgentLink JavaScript.

The installer refuses unrelated existing `agentlink` entrypoints and retains previous bundles for recovery without deleting sessions or credentials. Quit active CLI sessions before replacing the bundle. To remove this installation, remove its `~/.local/bin/agentlink` symlink and `~/.local/lib/agentlink/cli` directory, leaving `~/.agentlink` and Keychain entries intact unless intentionally decommissioning them.

### Source builds and legacy npm tarballs

The legacy npm tarball uses external Node and does not provide a dedicated signing identity. Source compilation is platform-neutral. Each package build targets one platform (`AGENTLINK_CLI_TARGET` or the host), and its ripgrep asset and `os`/`cpu` restrictions are applied when packaging, not while installing source workspaces.

Exercise the source-build TUI in real colour and no-colour PTYs, including resize, keyboard controls, Ctrl+Z/SIGCONT job control, Ctrl+C exit, and terminal restoration:

```sh
npm run smoke:tui --workspace @agentlink/cli
npm run smoke:tui:no-color --workspace @agentlink/cli
```

Build the legacy private npm tarball, verify its exact dependency/licence/native-asset closure, install it outside the checkout, and run the installed no-colour PTY smoke:

```sh
npm run cli:smoke
```

The tarball is written under `apps/cli/artifacts/`. Install it globally, replace an existing preview with a newly built tarball, or uninstall it with:

```sh
npm install --global /path/to/agentlink-cli-0.1.0.tgz
npm install --global /path/to/new-agentlink-cli-0.1.0.tgz
npm uninstall --global @agentlink/cli
```

The package uses an exact file allowlist, bundles the private AgentLink JavaScript and pinned darwin-arm64 ripgrep binary, and includes generated third-party notices for every bundled npm package and ripgrep. `@napi-rs/keyring` 2.0.0 remains the only runtime npm dependency, so installation requires public registry access for its Darwin ARM64 native package. The installed CLI has no runtime dependency on unpublished `@agentlink/*` packages, the repository checkout, VS Code, or Electron. Optional TypeScript/JavaScript support is downloaded and managed separately.

## Provider setup

ChatGPT/Codex subscription OAuth:

```sh
agentlink auth codex
```

OpenAI API key:

```sh
agentlink auth openai
agentlink config model openai/gpt-5.6-sol
```

Configure one OpenAI-compatible endpoint:

```sh
agentlink config compatible PROVIDER_ID BASE_URL MODEL_ID CONTEXT_TOKENS OUTPUT_TOKENS
agentlink config model PROVIDER_ID/MODEL_ID
```

Append `no-auth` only for an endpoint that genuinely requires no API key. API keys and OAuth accounts are stored in the shared macOS Keychain service, or Secret Service on Linux. On a machine without a credential store, use environment API keys instead (see Linux and headless servers). Endpoint/model metadata is stored under `~/.agentlink/cli/config.json`; secrets are never written there. `AGENTLINK_HOME` changes the CLI data root for development or testing but does not change the shared Keychain service.

### Instruction profiles

GPT-6.3 Astra is included in the CLI's default model list for Codex sign-in and OpenAI API keys. If you already have a `~/.agentlink/cli/config.json`, add `"gpt-6.3-astra"` to `codexModels`, `openAiModels`, or both, depending on how you sign in. The CLI otherwise preserves existing model lists, but automatically replaces `gpt-6.2-astra` with `gpt-6.3-astra` in its first-party model lists and defaults on load.

Each compatible provider's model object in `~/.agentlink/cli/config.json` can set `"promptProfile": "compatibility"` or `"promptProfile": "reasoning"`. Omit the field for automatic selection; invalid values are rejected. This changes local instructions, not endpoint routing, reasoning effort, permissions, or upstream request parameters. The CLI does not read VS Code's `modelPromptProfiles` setting or the shared compatible connection file.

The CLI uses the shared maintained model policy for foreground and native child sessions, with terminal-appropriate instructions. Unknown and smaller models stay on compatibility; an explicit model setting can opt into compact guidance or roll back. See [Instruction profiles](providers.md#instruction-profiles) for maintained defaults and behavioural-evaluation limits.

## Sessions

Start or resume the most recently updated session for the current canonical project directory:

```sh
agentlink --project /path/to/project
```

Resume an exact session or manage saved sessions:

```sh
agentlink --project /path/to/project --session SESSION_ID
agentlink sessions --project /path/to/project
agentlink delete SESSION_ID --project /path/to/project
```

Launch commands use Commander for standard nested help and validation. Run `agentlink --help` for the command list or `agentlink help COMMAND` for one command group. An incomplete group such as `agentlink auth` shows its valid subcommands, nearby misspellings produce suggestions, and missing required values show the relevant command usage without starting host state.

Interactive chat starts with a compact AgentLink-branded composer and expands into the full-screen Ink interface after the first submission or live session activity. The expanded interface has a bounded row-aware Markdown transcript, activity shelf, and multiline composer. `Enter` sends; `Ctrl+J`, `Shift+Enter`, `Alt+Enter`, and supported `Ctrl+Enter` insert a newline. `Tab` and `Shift+Tab` move between the composer, transcript, and activity shelf. When the transcript is focused, arrows scroll by one row, Page Up/Down scroll by one viewport, Home/End jump to the oldest/latest view, and Enter expands or collapses the newest visible tool group. Tool groups are collapsed by default and hide input/result JSON until expanded. When the activity shelf is focused, Up/Down select a section, Home/End select the first or last section, and Enter or Space toggles detail expansion. `Ctrl+T` jumps directly to the expanded TODO list. Streaming, animated working state, thinking blocks, tool blocks, and activity updates render in place without writing through the composer.

The Ink 8 composer uses a local controlled editor. Left/right arrows move the cursor, Home/End move to the current line's edges, and bracketed paste inserts text without submitting it. Long lines scroll horizontally to keep the focused cursor visible. Up/down arrows navigate lines before falling back to prompt history at the first or last line; an open completion picker takes priority.

The welcome screen pairs a teal chain-link symbol with a near-white lowercase pixel wordmark above the composer's gradient edge. Narrow terminals first omit the symbol, then use a compact text title; terminals shorter than 16 rows also use the text title to preserve input space. `NO_COLOR=1` keeps the same shapes and layout without colour.

The bounded activity shelf appears only when there is relevant state. It can show provider token usage, active turn and tool work, the current session TODO, queued foreground messages, noteworthy retained commands, active structured questions, pending foreground and background approvals, and background-agent state. Expanding a row reveals recent tool details, execution counts, queued prompt text, the full TODO list, command IDs, question text, approval summaries, or agent task/current-tool information. The shelf reserves no space when empty and only a small bounded share when collapsed, so the transcript keeps usable space and the composer remains editable while work is active. Assistant Markdown renders headings, emphasis, inline code, fenced code, lists, blockquotes, links, and tables as terminal UI rather than exposing source markers. Blank lines separate Markdown blocks, two trailing spaces or a backslash preserve an explicit line break, and an ordinary newline inside a paragraph remains a soft break. Table columns share the available width equally and truncate long cells in narrow terminals.

Press `Ctrl+O` to open the control centre without memorizing commands. It provides keyboard-only access to background approvals, retained processes and stop actions, background agent steering/stopping, session switching, model and reasoning selectors, current mode/write-policy availability, MCP server status, and shortcut help. In review and control panels, Up/Down changes selection, Page Up/Down scrolls long details, Enter confirms, and Escape cancels where cancellation is safe. Foreground file, command, and MCP proposals open automatically when a turn suspends; structured `ask_user` questions and MCP launch, network, and OAuth reviews use the same panel. `ask_user` takes VS Code's `questions[]` and shows them one at a time (`Agent question 1 of 3`): choices for multiple-choice, yes/no, confirmation and short scales (the recommended answer is preselected), Space to tick options in a multiple-select question, and a text field for text questions and long scales. Multiple-choice, yes/no and scale questions also have an optional note field. Escape on any question cancels the whole call and stops the turn. A pending question is held in memory, so quitting the CLI drops it. When the agent ends a turn with `set_task_status`, the transcript shows its summary as a final card headed `Task complete`, `Waiting for input`, `Blocked` or `Stopped`, and the card is restored when you reopen the session. If the card has a continue action, its label appears under the summary (`↳ ^n Run the tests`); press `Ctrl+N` while idle to put the continue prompt in the composer, where you can edit it before sending. The footer shows `^n continue` while the action is available, and it stays available until you send another message.

Messages you send while a turn runs wait in the queue, and the running turn takes them in at its next break (after its current tool calls, or before it would finish), as VS Code's queued messages do. The agent answers them in the same turn, below your message, and a message waiting when the agent sets a final status is answered before the turn ends. Interjections carry text only: a queued message with attachments (picked with `@` or pasted as a path) and a slash command run as their own turn afterwards, along with anything queued after them, so the order holds. File/command session grants and exact command rules remain available, and background command launches still require typing `allow background` before the process can start.

Type `/` for command completion. Selecting an action command from completion runs it immediately. Inside chat, use `/new`, `/sessions [SESSION_ID]`, `/model`, `/reasoning` (or `/thinking`), `/mode [SLUG]`, `/mcp`, `/condense`, `/condense threshold [0.1-1|default]`, `/processes`, `/output COMMAND_ID`, `/stop COMMAND_ID`, `/agents`, `/approvals`, `/agent-steer CHILD_ID MESSAGE`, `/agent-stop CHILD_ID`, `/help`, and `/exit`. `/sessions` lists project sessions; `/sessions SESSION_ID` switches and hydrates an exact session while idle. `/model` uses the maintained AgentLink provider catalogue and displays readiness plus supported reasoning levels. `/reasoning` shows only the selected model's supported levels and marks its default. Both persist settings for the current idle session. The standalone host currently exposes only code mode and prompt-on-ungranted-write policy, so those controls report the active capability rather than pretending broader support. Type `@` to select up to four project-file attachments, or paste one project file path. Real paths are resolved inside the project with 10 MB per-file and 20 MB total limits. Valid UTF-8 text files are inlined into the prompt, images and PDFs are forwarded as model media, and all attachments appear in the transcript. Supported Kitty, iTerm2, and Sixel terminals can render image previews; other terminals retain a filename and text/image fallback. Raw clipboard image bytes are not available through ordinary terminal paste, so paste the saved image path instead. Up/Down at the empty composer boundary navigates up to 100 unique submitted prompts. Press Ctrl+C during a turn or approval to cancel it; press it while idle to exit. Press Ctrl+Z to hand terminal ownership back to the shell, then run `fg` to resume AgentLink with a full redraw.

The TUI uses the terminal's alternate screen. It restores raw mode, cursor visibility, bracketed paste, and the prior screen on normal exit, render failure, Ctrl+C, and Ctrl+Z suspend/resume. In-TUI review promises and queued questions are cancelled during shutdown instead of remaining unresolved. Set `NO_COLOR=1` to disable colour without changing layout or controls. Sessions, transcripts, command metadata, child outcomes, and bounded retained output are private local state partitioned by canonical project identity. A prior process that stopped mid-turn is marked interrupted before the session continues.

### Terminal limitations

- Coding chat requires an interactive TTY with standard ANSI alternate-screen, cursor, and bracketed-paste support. Non-interactive status, setup, and help commands remain available.
- Very narrow or short terminals intentionally truncate transcript, activity, and control details so the composer remains usable. Page Up/Down and detail expansion expose bounded content where supported.
- Full-width, emoji, and combining-character layout depends on the terminal emulator's Unicode width reporting and selected font. Unusual combinations can align differently even though text remains intact.
- Copying uses the terminal emulator's ordinary selection. There is no mouse-only UI, embedded shell, interactive subprocess PTY attachment, inline image/PDF rendering, or Windows/Linux terminal support in this preview.

## Read and edit files

The CLI exposes project-relative `read_file`, `list_files`, and `search_files` tools. `read_file` defaults to VS Code's content view: 2,000 numbered lines, `anchor`/`anchor_regex`/`anchor_offset` to jump near a match, images returned to the model (PNG, JPEG, GIF, WebP, with BMP and PPM converted to PNG), and PDF text. Text files stay capped at 1 MB, and a window over 128,000 characters ends early with `content_truncation.next_read.offset`. `view: "context"` returns the VS Code-shaped first-pass pack with metadata, Git status, content hash, session working-set state, long-line continuation, and optional TypeScript/JavaScript symbols and diagnostics when the managed language service is enabled. The separate `get_context` name is no longer advertised. `search_files` follows VS Code's regex contract: `output_mode` (`content` with context lines, `files_with_matches`, or `count`), `file_pattern` globs, `context`/`context_before`/`context_after`, `case_insensitive`, `multiline`, and `offset`/`max_results` paging, with the same result shapes. Natural-language `query` search needs VS Code's retrieval index and is not available in the CLI. Results remain bounded, `.git` and `node_modules` are ignored, environment files are withheld, structured-config secrets are redacted, and the context view's `working_set.content_hash` is the saved-file baseline for an edit.

`find_and_replace` replaces text across a project-relative `path` or a `glob` (for example `src/**/*.ts`, matched like VS Code: `*.ts` covers only the project root), using VS Code's literal or regex matching, `$1` capture expansion, and `max_replacements` guardrail. It searches up to 500 files and skips `.git`, `node_modules`, and protected paths. One review shows every file's diff; approving writes each file against the baseline you reviewed, and a file that changed in the meantime returns `stale_proposal` without writing anything. Because it spans several files, it offers approve once or deny, not a session grant.

`write_file` replaces one file and `apply_diff` edits one existing file with VS Code's diff engine: SEARCH/DIVIDER/REPLACE blocks or unified-diff hunks, whitespace- and escape-tolerant matching, `block_options` to pick a 1-based `occurrence` or `replace_all` exact matches, and `atomic: true` to require every block to apply. Failed or ambiguous blocks return VS Code's recovery details, including copy-ready `block_options`. `write_file` on an existing file requires the exact baseline hash and new files require an explicit absent-file precondition; `apply_diff` accepts an optional `expectedContentHash` and otherwise pins the baseline the review shows. Before writing, the terminal shows the complete resulting diff, baseline and proposed hashes, file size, and protected-path status. You can approve once, continue the same tool on that unprotected path along the verified content-hash chain for the current session, or deny. The session grant is bound to the tool, path, scope, policy revision, and last verified committed hash. External edits or switching between patch and replacement require a fresh review. Session grants do not cross `/new` sessions or process restarts, and protected instruction or authority files always require a fresh human approval.

Approval is bound to the exact canonical tool input, project, path scope, baseline, proposed content, and policy revision. The host rechecks these before a restored proposal is shown and again before an allow is applied. A changed file, changed scope, alias, hard link, or unsafe parent rejects the proposal without overwriting the current file. Successful writes include the verified final SHA-256 hash and exact durability evidence.

Only one CLI writer can own the same or an overlapping canonical project root at a time. The private ownership registry coordinates participating CLI processes only. It does not lock out VS Code, other editors, or external tools. Conflicts are detected against saved files; unsaved editor buffers are invisible, and there is no multi-file atomicity promise.

## Commands and processes

`execute_command` runs through an absolute non-login `/bin/zsh -c` launch with the exact approved command, canonical project-contained working directory, and a complete host-resolved environment. Environment values are omitted from approval metadata and prepared-launch persistence. Pending approvals retain only variable names and a host-keyed digest, then re-resolve and verify the environment immediately before launch. If a command prints the value of a credential-like environment variable, the supervisor redacts that value before retaining or returning output. Commands do not have a PTY, stdin is closed, and shell state does not carry between calls. Command approval is not a sandbox and does not limit filesystem or network effects.

The tool takes VS Code's parameters: `command`, `cwd`, `background`, `timeout` in seconds (default 120, up to 24 hours), `env`, and the output filters `output_grep`, `output_grep_context`, `output_offset`, `output_head` and `output_tail`. The result has VS Code's fields: `command_id`, `exit_code`, `state`, `timed_out`, `is_running`, the filtered `output`, `total_lines`, `lines_shown`, `output_truncated`, `output_complete` and `total_lines_scope`. Without a filter the last 200 lines are returned, and output is capped at 64 KB, as in VS Code. `env` variables are added on top of the host environment (`PWD` stays host-set) and their names appear on the approval card. Because the model writes them, their values are part of the conversation and the pending launch, unlike host environment values. Calls from older sessions that used `timeoutMs` still run. Not supported: `terminal_id`, `terminal_name`, `split_from`, `sandbox_permissions`, `files`, `temporary_home` and `force`, and there is no `output_file` for output beyond the retained window (the last 1 MB of each command's output).

To read a command again, the agent uses VS Code's `get_terminal_output` with the `command_id` (there are no terminals here, so no `terminal_id`), the same output filters, `wait_seconds` (up to 600) to wait for a running command to finish, and `kill` to stop it. `close_terminals` stops the session's running commands, or only the command IDs given in `names`, and returns what it `closed`, any `not_found` IDs and the commands still `remaining`. These replace the earlier `get_command_output`, `list_commands` and `stop_command`; sessions that used them still open and read normally. You can still use `/processes`, `/output ID` and `/stop ID` yourself.

Every unmatched command is reviewed manually. The terminal shows the command, executable and arguments, working directory, timeout, environment variable names, and unsandboxed status. For a foreground command you can allow once, allow that exact command/cwd/mode for the current session, save an exact durable allow rule, or deny. Exact forbidden or prompt rules remain authoritative, and changing command policy or shell configuration invalidates a pending launch. Restored approvals require a fresh human decision and execute only the previously prepared launch.

Foreground commands hold an exclusive project mutation window for their observed lifetime, while ordinary file commits may run concurrently with each other. Background mode is reserved for long-lived development processes. It always requires typing `allow background` to acknowledge that the exact unsandboxed process may modify files while editing continues, even if an allow rule exists. Session and durable allow-rule choices are not offered for this exception. This is coordination, not confinement. Background processes stay owned by the foreground session, including processes requested by a child, retain bounded interleaved stdout/stderr under a stable command ID, and can be listed, observed, or stopped. Stop, timeout, and cancellation signal the process group with TERM followed by bounded KILL escalation. If termination cannot be confirmed, the command remains observable as interrupted instead of being reported as cancelled. On restart, a previously running record becomes interrupted; the CLI never reconnects to, kills, or replays the old PID.

## Background writers

The agent can call `list_models` to search its configured catalog by display name and obtain exact local model and provider IDs, capabilities and authentication readiness. Use the result's `id` and `providerId` as `model_id` and `provider_id` on the CLI background tool. This does not refresh upstream catalogs or verify quota/entitlement. See [model discovery](tools.md#discover-configured-models) for the shared filters and result contract.

The foreground agent can run up to four native child sessions at once with `spawn_background_agent`. As in VS Code, each spawn names the files and directories the child may write in `ownedPaths` (a trailing `/` marks a directory that does not exist yet) and any it must not touch in `forbiddenPaths`, which win over owned paths. A spawn without `ownedPaths` starts a read-only child, such as a reviewer, which cannot write at all. The child can read the whole project unless the optional `read_paths` narrows it, and its first message lists its paths. Child authority is the intersection of those paths and the parent session's current file scopes. Sibling write paths must be disjoint, and the parent cannot write through a live child reservation. Scope is rechecked before child reads, approval, and physical writes, so parent scope revocation fails closed. Children inherit the parent's selected model and reasoning setting unless the spawn explicitly selects another configured model.

Set `reasoningEffort` on the spawn to choose the child's reasoning level independently of its model, for example `"medium"`. Use `list_models` to check the selected model's supported values. Unlike VS Code's spawn-time check, unsupported explicit efforts fail when the child's first model request is prepared, rather than being silently changed. Omission preserves existing model/parent defaults. The older `reasoning_effort` spelling remains accepted as an alias; supplying both spellings with different values refuses the spawn.

For reviews and other structured work, a spawn can also take VS Code's `reviewScope` and `expectedResult`. `reviewScope` names what to review (the working tree, current files, a commit range, or an explicit diff); the CLI validates it against the project before the child starts (a missing file refuses the spawn) and gives the child VS Code's review brief around it. `expectedResult` (`text`, `review_findings`, `patch` or `verification`) is the result envelope the child owes. The child returns it through VS Code's background `set_task_status`, whose `result` field is typed to that envelope; a malformed result is refused with VS Code's field diagnostics and the child keeps going so it can fix it. A child that ends without the envelope finishes as `incomplete_expected_result`, and `get_background_result` returns VS Code's failure JSON with an `expectedResultIssue` explaining what was missing and the child's output in `partialOutput`. A review's result is credited to the captured scope when the reviewer does not name one.

A spawn can also take VS Code's `taskClass`, `modelTier` and `budget`. A review task class (`review_code`, `review_plan`) runs the child in Review mode and a research class (`research`, `readonly-research`) in Ask mode; both are read-only, so `ownedPaths` is refused and any command VS Code's read-only check does not clear is refused, whatever the parent allows. A review owes `review_findings` unless `expectedResult` says otherwise. The CLI has no tier model roles yet, so `modelTier` keeps the parent's model and the spawn result reports `fallbackUsed: true`. An explicit `budget` stops the child as `budget_exhausted` at 1.5× (reviews) or 3× its `maxApiTurns` or `maxElapsedMs`; other limits are listed in `budgetNotEnforced` and not applied.

Elapsed-time budgets count from when the child starts, including time spent waiting for approval. The CLI and Assistant recheck the deadline before stopping a child; an early timer notification is rescheduled rather than exhausting its budget before the hard limit.

Children are one level deep and never receive delegation tools. They run as independent durable core sessions, can edit disjoint files concurrently, and report their progress and outcome through VS Code's `get_background_status` and `get_background_result`, named by the `sessionId` the spawn returns. `get_background_result` can wait for one child or for any or all of several. A bounded result wait never cancels a running child, and a message you type meanwhile is taken when the parent's current turn reaches its next boundary. Steering is queued for the next completed-turn boundary rather than interrupting a provider request or tool. Stopping a child releases its reservation and preserves a durable cancelled result.

Every child write, command, MCP launch, MCP destination, OAuth browser handoff, and MCP tool call is mediated by the foreground. A child cannot consume terminal input or inherit a foreground command/MCP session grant. The CLI serializes every terminal question through one reader and opens queued child reviews even while the parent is still working; `/approvals` can also drain them manually. Child commands remain unsandboxed. MCP calls hold the project mutation window only for active execution, not while waiting for approval. Denial, cancellation while queued, stale file/config state, or a mismatched child/interaction identity executes nothing.

`/agents` lists child state. `/agent-steer CHILD_ID MESSAGE` queues guidance, `/agent-stop CHILD_ID` cancels one child, and `/new` or normal CLI exit cancels the foreground session's remaining children. Child engine sessions are hidden from the ordinary `/sessions` list. After restart, completed child results remain readable, while previously active children become interrupted with bounded partial output. Pending child approvals are abandoned, and no child, write, command, or MCP effect is replayed automatically.

## Web tools

Coding chats and background children always get `web_fetch` and `web_search`. They are read-only and run without approval.

- `web_fetch` reads one page as text, directly from this machine. HTML becomes readable text with links kept as `text (url)`; long pages come back in parts (`start_index`, `max_length`). Only public hostnames on default ports are reachable: private, local and IP-address hosts, URLs with credentials, and redirects to any of these are refused, and every resolved address is checked when connecting. If `HTTPS_PROXY` or a similar proxy variable is set, fetching is refused rather than sent around the proxy. Pages are untrusted input.
- `web_search` uses Codex's hosted search for Codex models (needs `agentlink auth codex`), and a SearXNG server you configure for every other model. Without one, search on a non-Codex model returns an error explaining what to set. Queries go to the chosen backend.

Set the SearXNG server in `~/.agentlink/cli/config.json`:

```json
"web": { "searxngUrl": "http://192.168.1.10:8080" }
```

`searxngUrl` must be an http(s) URL without credentials, a query or a fragment, and its SearXNG must allow the `json` format (`search.formats` in `settings.yml`). A private address is fine here: it is your search service, not a site the model can fetch. `agentlink status` shows the current web settings. MCP web tools are unaffected.

## Code map

Coding chats and background children get `get_repo_map` (a budgeted skeleton of the project: directories, files, imports, exports, top-level symbols and external dependencies) and `get_module_neighbors` (one file's imports, exports, symbols and the files that import it). They are read-only and need no setup or language server.

- The index is built on first use and refreshed on every call: files git lists (tracked plus untracked, not ignored), or a bounded walk outside git, are compared by size and modification time, and only changed files are re-read. Importers of added or removed files are re-resolved, and tsconfig path aliases are re-applied each time. Symlinks, binary files and files over 1 MB are skipped, and at most 20,000 files are indexed (results then say `partial`).
- It lives under `~/.agentlink/code-index`, one store per checkout, shared by every CLI and Desktop process on that folder. One process rebuilds at a time (a fenced writer lease); the others wait briefly, then use the last published map marked `stale`. Each result reports the index `state` and `generation`.
- Results only include files the session may read: a background child limited to some folders sees only those files, and links into hidden files lose their resolved path.
- Import resolution is strongest for JavaScript and TypeScript. Go import declarations link to a representative source file for packages in the nearest workspace `go.mod`. Go build tags, workspace modules, and replacement rules are not fully resolved. This is a structural map, not a language server. VS Code's own `get_repo_map` still uses its code index for now.

## TypeScript and JavaScript intelligence

TypeScript/JavaScript language intelligence is optional and is never installed or enabled implicitly. Inspect the global installation and current project's enablement, install or refresh the managed recipe, explicitly enable or disable one canonical project, or remove the installation with:

```sh
agentlink lsp status --project /path/to/project
agentlink lsp install
agentlink lsp update
agentlink lsp enable --project /path/to/project
agentlink lsp disable --project /path/to/project
agentlink lsp remove
```

The recipe pins `typescript-language-server` 5.3.0 and TypeScript 5.9.3. AgentLink downloads the exact public npm tarballs over HTTPS, checks their pinned SHA-512 integrity, rejects install hooks and unsafe archive entries, records package tree hashes and license files, and atomically publishes the complete pair under `~/.agentlink/language-servers/typescript/`. It does not run npm, write the project's `node_modules`, or use the global npm prefix. `update` reinstalls and re-verifies the curated recipe. `remove` stops future analysis and removes the managed files; an already running chat-owned server is stopped when that host exits.

Installation and starting analysis are separate trust decisions. Installing only publishes verified files. `lsp enable` requires an interactive typed confirmation that names the canonical project's identity and warns that the server is unsandboxed; the decision is stored under that project's private CLI state. Installation alone exposes no language tools and starts no server. Once enabled, that project's coding chat starts a per-project server lazily when the agent first uses TypeScript context enrichment or one of these five read-only tools:

- `get_diagnostics`
- `get_symbols`
- `go_to_definition`
- `get_references`
- `get_hover`

Paths are project-relative and positions are 1-indexed in tool input. The server receives the canonical project root, the pinned TypeScript SDK, full document opens and changes, filesystem-change notifications, request cancellation, and bounded timeouts. AgentLink accepts only UTF-16 LSP positions, rejects unsolicited `workspace/applyEdit`, arbitrary server commands, and unsupported requests, and does not advertise rename or code actions. It retries once after a crash, bounds logs/results, and stops the child process on host exit.

Every result includes provider, server and TypeScript versions, position encoding, project coverage, document hash/version, and readiness. `unavailable`, `warming`, `stale`, and `failed` are distinct from a fresh empty diagnostic list. AgentLink re-reads a saved file before each query, so a successful AgentLink edit reaches the server as `didChange` before the next result. Definitions and references are returned only when their file locations remain inside the project and the current session's read scope. External source snippets are not disclosed.

The language server is an unsandboxed local process. Tool path checks constrain what AgentLink returns, not what the server process itself can read. `lsp disable` prevents future chats for that project from exposing or starting it, while `lsp remove` deletes the global managed installation. Declining installation or enablement, disabling or removing it, or a server crash does not disable ordinary read, edit, search, or command tools.

## Instructions and skills

The CLI finds instructions, rules and skills the same way the VS Code agent does, using the same shared code. That includes your global `~/.agentlink/AGENTS.md` (or legacy `~/.agentlink/CLAUDE.md`) and `~/.claude/CLAUDE.md`, the project root's `AGENTS.md`/`AGENT.md`/`CLAUDE.md` files, `AGENTS.local.md` overrides, `.agentlink/AGENTS.md`, and global and project `rules/`. Rules marked `alwaysApply: false` are listed in a rule catalog and loaded on demand with `load_rule`. Everything is discovered again at the start of each turn, so edits apply to the next turn.

Skills are discovered from the same global and project skill folders as VS Code (`~/.agentlink/skills`, `~/.agents/skills`, `~/.claude/skills` and the project's equivalents). The model activates one with `load_skill` and its exact `SKILL.md` path. Both tools accept only skills and rules advertised in the current turn's catalog, not arbitrary paths, and are offered only when there is something to load. Limits compared with VS Code:

- The CLI ships no built-in skills.
- Instruction files in subfolders are not read. VS Code reads them only for the file open in the editor, and the CLI has no open file.
- A skill's `allowed-tools` is not enforced. The prompt tells the model to keep to those tools itself.
- Prompt files under `commands/` are not offered to the model or as slash commands. The old `<data root>/artifacts/` folder is no longer read.

### System prompt

The CLI's system prompt starts with the VS Code agent's guidance, from the same shared code, for both prompt profiles. It covers communication, judgement, file edits, `ask_user`, `todo_write`, `set_task_status`, background agents and session recall. Guidance is included only for tools the session actually has: without commands, for example, the file-edit rules are left out, and recall guidance appears once a session has an earlier turn to search. Limits compared with VS Code:

- There are no provider-specific sections yet, and no Approve for Me or Auto Continue guidance.
- Background agent guidance is VS Code's (when to delegate, how to supervise and collect results, and the self-review and parallel-lane sections of Code, Architect, Ask and Debug modes) without the image handoff (`useRecentImages`, `imageIds`) and explicit `mode`/permission-profile routing the CLI's `spawn_background_agent` doesn't take. Children, which cannot delegate, don't get it. Orchestrate mode is still not offered.

### Modes

The CLI has VS Code's agent modes: Code, Architect, Ask, Debug and Review, plus custom modes from the project's `.agents/modes.json`, `.claude/modes.json` and `.agentlink/modes.json` (later files win for the same slug, and a custom mode can replace a built-in one). Use `/mode` to pick one, or `/mode SLUG` to switch directly. The mode is saved with the session and restored when you reopen it, and `/new` keeps the current mode when available. If a custom mode is no longer available, both reopening the session and starting a new one fall back to Code. To save Code permanently for a reopened session, select it with `/mode code`. The footer shows the mode, and `read-only` instead of `prompt writes` when the mode cannot change files.

As in VS Code, every tool stays in the model's tool list and a tool outside the mode's groups is refused when called (`tool_not_in_mode`), before any approval card. Tools in no group, such as `ask_user`, `todo_write`, `set_task_status`, skills and background agents, work in every mode. The mode's instructions, its project rules from `rules-SLUG` folders, and (in Architect) whether `./plans` exists are sent in a `<current_mode>` block in front of your first message after a change, so the system prompt stays the same across modes. The block is part of the stored conversation but hidden from the transcript, and it is sent again if condensing removes it. Background agents work within their parent's mode.

The model can also propose a mode change, as in VS Code. `switch_mode` shows a **Switch to "MODE" mode** card with the model's reason: choose **Allow** or **Reject**, and optionally type a message (a follow-up instruction with Allow, the reason with Reject). An `ask_user` question can map answers to modes with `modeSwitch`; those answers are marked "switches to MODE mode", and picking one switches without a second card. After an approved switch the rest of that response's tool calls are skipped, the footer updates, and the turn carries on in the new mode with VS Code's "You just switched this session to MODE mode" message (up to 10 times per message you send). Limits compared with VS Code:

- There is no Approve for Me, so every `switch_mode` asks you. Background agents can't switch modes.
- A switch approved in a turn that then stops at another approval is stored when that turn ends; if the CLI exits first, the session keeps its old mode.
- Orchestrate is not offered, because the CLI's background agents don't have model tiers.
- Ask mode runs commands through VS Code's read-only check. Commands it clears (for example `git status`, `git log`, `rg --no-config x src`, `ls`, `wc`) run inside the project without asking; anything else gets an approval card even when an allow rule or earlier approval would cover it, so you decide each one. `background` and `env` are refused. VS Code refuses those other commands outright in Ask mode instead of asking.
- Review mode can't write review notes to temporary files, because the CLI's file tools only write inside the project.

## Session recall and condensing

Once a chat has an earlier turn, the model can search it with `search_session_history` and read exact messages with `read_session_excerpt`, the same tools and results as VS Code. They cover the chat's stored transcript from earlier turns, including messages a summary has replaced.

Long chats are condensed with VS Code's summariser and default per-model thresholds. Before every model request, if the conversation is near the model's limit, the history is summarised: before a turn's first request that is the earlier turns, and later in the turn it also includes the turn's own tool calls and results so far, as in VS Code. The full transcript is kept, and later requests send the first message, the summary, a resume note and everything after it. If a request is still rejected as too long (by the provider, or by the CLI's own size check before sending), the CLI condenses once and retries. The Context row in the activity shelf shows when this happens.

`/condense` summarises the current session's history now, as VS Code's `/condense` does. It only runs while the session is idle (not during a turn or while an approval is waiting), Ctrl+C stops it, and the Context row shows the result with the estimated size of the next request before and after.

`/condense threshold` shows when the current model condenses automatically, as a fraction of its usable input. `/condense threshold 0.7` (or `70%`) sets it for that model, from 0.1 to 1, and `/condense threshold default` goes back to the built-in default. As in VS Code, an idle session that is already over the new point is condensed straight away. The value is saved in `~/.agentlink/session-preferences.json` under `modelCondenseThresholds`, the same per-model setting VS Code's condense threshold control writes, so a change in either applies to both. A running CLI picks up a change made in VS Code within a few seconds.

Limits compared with VS Code:

- No pre-condense nudge or background summary preparation.
- The trigger uses an estimate of the next request (about four characters a token), not the previous request's reported usage, and no warm-cache bonus.
- Summaries have no folded file outlines.

## MCP

For shared `mcpServers` declarations, CLI tool calls follow the same effective per-tool policy as the VS Code agent: `toolPolicy: "allow"` and names in `allowedTools` do not request a second tool-call approval after connection consent; the default `ask` policy requires a CLI approval. Connection launch and destination approval remain separate. The legacy v1 CLI declaration and its trust rules remain a separate compatibility path.

The CLI reads global MCP configuration from `~/.agentlink/cli/mcp.json` and legacy project declarations from `.agentlink/mcp.json` under the canonical project root. `AGENTLINK_HOME` changes the global path for development or testing. The legacy files use strict JSON schema version 1. The global file contains `trustedProjectServerIds` and `servers`; a legacy project file contains `servers`. Server IDs must be unique across enabled legacy sources. A project `.agentlink/mcp.json` containing the VS Code `mcpServers` format is loaded by the shared MCP runtime. `agentlink mcp status` lists enabled shared server names as `sharedServersConfigured`; the status command reports configuration, not live connection state. Shared names, including disabled ones, shadow legacy declarations with the same name; `shadowedLegacyServerIds` lists trusted legacy entries excluded from the active configuration. The same shared MCP files are used by the extension and CLI, without a second config file.

A minimal global file is:

```json
{
  "schemaVersion": 1,
  "trustedProjectServerIds": [],
  "servers": []
}
```

A server is either:

```json
{
  "id": "local-tools",
  "transport": "stdio",
  "command": "/absolute/path/to/server",
  "args": [],
  "cwd": "/absolute/path/to/project/directory",
  "env": {
    "TOKEN": { "credential": "local-tools-token" }
  }
}
```

or:

```json
{
  "id": "remote-tools",
  "transport": "streamable-http",
  "url": "https://mcp.example.com/rpc",
  "headers": {
    "Authorization": { "credential": "remote-tools-token" }
  },
  "oauth": false
}
```

Project stdio executables and working directories must already exist inside the project root. Remote endpoints must use credential-free HTTPS. Literal secrets are not accepted in MCP configuration. Store each referenced value in macOS Keychain and inspect trust state with:

```sh
agentlink mcp credential CREDENTIAL_ID
agentlink mcp status --project /path/to/project
agentlink mcp trust SERVER_ID --project /path/to/project
```

A legacy project declaration has no discovery, launch, network, or tool-call authority until its exact server ID is added to the global trust list. The trust command displays the legacy declaration and requires typing `trust SERVER_ID`. It does not trust an entry in the shared `mcpServers` format, even when the names match. Shared server connections are admitted at runtime with explicit launch or destination approval, and shared tool calls require caller approval. Global legacy declarations are host-owned and do not need project trust, but all server activity still uses runtime approvals.

Before starting a legacy stdio server, the terminal reviews the exact executable, arguments, working directory, environment names, credential references, and operation digest. For shared `mcpServers` entries, it shows the executable, argument count, working directory, and environment names without displaying argument values, which may contain secrets. Inspect the shared config before approving the launch; the approval is bound to the full configuration and resolved launch values. Before each distinct HTTPS destination, including OAuth discovery and token endpoints, the terminal reviews the public destination without exposing URL credentials or query values. Approved launch and destination digests are cached only for the current CLI process. Public-address checks are repeated by the actual HTTP socket, redirects are rejected, and local, private, metadata, link-local, and reserved destinations are blocked before connection.

OAuth-enabled servers use a state-bound loopback callback. The CLI shows the authorization origin and opens the browser only after you type `open browser`. MCP credentials and OAuth records remain in macOS Keychain. Secret values are included in private approval binding where needed, but never in model, display, or transcript content.

Each MCP tool call is separately reviewed because MCP servers are unsandboxed and their responses are untrusted. You can allow once, allow that exact server and tool for the current chat session, or deny. Session grants are also bound to the current server configuration. Changed arguments invalidate the pending call, changed configuration invalidates both pending approvals and prior session grants, and restored approvals are revalidated before execution.

### MCP servers from `.mcp.json`

The CLI also reads `.mcp.json` from the project root. Servers in it stay stopped until you approve them for the CLI. An approval given in VS Code does not apply here.

```sh
agentlink mcp status --project /path/to/project
agentlink mcp review SERVER_NAME --project /path/to/project
agentlink mcp revoke SERVER_NAME --project /path/to/project
```

- `status` lists each server and its state under `projectMcpFile` without starting anything. `/mcp` in a chat shows the same rows.
- `review` needs an interactive terminal. It shows the definition and asks you to type `approve SERVER_NAME` or `ignore SERVER_NAME`. Pressing Enter decides nothing.
- An approved server starts when an agent first uses it, not when a chat opens. The launch, destination and tool-call approvals above still apply.
- `revoke` withdraws an approval or an ignore. Changing the definition also requires a new review. Running chats notice either within about a second, and every use is checked again.
- Shared `mcpServers` entries and legacy server IDs keep priority over the same name.

Set `"readProjectMcpConfig": false` in the CLI config to stop reading the file. See [Use servers from a project's `.mcp.json`](mcp.md#use-servers-from-a-projects-mcpjson) for what resets an approval and which settings are read.

## Status, security, and limits

`agentlink status --project PATH` reports project identity, selected model, provider readiness (including whether an API key came from the environment or the credential store), credential-store availability, and session count without exposing secrets. `agentlink config show` prints non-secret CLI configuration and Keychain account names.

Before every physical provider request, including a retry, the standalone host checks a conservative input envelope against both a fixed byte ceiling and the selected model's declared input capacity. An over-limit conversation stops before network dispatch; the CLI then condenses the history once and retries (see Session recall and condensing), and only tells you to start a fresh session if it still does not fit. The capacity check estimates tokens the way the condenser does (about four characters a token) and keeps a small safety margin, so it agrees with when condensing happens.

The CLI stores provider secrets, MCP credentials, and OAuth records in macOS Keychain or Linux Secret Service, and never in plain text. Environment API keys are read for each request and never stored. Local configuration, durable sessions, command rules, retained process output, child results, and project trust state remain under the AgentLink data root. Removing the npm package does not delete that data or Keychain entries. Review and remove them separately when decommissioning a machine or account.

This preview does not claim sandbox confinement, unattended operation, piped chat automation, interactive or persistent PTYs, detached or nested agents, VS Code editor-buffer conflict parity, multi-language intelligence, refactoring/code-action support, or a stable public SDK/CLI contract. Reviewed commands, background writers, stdio MCP servers, and the TypeScript language server are unsandboxed local processes and can exceed file scopes. HTTPS MCP is restricted to approved public destinations, but remote content and all language-server or MCP output remain untrusted.
