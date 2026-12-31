# AgentLink CLI

Preview of AgentLink's standalone local coding host for macOS Apple Silicon and Linux x64/arm64 (glibc). The public GitHub release is unsigned and not notarised; the local source installer creates a separate development-signed bundle on macOS.

On Linux, credentials live in Secret Service (GNOME Keyring or KWallet). On a headless server without one, set `AGENTLINK_OPENAI_API_KEY` (or `OPENAI_API_KEY`), or `apiKeyEnv` on an OpenAI-compatible provider. Build a Linux bundle from any host with `AGENTLINK_CLI_TARGET=linux-x64 npm run cli:bundle` (or `linux-arm64`). See the [standalone CLI guide](../../resources/builtin-skills/documentation/references/standalone-cli.md#linux-and-headless-servers).

## GitHub release preview

Download the self-contained `agentlink-cli-darwin-arm64-v0.1.0.tar.gz` and its `.sha256` file from the [CLI preview release](https://github.com/reefbarman/agentlink/releases/tag/cli-v0.1.0). Verify the downloaded archive before extracting and running it:

```sh
shasum -a 256 -c agentlink-cli-darwin-arm64-v0.1.0.tar.gz.sha256
tar -xzf agentlink-cli-darwin-arm64-v0.1.0.tar.gz
./agentlink-cli-darwin-arm64/bin/agentlink --help
./agentlink-cli-darwin-arm64/bin/agentlink auth codex
./agentlink-cli-darwin-arm64/bin/agentlink --project /path/to/project
```

The extracted directory includes pinned Node, ripgrep, and native Keychain dependencies, so no separate Node or npm install is required. Keep the bundle together and run its `bin/agentlink` launcher, or symlink the launcher from a directory on PATH. The unsigned release is not installed by `npm run cli:install` and macOS may warn or block downloaded binaries. Only run it if you trust the release. The [standalone CLI guide](../../resources/builtin-skills/documentation/references/standalone-cli.md) covers provider setup, review controls, and limitations.

## Local signed installation

Use the AgentLink **Build and install CLI** task or `npm run cli:install` on macOS Apple Silicon. It installs a standalone bundle under `~/.local/lib/agentlink/cli` and links `~/.local/bin/agentlink`. The bundle includes pinned Node 24.24.0, Keychain native dependencies, and ripgrep; running it does not require Node on PATH. Building still requires the repository's Node/npm toolchain.

Local packaging requires a valid **Apple Development** signing identity. If exactly one is available, it is selected automatically. Otherwise set `AGENTLINK_MAC_SIGNING_IDENTITY` to its full certificate name or fingerprint from `security find-identity -v -p codesigning`. Signing defaults to `AGENTLINK_MAC_SIGNING=development` and fails rather than silently installing an unsigned build. The signing tool may request permission to use your private key once.

Signed bundles use **AgentLink Credentials (CLI)** (`dist/`), a signed single-purpose helper shared with VS Code and Desktop, for shared Keychain items, so macOS prompts name the CLI and one **Always Allow** covers every surface. The dedicated runtime is `node/bin/AgentLink CLI` and uses the stable identifier `com.agentlink.cli.node`. Existing Keychain items may still require **Always Allow** once for this caller. Stable signing aims to preserve that approval across rebuilds; a locked keychain, certificate changes, or item policies can still prompt. The signed runtime remains a general-purpose Node interpreter, not an isolation boundary for JavaScript. No Keychain permissions are broadened automatically.

`npm run cli:bundle` builds the bundle without installing it. `AGENTLINK_MAC_SIGNING=unsigned npm run cli:bundle` creates an explicitly unsigned CI preview, which the local installer refuses. Development signing is not Developer ID signing or notarisation. Archives are written under `cli-releases/`. The installer only replaces recognised AgentLink entrypoints and retains previous bundles for recovery; it does not delete sessions or credentials. Avoid rebuilding/installing while CLI sessions are active.

## Build and run from the repository

```sh
npm run cli:build
node apps/cli/dist/agentlink.js --help

# Exercise the source-build TUI in a real PTY, including colour and job control.
npm run smoke:tui --workspace @agentlink/cli
npm run smoke:tui:no-color --workspace @agentlink/cli

# Build the legacy private npm tarball, verify its closure, install it outside the checkout,
# and run the installed no-colour PTY smoke.
npm run cli:smoke
```

The legacy private npm tarball remains available for source development. Unlike the standalone installation, it uses external Node and does not provide an AgentLink-specific signing identity. Install, replace, or uninstall that tarball with:

```sh
npm install --global /path/to/agentlink-cli-0.1.0.tgz
npm install --global /path/to/new-agentlink-cli-0.1.0.tgz
npm uninstall --global @agentlink/cli
```

Installation requires public npm registry access for the exact `@napi-rs/keyring` runtime dependency and its Darwin ARM64 native package. The tarball bundles AgentLink's private JavaScript and a pinned ripgrep binary, includes generated third-party notices, and has no runtime dependency on unpublished `@agentlink/*` packages, the repository checkout, VS Code, or Electron. Removing the npm package does not delete local sessions, configuration, command rules, or macOS Keychain credentials.

A coding session requires an interactive terminal. Status, session listing, provider configuration, and help commands can run without one.

Interactive chat starts as a compact AgentLink-branded composer, then expands into an Ink terminal application with a persistent Markdown transcript and multiline composer after the first submission or live session activity:

- `Enter` sends. `Ctrl+J`, `Shift+Enter`, `Alt+Enter`, or supported `Ctrl+Enter` inserts a newline.
- `/new` keeps the current mode if it is still available. If a custom mode has been removed, starting a new session or restoring one saved in that mode falls back to Code, which can propose edits by default.
- `Tab` and `Shift+Tab` move between the composer, transcript, and bounded activity shelf. Arrow keys, Page Up/Down, Home, and End scroll the focused transcript. Tool calls are collapsed by default; press `Enter` while the transcript is focused to expand or collapse the newest visible tool group. In the activity shelf, Up/Down/Home/End select a section and Enter or Space expands its details. `Ctrl+T` jumps directly to the expanded TODO list.
- Press `Ctrl+O` for the control centre. It provides keyboard-only access to approvals, retained processes, background agents, sessions, model and reasoning selectors, mode/write-policy status, and shortcut help.
- Type `/` for command completion. Selecting an action command such as `/model`, `/reasoning`, or `/help` runs it immediately. The model selector uses AgentLink's maintained provider catalogue and shows each model's supported reasoning levels.
- Type `@` to select up to four project-file attachments, or paste one project file path. Text files are safely inlined, images and PDFs are sent as model media, and attachments appear in the transcript. Supported terminals render image previews, with a textual filename fallback elsewhere.
- `Ctrl+C` cancels an active turn or approval and exits while idle. `Ctrl+Z` suspends AgentLink through the shell's normal job-control flow; `fg` resumes it with a full redraw.

The activity shelf appears only when relevant and shows provider token usage, active turn and tool work, the current session TODO, queued foreground messages, noteworthy retained commands, active structured questions, pending approvals, and background agents. The transcript also shows animated working, thinking, and collapsed tool-group states while preserving every `You` and `AgentLink` message label. Expanded tool groups reveal bounded input and result details; collapsed groups never print their JSON. Markdown headings, emphasis, inline code, fenced code, lists, blockquotes, links, and tables render as terminal UI rather than source syntax. Blank lines separate Markdown blocks, two trailing spaces or a backslash preserve an explicit line break, and an ordinary newline inside a paragraph remains a soft break. Table columns share the available width equally and truncate long cells in narrow terminals.

File diffs, command launches and rules, MCP operations, background approvals, and structured questions open inside the TUI. Use Up/Down to choose an action, Page Up/Down to inspect long details, Enter to confirm, and Escape to cancel when the panel allows cancellation. Background commands still require typing `allow background`; selector choices do not weaken existing stale-proposal, protected-path, or session-grant checks.

The TUI uses the alternate screen and restores terminal input, cursor, paste, and screen modes on normal exit, render failure, Ctrl+C, and Ctrl+Z suspend/resume. An outstanding review or question is cancelled if the TUI closes rather than leaving terminal work unresolved. `NO_COLOR=1` disables colour while preserving layout and controls.

Terminal limitations: the preview requires an interactive TTY with standard ANSI alternate-screen, cursor, and bracketed-paste support. Very narrow or short windows intentionally truncate detail rows to keep the composer usable. Full-width and combining Unicode rely on the terminal's width reporting, so unusual font/terminal combinations may align differently. Transcript selection and copying use the terminal emulator; there is no mouse-only UI, embedded shell, PTY attachment, inline image/PDF rendering, or Windows/Linux terminal support yet.

The current preview provides multi-turn chat, provider setup, durable local sessions, project-relative read/list/search/context tools, reviewed single-file writes and patches, reviewed commands, legacy CLI and shared MCP tools, scoped background writers, and optional managed TypeScript/JavaScript intelligence. Shared servers from global and project MCP sources connect through the shared runtime with explicit launch or network approval and reviewed calls. Connected servers expose resource and prompt listing/reading without per-call approval. MCP forms open terminal controls and cancel with the active operation, while server connection status and warnings appear in the TUI status line. `agentlink mcp status --project PATH` lists enabled names under `sharedServersConfigured`; this reports configuration, not live connection state. To replace CLI OAuth credentials for an enabled remote server, run `agentlink mcp reauthenticate SERVER --project PATH` in an interactive terminal. The command requires typed confirmation and a second confirmation before opening the browser. Cancelling or failing the new sign-in leaves existing tokens available; a successful sign-in replaces them. CLI, standalone Desktop, and VS Code do not share MCP OAuth credentials; existing credentials are not migrated, so you may need to sign in again on each surface. Every ungranted write shows the complete diff and baseline/proposed SHA-256 hashes. Approval can apply once, continue the same tool on that unprotected path along the verified content-hash chain for the current session, or deny with no write. External edits, changed scopes, switching between patch and replacement, and path aliases require a fresh review. Successful writes report verified exact durability, and protected instruction or authority files always require a fresh human approval.

Install optional TypeScript/JavaScript support explicitly:

```sh
agentlink lsp status --project /path/to/project
agentlink lsp install
agentlink lsp update
agentlink lsp enable --project /path/to/project
agentlink lsp disable --project /path/to/project
agentlink lsp remove
```

The managed recipe pins `typescript-language-server` 5.3.0 and TypeScript 5.9.3 with exact SHA-512 integrity. Installation and starting analysis are separate trust decisions: installation only downloads, verifies, and atomically publishes files under `~/.agentlink/language-servers/`; `lsp enable` then requires an interactive typed confirmation for each canonical project. Only an enabled project's coding chat can lazily start the server when it uses diagnostics, symbols, definition, references, hover, or TypeScript context enrichment. The server is an unsandboxed local process and can read beyond tool scopes, although AgentLink only returns currently scoped project results. Unavailable, warming, stale, and failed analysis stays explicit and never appears as zero diagnostics.

Only one CLI writer may own a canonical project root or overlapping root at a time. This coordinates participating CLI processes, not other editors. Conflicts are detected against saved files; unsaved editor buffers are invisible.
