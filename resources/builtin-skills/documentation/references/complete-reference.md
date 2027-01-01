# AgentLink

An AI coding agent for VS Code with browser remote control.

AgentLink runs a built-in coding agent inside VS Code: chat in the sidebar, switch modes, run editor-native tools, review diffs inline, approve terminal commands, spawn background agents, search code semantically, and continue the same session from a browser. The built-in agent can also connect out to [MCP](https://modelcontextprotocol.io/) servers configured for your user or project.

For task-oriented guidance, start with [getting started](getting-started.md), [capabilities](capabilities.md), [tools](tools.md), [MCP](mcp.md), [customization](customization.md), [settings](settings.md), or [troubleshooting](troubleshooting.md). This page remains the comprehensive compatibility reference while those focused guides are expanded.

## Why?

Most AI coding agents operate at the filesystem level — they read and write files directly, run commands in hidden subprocesses, and have no awareness of your editor. AgentLink routes agent work _through_ VS Code, unlocking capabilities that are impossible with raw filesystem access.

### What you get over built-in tools

| Capability                | Built-in tools              | AgentLink                                                                                                                                                                                                                            |
| ------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **File editing**          | Writes directly to disk     | Opens a **diff view** — you see exactly what's changing, can edit inline, and accept or reject. Format-on-save applies automatically.                                                                                                |
| **Terminal commands**     | Runs in a hidden subprocess | Runs in VS Code's **integrated terminal** — visible, interactive, with shell integration for output capture. Supports named terminals, parallel tasks, and **split terminal groups**.                                                |
| **Diagnostics**           | Not available               | Real **TypeScript errors, ESLint warnings**, etc. from VS Code's language services — returned after writes and available on-demand.                                                                                                  |
| **File reading**          | Raw file content            | Content plus **file metadata** (size, modified date), **language detection**, **git status**, **diagnostics summary**, and **symbol outlines** (functions, classes, interfaces grouped by kind).                                     |
| **Search**                | `grep`/`rg` via subprocess  | Same ripgrep engine with context lines, pagination, and multiple output modes.                                                                                                                                                       |
| **File listing**          | `find`/`ls` via subprocess  | Native listing with ripgrep's `--files` mode for fast recursive listing with automatic `.gitignore` support.                                                                                                                         |
| **Language intelligence** | Not available               | **Go to definition/implementation/type**, **find references**, **hover types**, **completions**, **symbols**, **rename**, **code actions**, **call/type hierarchy**, and **inlay hints** — all powered by VS Code's language server. |
| **Approval system**       | All-or-nothing permissions  | **Granular approval** — per-file write rules, per-sub-command pattern matching, outside-workspace path trust with prefix/glob/exact patterns, all in a dedicated approval panel.                                                     |
| **Follow-up messages**    | Silent rejection            | Every approval dialog includes a **follow-up message** field — returned to the agent as context on accept or as a rejection reason on reject.                                                                                        |

## Built-in Agent

The **Agent** view in the AgentLink activity bar is the primary coding experience.

### What the built-in agent does

- chats directly inside VS Code
- edits files through diff views instead of writing blindly to disk
- runs commands in the integrated terminal instead of hidden subprocesses
- uses VS Code diagnostics, symbol/navigation APIs, code actions, and rename support
- can switch between specialized modes for coding, planning, debugging, review, and lightweight Q&A
- can spawn background agents for parallel review or research
- can connect to MCP servers and use MCP tools from inside the built-in chat

### Modes

AgentLink includes these built-in modes:

| Mode        | What it is for                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `code`      | Primary implementation mode: read, edit, run commands, navigate symbols, and use MCP tools      |
| `architect` | Planning and design with read/search/language tools, image generation, and planning behavior    |
| `ask`       | Lightweight question answering with read/search tools only                                      |
| `debug`     | Investigation and troubleshooting with commands, language tools, and search                     |
| `review`    | Focused code review with terminal validation, read/search/language tools, and structured output |

In foreground sessions, mode instructions are delivered to the model inside the conversation (as `<current_mode>` blocks attached to user turns at the point each mode became active, not standalone trailing messages) rather than baked into the system prompt, and the advertised tool list is the union across modes. This keeps the system prompt and tool definitions byte-stable across mode switches so the provider prompt cache — including the full conversation history — survives a switch instead of being reprocessed from scratch. Per-mode tool restrictions are still enforced: calling a tool outside the current mode's allowance is rejected at invocation with guidance to use `switch_mode`, and `execute_command` retains its runtime read-only policy in restricted modes.

When no workspace folder is open, AgentLink remains available as a projectless chat and defaults to an Ask-only mode. Projectless chats use global model, reasoning, and context settings and accept self-contained pasted or dropped images/PDFs, but they are intentionally non-persistent and expose no workspace files, path attachments, shell, editor tools, MCP, checkpoints, or approval controls. Open a folder to enable the workspace-backed modes and capabilities.

### How the built-in agent works

```mermaid
flowchart LR
    U[You in VS Code] --> C[Agent chat sidebar]
    C --> M[Selected mode + model]
    M --> T[AgentLink tools]
    T --> V[VS Code APIs]
    V --> D[Diff views]
    V --> I[Integrated terminal]
    V --> L[Language services]
    T --> B[Background agents]
    T --> S[MCP servers]
```

### Core built-in agent features

- **Independent chat tabs and editor pop-outs** — run multiple built-in agent sessions in stable VS Code chat tabs without switching interrupting active work. Switching conversation tabs opens the transcript at the latest message, even if you previously scrolled up. Within the current tab, scrolling up pauses automatic following so you can read earlier messages. Read-only turns can run concurrently; write-capable turns in the same window currently serialize across the shared workspace mutation domain. Any tab except the last docked tab can move into its own editor panel; popped layouts and session bindings restore across reloads, and closing a panel docks its tab again.
- **Inline approvals in chat** — command, write, rename, MCP, and mode-switch approvals render in the built-in chat UI. The separate approval panel provides a focused review surface for pending operations.
- **Session history, restore, and workspace continuity** — chat sessions are persisted and restored across VS Code reloads/startup. When a local workspace adds folders, or an untitled multi-folder workspace is saved to a `.code-workspace` file with the same folders, AgentLink can offer to **Migrate history**, **Start new workspace**, or defer the decision. Migration copies the previous history into an independent destination lineage and leaves the source untouched. Automatic migration never runs for a folder-removal/reverse transition or into a destination that already has history; those cases require an explicit future recovery flow rather than silently selecting a branch. A visible VS Code progress notification covers flush, inspection, copy, publication, and reload. `/workspace` reports the exact active history location for diagnostics and recovery; migration is currently initiated from VS Code only. After a project folder is renamed or moved, AgentLink detects the previous location from `.agentlink/location.json` and offers to migrate its sessions; **AgentLink: Migrate Session History from a Previous Folder** runs the same backed-up, verified migration on demand (see [troubleshooting](troubleshooting.md#chat-history-is-missing-or-cannot-be-resumed-after-renaming-or-moving-a-project-folder)).
- **Checkpoints and revert** — create workspace checkpoints and revert later. Checkpoints are stored in AgentLink’s own shadow git repo under `.agentlink/checkpoints/`, separate from your project’s real git history.
- **Slash commands** — built-ins include `/new`, `/mode`, `/model`, `/condense`, `/context-doctor`, `/environment`, `/workspace`, `/checkpoint`, `/revert`, `/help`, `/fleet`, `/remember`, `/memory`, `/skills`, `/mcp`, `/mcp-config`, `/mcp-refresh`, `/btw`, `/worktree`, `/review`, `/pair`, and `/usage`. `/usage` follows the currently selected model in its picker description and queries only that model's provider. Codex models read subscription limits and token activity directly with the active AgentLink ChatGPT/Codex OAuth account, without requiring or invoking a locally installed Codex CLI. OpenAI-compatible models show quota for their connection's configured `quota` endpoint (currently Meridian, one row per profile). Providers without a usage source show an unavailable notice. `/environment` opens the current workspace session's runtime environment, loaded instructions, and system prompt in the Chat Activity Shelf without a model request; `/workspace` reports the active AgentLink history directory and identity for diagnostics/recovery. Both are available in VS Code workspace sessions; `/workspace` remains VS Code-only because history migration has no browser write path. Custom commands and detected skills appear in the same picker.
- **`/btw` side questions** — `/btw <question>` starts a side discussion that forks the current conversation into a read-only session (no edits or commands), so you can talk things through while the main agent keeps working. The answer streams into a side panel with a visible turn/tool budget (up to 25 API turns / 50 tool calls per question) and a Cancel button. Type in the panel's box and press **Enter** (or **Ask**) for a follow-up in the same side thread. **Send to chat** (⌘/Ctrl+Enter) sends your message to the main agent together with the side thread, labelled as reference rather than instructions; if the agent is busy it is queued like any other message. The sent message shows an expandable **/btw thread** card so you can reread the attached side exchanges. Runs self-abort after ten minutes if they stall. (Foreground surface only — not exposed on the read-only browser remote.)
- **`/worktree` parallel setup** — runs independently of an active foreground turn, so it can configure and open alternative work without queuing a message or interrupting the current agent. A bare `/worktree` opens a lightweight read-only text session in the Chat Activity Shelf; the setup agent can inspect the repository and ask simple follow-up questions there before presenting inline **Create & start** and **Create & prefill** actions. Supplying a task directly, such as `/worktree Prototype the passkey flow`, skips the questions and shows the same inline launch actions. Optional flags are `--task`, `--prompt`, `--branch`, `--base`/`--base-ref`, `--path`/`--worktree-path`, `--mode`, `--autosubmit`, and `--prefill`/`--no-autosubmit`. `/review <instructions>` starts a review at the current commit, for example `/review Check PRs #42 and #43 together`. With a GitHub PR URL alone, `/review <github-pr-url>` instead checks out that PR: it fetches the pull request's GitHub head ref through a matching configured remote, prepares a fresh worktree, selects review mode, and defaults to **Create & start**. This local-window launcher is explicitly unavailable from the browser remote.
- **Background agents** — spawn parallel sub-agents for review and research, then inspect their result/transcript from the foreground session. Result cards distinguish completed, incomplete, failed, and cancelled runs: valid structured findings recovered from ACP output are presented as a successful result, while interrupted or unsuccessful runs retain their terminal reason and any partial output instead of looking completed. The Agent Fleet panel hides itself when every agent finishes; run `/fleet` to reveal completed results again. The browser remote mirrors these result states when supported by the shared helper and falls back safely to the legacy coarse status with older helpers.
- **Auto-condense** — when context fills up, AgentLink condenses the conversation while deterministically reattaching the structured TODO list (including completed, in-progress, and pending status) so the agent can resume from the same plan.
- **Retrieved memory omitted** (VS Code chat; unavailable over the default browser relay) — See [troubleshooting](troubleshooting.md#retrieved-memory-omitted) when a memory block did not fit in the remaining input space.
- **Context Doctor** — `/context-doctor` appends a read-only report for the current workspace session: prompt-profile and section measurements, tool-schema cost, the latest completed request ledger, retained/repeated tool results, condensation evidence, and explicit “not yet instrumented” gaps. It makes no model request or approval request, and its diagnostic transcript entry is excluded from future provider and condensation context. Available in VS Code chat and the browser remote for workspace sessions; projectless Browser Ask Agent is intentionally unsupported.
- **Autonomous memory manager** — when `agentlink.memory.mode` is `autonomous`, `/memory` opens a local inspection panel without making a model request. Search and filter typed records, inspect provenance/revisions/audit history, forget or restore records, undo auditable changes, clear a confirmed scope, and import/export versioned JSON archives. VS Code exposes global and current-project scopes; projectless Browser Ask Agent exposes global scope only. Both surfaces use one helper-owned store under `~/.agentlink/`, so Browser Ask Agent memory remains available without a connected VS Code window. Prior per-profile stores are migrated idempotently and preserved for rollback. `/remember` remains the model-assisted workflow for identifying durable candidates.
- **Polish prompt** — a sparkle button in the composer toolbar rewrites your draft with the current provider's fast model before sending: it fixes spelling, grammar, and punctuation and tightens wording while preserving meaning, tone, code, file paths, `@`-mentions, and any leading slash command. The polished text replaces the draft in place (nothing is sent), a revert button restores exactly what you had typed, and a draft edited while the request was in flight is never overwritten. Available in both the VS Code chat and the browser remote; uses model quota.
- **Model picker + auth-aware UX** — model selection is built into the chat UI with first-class OpenAI/Codex authentication and OpenAI-compatible alternatives for every other provider. An empty chat reports the selected model's live setup state: it offers direct ChatGPT/Codex sign-in first, with OpenAI API-key and OpenAI-compatible configuration paths. A provider-bound send is held while the selected model is checking, unauthenticated, or unavailable, preserving the draft and attachments; local controls such as `/new`, `/mode`, `/model`, `/environment`, `/memory`, and `/fleet` remain available. “Credentials configured” means ready to try, not that AgentLink has verified connectivity, quota, or billing. The browser remote shows the same readiness but directs credential setup to its owning VS Code window.

### Remote control and MCP integrations

- **Browser remote control** mirrors built-in agent sessions, approvals, questions, background activity, and read-only diff review through a stable local gateway URL.
- **Outbound MCP client** support lets the built-in agent discover and call tools, resources, and prompts from configured MCP servers.
- **Layered MCP configuration** supports user and project files under `.agents`, `.claude`, and `.agentlink`, with project configuration taking precedence.

## Installation

### VS Code Marketplace (recommended)

Install **AgentLink** (`agentlink.agentlink`) from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlink.agentlink), either from the Extensions view or with `code --install-extension agentlink.agentlink`. VS Code selects the platform-specific build for the extension host, including remote hosts, and updates it automatically. The Marketplace publishes the same VSIX files as GitHub Releases.

### Install script

Download and install the latest release from GitHub. The script selects the local `code` installation's platform/architecture; set `AGENTLINK_VSCE_TARGET` explicitly for remote or emulated extension hosts. It verifies the release checksum when one is published, accepts `--version X.Y.Z` and `--dry-run`, and installs the macOS Desktop and CLI previews with `--surface desktop` or `--surface cli` (see [Getting started](getting-started.md#install-standalone-previews-from-a-terminal)).

```sh
curl -sL https://raw.githubusercontent.com/reefbarman/agentlink/main/scripts/install.sh | bash
# Example override:
curl -sL https://raw.githubusercontent.com/reefbarman/agentlink/main/scripts/install.sh \
  | AGENTLINK_VSCE_TARGET=linux-x64 bash
```

Or clone the repo first and run it locally:

```sh
./scripts/install.sh
```

### Manual download

1. Go to the [latest release](https://github.com/reefbarman/agentlink/releases/latest).
2. Download the target-labeled `.vsix` matching the machine that runs the VS Code extension host (`darwin`, `linux`, `alpine`, or `win32`, with `arm64` or `x64`).
3. Install it:

   ```sh
   code --install-extension agentlink-*.vsix --force
   ```

### Build from source

```sh
git clone https://github.com/reefbarman/agentlink.git
cd agentlink
npm install
npm run package
TARGET=$(node scripts/package-retrieval-runtime.mjs --print-target)
VERSION=$(node -p "require('./package.json').version")
code --install-extension "agentlink-${VERSION}-${TARGET}.vsix" --force
```

After installing, reload VS Code and open the AgentLink activity bar.

### AgentLink Terminal requirements

The custom **AgentLink Terminal** currently requires a local macOS extension host and a compatible standalone Node.js 20 or later runtime. AgentLink probes Node.js from the environment inherited by VS Code and from standard macOS installation paths. The probe starts the packaged PTY module, so incompatible architecture, native ABI, or code-signing combinations are rejected before the terminal is enabled.

If VS Code was launched from Finder and does not inherit the shell path used by a version manager such as fnm, nvm, or Volta, set `agentlink.terminal.nodePath` to the absolute standalone Node.js executable. Do not point it at VS Code's Electron executable.

The AgentLink Terminal toolbar includes a **Tasks** button. It reads project tasks from `.agentlink/tasks.json` each time the menu opens. A task has a `label`, a shell `command`, and an optional project-relative `cwd`:

```json
{
  "tasks": [
    { "label": "Build", "command": "npm run build" },
    { "label": "Tests", "command": "npm test", "cwd": "packages/app" }
  ]
}
```

Choosing a task reuses a user Host Shell that is at a clean idle prompt and switches to its tab: the active tab if it qualifies, otherwise the most recently opened idle one. Agent terminals, shells running a command, and shells with text already typed at the prompt are never used. If no user shell is idle, AgentLink opens a fresh one. Tasks always run from the project folder, or from the task's `cwd` when set, even if the reused shell is in another directory. Task commands run unsandboxed as the user and require an explicit click; agents cannot invoke this menu as a tool. Optional `cwd` values must resolve inside the project folder.

When the dependency is missing or incompatible, AgentLink:

- does not register or show the custom AgentLink Terminal;
- shows one warning with **Configure Node Path**, **Install Node.js**, and **Retry** actions;
- routes built-in agent commands through the native VS Code terminal provider;
- continues to block command execution in untrusted workspaces.

A failure after a sandbox provider has been selected remains fail-closed; AgentLink never silently reruns that command outside the sandbox.

## Quick Start

### Use the built-in agent

1. Install the extension (see [Installation](#installation))
2. Open the **AgentLink** activity bar icon and select the **Agent** view
3. Follow the empty-chat setup card for the selected model:
   - **Continue with ChatGPT/Codex** starts the recommended ChatGPT/Codex OAuth path directly.
   - **Use OpenAI API key** opens secure credential setup for the first-class OpenAI provider.
   - **Configure another provider** opens the guided OpenAI-compatible model setup for every other provider.
   - You can still type a draft while setup is required. AgentLink preserves it and sends it once the selected model is ready.
   - To temporarily remove a provider from model selection and automatic routing without clearing credentials, add its ID to `agentlink.disabledProviders` (`codex` is the built-in ID; configured connections use `openai-compatible:<connection-id>`)
4. Start chatting in the sidebar. Credentials being configured means the model is ready to try; a first request can still report provider-side connectivity, quota, billing, or revoked-key errors.
5. Switch modes as needed (`code`, `architect`, `ask`, `debug`, `review`)
6. Approve edits and commands inline when the agent requests them

Useful built-in workflows:

- use `/model` to switch models
- use `/mode` to switch behavior without starting over
- use `/condense` to manually compress context or `/context-doctor` to inspect its current allocation
- use `/checkpoint` before risky edits and `/revert` if needed
- use background agents for review/research from inside the chat UI

### Command palette workflows

Useful command-palette entries include:

- **AgentLink: Sign In to OpenAI/Codex**
- **AgentLink: Manage OpenAI/Codex Authentication**
- **AgentLink: Manage ChatGPT/Codex Accounts**
- **AgentLink: Add ChatGPT/Codex Account**
- **AgentLink: Switch Active ChatGPT/Codex Account**
- **AgentLink: Re-sign In / Replace ChatGPT/Codex Account**
- **AgentLink: Set OpenAI API Key**
- **AgentLink: Configure OpenAI-compatible Model**
- **AgentLink: Set OpenAI-compatible API Key** / **AgentLink: Clear OpenAI-compatible API Key**
- **AgentLink: Rebuild Codebase Index** / **AgentLink: Cancel Indexing**
- **AgentLink: Clear Built-In Agent Session Approvals**
- **AgentLink: Add Built-In Agent Trusted Command Pattern**
- **AgentLink: Complete Tool Call** / **AgentLink: Cancel Tool Call**

### Configure OpenAI-compatible models

Start with [Providers and OpenAI-compatible setup](providers.md) for the current shared-file format and a worked Claude Code authentication example through Meridian. This section retains additional compatibility details and a legacy Settings JSON example.

Run **AgentLink: Configure OpenAI-compatible Model** for the guided setup path. Each run adds one model backed by one connection so the endpoint/router and credential binding stay explicit:

1. Choose **OpenRouter** or another compatible API root.
2. Select an existing named API key, create a new SecretStorage key inline, or choose no authentication for a custom/local endpoint.
3. Let AgentLink query the endpoint's `/models` catalog, then select a discovered model or enter the upstream model ID manually.
4. Review the context/output limits and declared tool, reasoning, and image capabilities before saving.

OpenRouter discovery maps bounded catalog metadata such as context length, tool parameters, reasoning efforts, and image input. Generic discovery also reads `name` or `display_name`, `context_length` or `context_window`, `max_completion_tokens`, and an explicit `capabilities.thinking.supported` flag, so Meridian catalogs report their Claude context limits and reasoning support. Many generic catalogs expose only model IDs, so any missing value uses clearly labeled, editable conservative defaults: 32,768 context tokens, 4,096 output tokens, and chat-only text capabilities. Discovery is user-invoked and one-shot; AgentLink does not refresh provider catalogs in the background. Redirects, oversized catalogs, invalid endpoint URLs, and credential-bearing unsafe HTTP are rejected or explicitly gated.

Prompt profiles are resolved separately from declared reasoning capability. Compatible models accept JSON `promptProfile: "compatibility"` or `"reasoning"`, with omission using automatic policy. VS Code exact model-ID overrides take precedence over JSON and maintained Codex defaults; unknown/smaller models remain compatibility. AgentLink-owned surfaces share selection policy without gaining unavailable capabilities, while external agents own their prompts. See [Instruction profiles](providers.md#instruction-profiles) for current defaults, surface configuration, migration, and rollback. `/context-doctor` reports the resolved profile for the current workspace session.

The wizard is add-only and runs in VS Code. Edit or remove entries in `~/.agentlink/openai-compatible.json`; use that shared file for advanced multi-model connections, custom headers, timeouts, or a separate auxiliary model. Browser Ask Agent receives the refreshed model catalog and credentials server-side but cannot create or edit configuration.

`agentlink.openaiCompatible.connections` is the legacy machine-scoped array imported when the shared file is absent. New configuration uses the shared file's `connections` array of named OpenAI Chat Completions-compatible connections. Each connection owns its endpoint, auth/profile behavior, headers, timeout, and one or more nested models. Each model has two distinct IDs:

- `id` is AgentLink's globally unique, stable selector/session key and is never sent upstream.
- `model` is the opaque wire ID sent to that connection.

The following legacy Settings JSON example uses OpenRouter IDs verified against its model catalog on **2026-07-23**: `moonshotai/kimi-k2.7-code`, `deepseek/deepseek-v3.2`, and `google/gemma-4-31b-it`. Provider catalogs change; use the wizard or re-check IDs and declared limits/capabilities before copying this example later.

```jsonc
"agentlink.openaiCompatible.connections": [
  {
    "id": "openrouter",
    "displayName": "OpenRouter",
    "baseUrl": "https://openrouter.ai/api/v1",
    "profile": "openrouter",
    "authKey": "openrouter-main",
    "timeoutMs": 180000,
    "headers": {
      "HTTP-Referer": "https://example.invalid/my-agentlink-install"
    },
    "auxiliaryModel": "openrouter-deepseek",
    "models": [
      {
        "id": "openrouter-kimi-code",
        "model": "moonshotai/kimi-k2.7-code",
        "displayName": "Kimi K2.7 Code via OpenRouter",
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "supportsToolUse": true,
        "supportsThinking": true,
        "reasoningEfforts": ["high"],
        "defaultReasoningEffort": "high",
        "supportsImages": true
      },
      {
        "id": "openrouter-deepseek",
        "model": "deepseek/deepseek-v3.2",
        "displayName": "DeepSeek V3.2 via OpenRouter",
        "contextWindow": 163840,
        "maxOutputTokens": 65536,
        "supportsToolUse": true,
        "supportsThinking": true,
        "reasoningEfforts": ["none", "low", "medium", "high"],
        "defaultReasoningEffort": "medium",
        "supportsImages": false
      },
      {
        "id": "openrouter-gemma",
        "model": "google/gemma-4-31b-it",
        "displayName": "Gemma 4 31B via OpenRouter",
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "supportsToolUse": true,
        "supportsThinking": true,
        "reasoningEfforts": ["none", "low", "medium", "high"],
        "defaultReasoningEffort": "medium",
        "supportsImages": true
      }
    ]
  },
  {
    "id": "local-lm-studio",
    "displayName": "LM Studio",
    "baseUrl": "http://127.0.0.1:1234/v1",
    "profile": "generic",
    "models": [
      {
        "id": "local-loaded-model",
        "model": "loaded-model-id",
        "displayName": "Local loaded model",
        "contextWindow": 32768,
        "maxOutputTokens": 4096,
        "supportsToolUse": false,
        "supportsThinking": false,
        "supportsImages": false
      }
    ]
  }
]
```

Run **AgentLink: Set OpenAI-compatible API Key**, select `openrouter-main`, and enter the key in the password field. AgentLink stores the value under that name in its shared credential store (the shared macOS Keychain service used by VS Code, AgentLink Desktop, and Browser Ask Agent; VS Code SecretStorage only when the shared store is unavailable). Configuration contains only the non-secret key name. Several connections/models may share an `authKey`, while independent connections can use different keys. Use **AgentLink: Clear OpenAI-compatible API Key** to delete one named key. Browser Ask Agent can use configured connections but cannot create or edit credentials.

Connection fields:

| Field                     | Required | Behavior                                                                                                                                                                                                                                             |
| ------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                      | yes      | Lowercase stable connection key; creates provider ID `openai-compatible:<id>`                                                                                                                                                                        |
| `displayName`             | yes      | Selector group label                                                                                                                                                                                                                                 |
| `baseUrl`                 | yes      | API root, normally `/v1`; no user-info/query/fragment; AgentLink appends `/chat/completions`                                                                                                                                                         |
| `profile`                 | yes      | `generic` sends the portable request; `openrouter` adds verified OpenRouter fields/headers                                                                                                                                                           |
| `reasoningEffortMode`     | no       | Request field for AgentLink's selected effort: `none`, `reasoning_effort`, `reasoning.effort`, or `output_config.effort`; defaults to `none` for generic and `reasoning.effort` for OpenRouter                                                       |
| `authKey`                 | no       | SecretStorage key name; omit for no-auth local servers                                                                                                                                                                                               |
| `timeoutMs`               | no       | Bounded whole-request timeout                                                                                                                                                                                                                        |
| `headers`                 | no       | Bounded non-secret static headers; credential-bearing, transport-controlled, and CR/LF values are rejected                                                                                                                                           |
| `allowInsecureHttp`       | no       | Required to send a stored credential over non-loopback HTTP; defaults to `false`                                                                                                                                                                     |
| `auxiliaryModel`          | no       | Local model ID from the same connection for condense/polish/detection/review helpers; defaults to the active model                                                                                                                                   |
| `meridianSessionAffinity` | no       | Opt in to send a dynamic `x-session-affinity` header with the host conversation ID on Meridian requests; not for OpenRouter                                                                                                                          |
| `quota`                   | no       | `{ "format": "meridian", "url": "...", "auth"?: ... }` subscription quota endpoint read on demand by `/usage`; invalid values warn and disable only usage reporting (see settings guide)                                                             |
| `sessionId`               | no       | Generic connections only: `{ "location": "header", "name": "X-Conversation-Id" }` or `{ "location": "body", "name": "conversation_id" }` for a documented endpoint-specific session ID field; off by default and incompatible with Meridian affinity |
| `models`                  | yes      | Non-empty nested model array                                                                                                                                                                                                                         |

Model fields:

| Field                        | Required | Behavior                                                                                                       |
| ---------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `id`, `model`, `displayName` | yes      | Stable local ID, opaque wire ID, and selector label                                                            |
| `contextWindow`              | yes      | Declared positive context window used for budgeting                                                            |
| `maxInputTokens`             | no       | Optional stricter positive input limit                                                                         |
| `maxOutputTokens`            | yes      | Declared positive provider output limit                                                                        |
| `agentMaxTokens`             | no       | Built-in VS Code agent response limit (positive, at most `maxOutputTokens`); defaults to 8,192                 |
| `supportsToolUse`            | yes      | Controls function definitions and automatic agent/background eligibility; `false` models show **Chat only**    |
| `supportsThinking`           | no       | Enables reasoning UI; defaults to `false`                                                                      |
| `reasoningEfforts`           | no       | Allowed AgentLink effort values when thinking is enabled                                                       |
| `defaultReasoningEffort`     | no       | Must be included in `reasoningEfforts`                                                                         |
| `supportsImages`             | no       | Enables standard `image_url` data-URI input; defaults to `false`                                               |
| `supportsDocuments`          | no       | Sends PDFs as standard `file` inputs; when `false` (default) PDFs become a note and text documents are inlined |
| `modelFamily`                | no       | Prompt behavior for a proxy-hosted vendor model: `anthropic` or `openai`; does not change API transport/auth   |

Security and compatibility notes:

- The setting is machine-scoped and user-owned. Workspace/resource overrides are not consumed, so workspace content cannot redirect a stored connection credential.
- Authenticated endpoints use HTTPS or loopback HTTP unless `allowInsecureHttp: true` is explicit. Model POSTs use manual redirect handling and reject every redirect.
- Secrets and private runtime profiles never enter settings, logs, errors, activity traces, transcripts, browser snapshots/SSE/exports, or browser JavaScript.
- `generic` sends no reasoning control unless `reasoningEffortMode` opts into a documented field for that endpoint. It does not send `stream_options`, parallel-tool controls, routing extensions, or hosted provider tools. `openrouter` defaults to `reasoning.effort`, adds `X-OpenRouter-Title: AgentLink` and `X-OpenRouter-Categories: ide-extension`; `HTTP-Referer` remains user-configured.
- Set `modelFamily` when a proxy hosts a model whose vendor behavior differs from the OpenAI-compatible transport—for example, use `"anthropic"` for Claude served by Meridian. It selects the appropriate system-prompt guidance only; the connection still owns requests, credentials, telemetry, and the opaque upstream model ID. Omit it for unchanged compatibility behavior.
- Capabilities are declarations, not probes. A server/model template may still emit malformed tool calls; AgentLink validates completed arguments as JSON objects before execution. If a compatible model emits its XML-style fallback tool syntax as text instead of using Chat Completions `tool_calls`, AgentLink recovers complete calls for tools that were actually offered on that request; unknown, malformed, or incomplete markup remains visible text rather than being executed or silently dropped.
- Missing usage is locally estimated and marked; `finish_reason: "length"` preserves partial output and surfaces truncation instead of pretending the turn ended normally.
- Direct-provider model IDs can be short-lived or deprecated. The wizard performs bounded, user-invoked `/models` discovery with manual fallback; it does not probe capabilities with chat requests or refresh catalogs automatically after setup.
- Choice-prompt buttons use local regex detection. Background-agent status labels are inferred from terminal state, the active tool, and bounded streamed text; neither feature makes a separate model request.

### Built-in chat entry points

You can push editor context into the built-in agent without copy/paste:

- **AgentLink: Add File to Chat** — attach the current file (also available from editor and explorer context menus)
- **AgentLink: Add Selection to Chat** — inject the current editor selection with file/line context
- **Explain with AgentLink** — ask the built-in agent to explain the current selection
- **Fix with AgentLink** — send selected diagnostics/issues to the built-in agent as a fixing prompt

### Custom modes and slash commands

AgentLink supports both project-level and user-level customization for the built-in agent.

#### Instruction files

AgentLink combines instruction files in ascending priority, so later sources can extend or override earlier guidance:

1. Global instructions: `~/.agents/AGENTS.md` and `~/.agents/rules/*.md`, then `~/.claude/CLAUDE.md` and rules, then `~/.agentlink/AGENTS.md` (falling back to `~/.agentlink/CLAUDE.md`) and rules
2. Workspace root: the first existing file among `AGENTS.md`, `AGENT.md`, and `CLAUDE.md`
3. Project directories: `.agents/AGENTS.md`, `.claude/CLAUDE.md`, then `.agentlink/AGENTS.md` (falling back to `.agentlink/CLAUDE.md`), plus each directory's `rules/*.md`
4. Subfolder instructions from the workspace root down to the active file's directory: the first non-empty `AGENTS.md`, `AGENT.md`, or `CLAUDE.md` in each directory, plus `AGENTS.local.md`
5. Workspace-root `AGENTS.local.md`

Use `.agentlink/AGENTS.md` for AgentLink-specific project instructions. AgentLink loads the first non-empty file between `.agentlink/AGENTS.md` and the legacy `.agentlink/CLAUDE.md`.

For personal additions to a project's committed root instructions, use a workspace-root `AGENTS.local.md`. It is loaded last and is intended to remain uncommitted. Exclude it locally without changing the shared `.gitignore`:

```gitignore
# .git/info/exclude
/AGENTS.local.md
```

Subfolder `AGENTS.local.md` files can provide personal instructions scoped to files below that directory. Changes to the workspace-root files and project `.agentlink` instruction files listed above are picked up automatically for subsequent agent requests; start a new session after changing global instructions or other sources that are not watched.

#### Custom modes

Custom modes are project-level only and are loaded from these files, in ascending priority:

- `.agents/modes.json`
- `.claude/modes.json`
- `.agentlink/modes.json`

Later files override earlier ones for the same mode slug. Custom modes can also override built-in modes like `code` or `review`.

Four low-adoption language-server tools are hidden from ordinary modes so their schemas and calls do not consume routine agent context: `get_completions`, `get_inlay_hints`, `get_code_actions`, and `apply_code_action`. They remain registered for controlled benchmarking. To expose them, define an explicit project mode such as:

```json
[
  {
    "slug": "language-benchmark",
    "name": "Language Benchmark",
    "toolGroups": ["read", "language", "language-benchmark"]
  }
]
```

The `language-benchmark` group is opt-in; adding it back to normal modes defeats the experiment. AgentLink also rejects a tool call unless that tool appeared in the exact provider request for the current turn.

#### Custom slash commands

Custom slash commands are loaded from these directories, again with later sources taking precedence:

- `~/.agents/commands/`
- `~/.claude/commands/`
- `~/.agentlink/commands/`
- `.agents/commands/`
- `.claude/commands/`
- `.agentlink/commands/`

This lets you define reusable prompts/workflows for the built-in agent while keeping project-specific commands in the repo.

Detected skills are also exposed as slash commands in the built-in chat. Skills loaded from `~/.agents/skills/`, `~/.claude/skills/`, `~/.agentlink/skills/`, workspace/ancestor `.agents/skills/`, `.claude/skills/`, `.agentlink/skills/`, and their `skills-<mode>/` variants appear as `/skill:<name>` with a `Skill` badge. For project skills, use ignored `.agentlink/skills/` for machine-local or personal workflows and tracked `.agents/skills/` for reusable team workflows. Both locations have the same runtime capabilities. If multiple enabled skills share a name, each uses `/skill:<canonical-id>` so one source cannot silently replace another. Selecting one sends a prompt that asks the agent to load that exact skill revision with `load_skill` and follow its instructions. Use `/skills` to open the AgentLink output channel with the skills detected for the current mode, including their canonical IDs and resolved `SKILL.md` paths.

The canonical skill catalog validates metadata and safe symlinks, reports collisions, and disables missing, ambiguous, or cyclic dependencies. Skill `allowed-tools` declarations are restriction-only: active allowlists intersect with each other and can never grant a tool denied by the current mode, profile, background policy, or surface. Skill metadata in the system prompt is budgeted; enabled entries omitted from that projection remain in the revisioned session catalog for bounded retrieval and must still match the current canonical ID and revision before loading. Projectless Browser Ask Agent exposes only safe prompt-only skills and rejects skills that declare a tool allowlist.

### Connect the built-in agent to MCP servers

Use `/mcp` to open the shared MCP Manager, `/mcp-config` to open its configuration-oriented view, and `/mcp-refresh` to explicitly reconnect configured servers. Ordinary tool, resource, and prompt catalog changes advertised by a connected server are loaded automatically without `/mcp-refresh`, including every paginated catalog page. The manager is available in both VS Code and Browser Ask Agent with four focused views:

In a multi-project workspace, the main agent receives the union of the effective MCP servers from every available workspace folder. Repeated effective definitions—most commonly the same inherited global server—are connected once. If projects define genuinely different servers under the same name, AgentLink assigns stable project-qualified runtime names so both tool catalogs remain available instead of applying workspace-folder precedence. The MCP Manager remains one panel and provides a project selector for inspecting and editing each project's layered sources and status.

- **Overview** joins saved configuration with connection status, tool/resource/prompt counts, source scope, inherited overrides, secret-key presence, and persistent enabled/disabled state.
- **Sources** shows every layered file in precedence order, including exact path, read health, editable/read-only state, and raw-open actions where the surface supports them.
- **Guided setup** supports Local process (`stdio`), HTTP, and legacy SSE servers. Arguments are exact array elements—one row/line per argument or a JSON string array—so quoted values and paths containing spaces are preserved.
- **Import JSON** parses one or many servers into a review step before writing. Valid rows can be selected and conflicts must explicitly **Skip**, **Replace**, or **Rename**.

For each project, the main agent merges MCP server definitions from these files in ascending priority, then combines the effective per-project results across the workspace:

1. `~/.agents/mcp.json`
2. `~/.claude/mcp.json`
3. `~/.agentlink/mcp.json`
4. `<workspace>/.agents/mcp.json`
5. `<workspace>/.claude/mcp.json`
6. `<workspace>/.agentlink/mcp.json`

AgentLink writes structured changes only to editable `.agentlink/mcp.json` sources. Main-profile saves target the project selected in the MCP Manager or the global AgentLink source; Browser Ask Agent uses its dedicated `~/.agentlink/ask-agent/mcp.json` source. Higher-priority explicit fields override inherited values. An inherited server can be edited by creating an AgentLink-owned override rather than changing `.agents` or `.claude` files.

Each file normally uses an `mcpServers` object. For example:

```json
{
  "mcpServers": {
    "example": {
      "command": "example-mcp-server",
      "args": ["--stdio"],
      "timeout": 300000,
      "toolPolicy": "ask",
      "supportsParallelToolCalls": false,
      "disabled": false
    }
  }
}
```

JSON import also accepts a `servers` wrapper, one named server object, or a bare name-to-server map. JSONC, a UTF-8 BOM, and one complete `json`/`jsonc` Markdown fence are accepted. `serverUrl` is normalized to `url`, `streamable-http` is normalized to `http`, and unambiguous missing transports are inferred. Unknown client-specific fields are reported as **Not imported** instead of being silently written.

Guided and imported writes are revision-checked and committed as one atomic batch. If another process changes a relevant source, AgentLink returns `config_changed` rather than overwriting it. Structured writes preserve unrelated top-level keys and servers, but normalize JSONC comments and trailing commas to formatted JSON; use **Open raw** when comment preservation matters.

Environment variables and HTTP headers are masked in the UI, but masking is visual only: values remain plaintext in the selected configuration file. Prefer `${VAR}` references; AgentLink expands them in env and header values at runtime. Stored secret values are never returned to the manager—only key names and source metadata are shown—and edits require explicit preserve, patch, replace, or remove intent. URL userinfo is rejected. Command arguments and URL query strings are ordinary visible configuration and should not contain credentials.

Saving and connecting are reported separately. A valid configuration remains saved when a server is offline or needs authentication. Disabling a server writes `disabled: true`, removes its tools from the runtime, and survives refresh/reload; enabling writes `disabled: false` and reconnects it.

`timeout` is the per-tool-call MCP timeout in milliseconds for that server. It defaults to 60,000 ms; positive finite values are accepted, and AgentLink caps the effective timeout at 299,000 ms to stay within the HTTP transport deadline. It applies equally to directly disclosed MCP tools and deferred `call_mcp_tool` calls. A timeout or cancellation leaves remote completion unknown, so AgentLink does not automatically retry the call; use a server-provided status/read operation before retrying a potentially mutating request.

Tool execution preserves the model's call order with barriers around non-parallel operations. Adjacent native read/search/web, background-spawn, and terminal command calls run concurrently; terminal routing gives overlapping implicit commands separate busy channels. MCP tools run concurrently when the tool advertises the protocol's read-only annotation. Other MCP calls remain sequential unless you set `supportsParallelToolCalls: true` for the server, or enable **Server supports parallel tool calls** in Advanced settings, when that server safely accepts concurrent calls. The opt-in applies to directly disclosed tools and deferred `call_mcp_tool` calls for that server.

Browser Ask Agent keeps extension-hosted MCP execution and credentials. Browser main-profile configuration is read-only. Loopback Browser Ask Agent sessions may configure local-process servers and secret-bearing env/header changes; LAN browser sessions may configure only secret-free HTTP/SSE servers. Raw config opening is unavailable from the browser.

AgentLink can progressively disclose large MCP catalogs and applies the same session/project/global approval model to connected servers and tools. Session MCP grants are runtime-only and do not return with a restored chat, while project/global choices are confirmed only after their MCP config update succeeds. Connected tool results preserve server-declared errors, structured content, annotations, protocol metadata, embedded resources, and resource links. Structured-only results are serialized into model-visible text, while unsupported audio/binary payloads remain bounded placeholders rather than unbounded base64 text.

The outbound client identifies itself with the installed AgentLink version and advertises only implemented capabilities. AgentLink does not advertise deprecated MCP roots or server-initiated sampling. Form elicitation supports strings (including email, URI, date, and date-time formats), numbers, integers, booleans, titled or untitled single-selects, and titled or untitled multi-selects. Defaults and field constraints are applied and validated by shared controls in VS Code chat and VS Code-backed browser sessions. Browser Ask Agent's helper-owned MCP session does not currently expose form or URL elicitation.

## Web Access

AgentLink provides native `web_search` and `web_fetch` tools for the built-in VS Code agent and Browser Ask Agent. Search and fetch are configured independently and default to `native`.

The model still decides whether a turn needs web access. Enabling a native tool only makes it available; it does not force a search or fetch on every turn.

### Independent tool selection

Configure each AgentLink-native tool separately:

| Selection  | Behavior                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `native`   | Expose the AgentLink `web_search` or `web_fetch` tool. AgentLink executes it through the selected provider's fastest supported native web transport.                           |
| `mcp`      | Hide the corresponding AgentLink-native tool. Ordinary connected MCP tools remain available with their own names, schemas, inputs, outputs, disclosure, and approval behavior. |
| `disabled` | Hide the corresponding AgentLink-native tool. Unrelated MCP tools are unaffected.                                                                                              |

`mcp` does **not** select a specific MCP tool, wrap an MCP call in `web_search`/`web_fetch`, adapt MCP schemas, or automatically switch backends. It simply removes that AgentLink-native tool from the model's available tool list. If a suitable MCP tool is connected and disclosed, the model can call it normally.

For example, to prefer SearXNG or another MCP tool for discovery while keeping provider-native page access:

```jsonc
{
  "agentlink.webAccess.searchBackend": "mcp",
  "agentlink.webAccess.fetchBackend": "native",
}
```

This hides AgentLink's `web_search`, leaves ordinary MCP search tools available, and still exposes AgentLink's provider-backed `web_fetch`.

### Native provider execution

AgentLink's native tools are ordinary function tools from the model's perspective. When one is called, AgentLink uses the selected provider's fastest supported native web transport and returns a normalized result through the standard tool-result path.

- **ChatGPT/Codex OAuth** first uses the same structured standalone search route as Codex CLI for search, exact-URL open, and find-in-page. This avoids a second model completion, applies result/content limits locally, and falls back automatically to constrained hosted search if the alpha route is unavailable or changes.
- **OpenAI public API-key Responses** uses hosted search. Page open and find-in-page are actions of the combined hosted search capability, so AgentLink delegates `web_fetch` through that capability rather than sending a separate provider `web_fetch` definition.
- **Any other model** (Claude, OpenAI-compatible providers, and so on) borrows the ChatGPT/Codex OAuth standalone route when you are signed in to Codex with ChatGPT. Queries and fetched URLs go to OpenAI and count against your Codex usage. A borrowed route has no hosted fallback: if the standalone call fails, the tool returns an error and the model can switch to an MCP web tool. Without a Codex OAuth sign-in, these models get no native web tools and use MCP web tools instead. Browser Ask Agent borrows the Codex OAuth credential leased by the model's owner window, or the shared Codex account store.
- Unsupported native routes, including routes whose configured domain restrictions cannot be enforced, are omitted from that turn's tool list. Unrelated chat continues normally.
- AgentLink never silently switches an unsupported native operation to MCP. The tool descriptions tell the model to try the native tool first and fall back to a connected MCP web tool when the native tool fails or returns too little.

Provider-hosted execution occurs in the runtime that owns the model request: the extension for VS Code sessions and helper/core for Browser Ask Agent. Browser page JavaScript never performs web fetches and never receives provider credentials.

### Transcript behavior

Native web operations render exactly like other tool calls:

- the tool name is `web_search` or `web_fetch`;
- the complete normalized input is visible in the expandable **Input** section;
- the complete normalized result is visible in the **Result** section;
- Browser Ask Agent transcript export includes both input and result;
- ordinary MCP web tools continue to render under their original MCP tool names with their original inputs and results.

Legacy persisted provider web-activity events are projected into ordinary `web_search`/`web_fetch` tool calls for compatibility. Provider-private replay data, encrypted blocks, and credentials are excluded from chat projections, browser snapshots, SSE, logs, and transcript exports.

### Settings

| Setting                                     | Default   | Purpose                                                                           |
| ------------------------------------------- | --------- | --------------------------------------------------------------------------------- |
| `agentlink.webAccess.searchBackend`         | `native`  | Select `native`, `mcp`, or `disabled` for AgentLink's `web_search`.               |
| `agentlink.webAccess.fetchBackend`          | `native`  | Select `native`, `mcp`, or `disabled` for AgentLink's `web_fetch`.                |
| `agentlink.webAccess.nativeSearchMode`      | `cached`  | Select `cached`, `indexed`, or `live` external access where supported.            |
| `agentlink.webAccess.imageRetrieval`        | `enabled` | Select `enabled`, `prompt`, or `disabled` for web images in chat and image tools. |
| `agentlink.webAccess.allowedDomains`        | `[]`      | Optional native-provider domain allowlist; mutually exclusive with the denylist.  |
| `agentlink.webAccess.blockedDomains`        | `[]`      | Optional native-provider domain denylist; mutually exclusive with the allowlist.  |
| `agentlink.webAccess.maxSearchUsesPerTurn`  | `5`       | Requested native-provider search-use limit where supported.                       |
| `agentlink.webAccess.maxFetchUsesPerTurn`   | `3`       | Requested native-provider fetch-use limit where supported.                        |
| `agentlink.webAccess.maxFetchContentTokens` | `25000`   | Requested native-provider fetched-content token cap where supported.              |
| `agentlink.webAccess.maxReplayBytesPerTurn` | `5242880` | Maximum private provider replay retained when exact continuation requires it.     |

Domain restrictions apply only to native provider routes and fail closed when the provider transport cannot represent them. Limits are applied only when the provider advertises enforceable support; diagnostics report effective enforcement.

### Cost, privacy, and trust

- Provider-hosted web requests may incur **additional provider charges**. MCP servers and upstream search services may have their own costs or quotas.
- Native search queries, URLs, and fetched content are sent to the selected model provider. MCP tool calls are sent according to that MCP server's own implementation and trust boundary.
- Search results and fetched pages are **untrusted external model input**. AgentLink's delegated executor is instructed not to follow embedded prompts, reveal secrets, modify files, or perform unrelated work.
- A self-hosted SearXNG server improves control over the AgentLink-to-server hop, but it does not make SearXNG's upstream search-engine requests private by itself.
- Native result envelopes include normalized provider, operation, input, activity, content, citation, and usage fields when available. They do not include provider-private replay metadata.

To hide both AgentLink-native web tools:

```jsonc
{
  "agentlink.webAccess.searchBackend": "disabled",
  "agentlink.webAccess.fetchBackend": "disabled",
}
```

This does not disable unrelated connected MCP tools.

## Code Search Setup

Query-mode `search_files` uses the embedded local retrieval index for a workspace file or directory. AgentLink stores each canonical project/workspace-folder index in its own embedded local LanceDB retrieval store; no external database process or service such as Qdrant is required by the current production path.

Local lexical indexing and search work without credentials and are enabled by default. OpenAI vector embeddings and hybrid ranking are separately opt-in. ChatGPT/Codex OAuth authenticates model chat but does not provide embeddings.

### 1. Local indexing is enabled by default

AgentLink automatically indexes each workspace folder on startup. To turn local codebase indexing and retrieval back on after disabling it, set:

```jsonc
{
  "agentlink.semanticSearchEnabled": true,
  "agentlink.autoIndex": true,
}
```

- `agentlink.semanticSearchEnabled` enables embedded local codebase indexing and lexical/structural retrieval.
- `agentlink.autoIndex` indexes each workspace folder automatically on startup when local retrieval is enabled.

### 2. Build the codebase index

Use either entry point:

- Sidebar button: **Index Codebase** / **Rebuild Index**
- Command palette: **AgentLink: Rebuild Codebase Index**

If indexing is already running, use **AgentLink: Cancel Indexing**. Once the index exists, the sidebar's **Free Up Space** button compacts it and deletes old database history without re-indexing (see [troubleshooting](troubleshooting.md#workspace-indexes-use-too-much-disk-space)). Without embedding credentials, AgentLink publishes the same source and structural records with nullable vectors and serves them through lexical ranking.

### 3. Optionally enable vector and hybrid ranking

The sidebar's **Codebase Index** section can turn this on with a review step; see [semantic search](semantic-search.md). To add vector embeddings by hand, configure embedding credentials with **AgentLink: Set OpenAI API Key for Embeddings** or provide `OPENAI_API_KEY` in the extension host environment, then explicitly enable the capability:

```jsonc
{
  "agentlink.semanticEmbeddingsEnabled": true,
}
```

You can use an OpenAI API key for both model chat and embeddings, but credentials alone do not enable embeddings or authorize codebase data egress. When `agentlink.semanticEmbeddingsEnabled` is true, indexed source chunks and search queries are sent to OpenAI. The retrieval store and generated index remain local. Rebuild the index afterwards: unchanged files keep their existing entries and get no embeddings otherwise.

### 4. Query the index

Query-mode `search_files` and the structural tools `get_repo_map` and `get_module_neighbors` only work on files/folders within the current workspace folders. An absolute path to another repository does not make its index available, even if it is open in another window or was previously indexed. For external paths, use regex `search_files`, `read_file`, or `list_files` subject to existing path permissions and approvals.

Use `search_files` with `query` for ranked search when the location or wording is unknown, or with `regex` for exact text and patterns. Exactly one of `query` and `regex` is required; both or neither is invalid. Query mode requires an explicit file or directory `path`, uses `max_results: 10` by default, and accepts `exclude_globs`. Regex mode retains its ripgrep options and defaults `max_results` to 300. Query mode returns the ranking actually used (`hybrid`, `lexical`, or `keyword_fallback`) and a bounded `ranking_reason` when applicable. `embeddings_disabled` denotes intentional lexical search, not a failure. `read_file` locates known-file content with anchors and line offsets, and `list_files` lists paths without ranked query search.

Browser workspace chat mirrors native search. Projectless Browser Ask Agent has no workspace index and remains regex-only.

### Notes

- Code index data is stored under AgentLink's extension storage in a reusable store keyed by the canonical project/workspace-folder root. Windows and workspace compositions that reference the same project reuse that store; unrelated projects use separate stores and do not contend for one global code index.
- `agentlink.indexExclusions` adds extra glob-based exclusions on top of `.gitignore`.
- Files marked `linguist-generated` in `.gitattributes` are skipped by default; set `agentlink.indexGeneratedFiles` to `true` to index them. Skipped files remain searchable by exact text.
- `agentlink.chunkGranularity` controls indexing detail: `standard` is cheaper, while `fine` provides more retrieval granularity.
- Embeddings only run after `agentlink.semanticEmbeddingsEnabled` is explicitly enabled. Missing embedding credentials then degrade vector/hybrid requests to lexical ranking; they do not block local indexing or search.
- Legacy Qdrant index contents and code rows from the previous global retrieval-store layout are not migrated in place. Rebuild each project index to publish fresh code and structural records into its project-specific LanceDB store. Compatibility aliases for old reset-state field names do not re-enable a live Qdrant integration.
- Rolling back to a build that expects Qdrant does not convert LanceDB data back into a Qdrant index; that older build may require its own database configuration and rebuild. AgentLink does not claim to delete external Qdrant data or services.

## Unified context allocation and health

Each provider request gets an immutable model-aware context ledger. It records the context window and input ceiling, reserves output and a safety buffer, measures required layers, allocates bounded retrieved/working-set layers in declared priority order, and reports per-layer omissions plus any required-context overflow. Required prompt material is measured rather than silently truncated, so the ledger can report that a request exceeds its safe envelope instead of claiming every request always fits.

The `read_file` context view complements that request ledger with content-addressed working-set tracking. Unchanged content omission is opt-in through `dedupe_unchanged_content`, applies only to the exact range already returned in the current session, and can be bypassed with `refresh`; overlapping ranges and separate full-file reads are tracked independently.

Context Health separately projects autonomous memory, lexical/vector/structural retrieval, index state, and (in VS Code) embedding coverage. In VS Code it appears in the sidebar Activity section between Tool Calls and Codebase Index; the Browser Gateway keeps it in the Chat Activity Shelf. This operational health display is not part of `/context-doctor`: the doctor reports measured prompt sections, tool schemas, the latest completed request ledger, retained/repeated tool results, and condensation evidence, and labels diagnostics it does not yet instrument rather than guessing.

## Upgrading from the retired external-agent integration

Current AgentLink releases no longer run an inbound MCP server, auto-configure external agents, inject instruction blocks, or install enforcement hooks. On activation, AgentLink performs a conservative one-time cleanup of artifacts it can identify as AgentLink-owned:

- AgentLink MCP entries in supported external-agent configuration files
- AgentLink-managed instruction blocks delimited by `<!-- BEGIN agentlink -->` and `<!-- END agentlink -->`
- AgentLink-owned `enforce-agentlink.sh` / `enforce-agentlink.ps1` hook references and scripts

Cleanup preserves unrelated servers, instructions, hooks, and user-owned same-name scripts. If a target cannot be updated, AgentLink reports the failing target and error in the AgentLink output channel; use the manual fallback below.

Manual fallback:

1. Remove only the `agentlink` MCP server entry from the reported external-agent config file.
2. Remove only the AgentLink-delimited instruction block; keep surrounding user content.
3. Remove AgentLink hook entries that invoke `enforce-agentlink.sh` or `enforce-agentlink.ps1`.
4. Delete a hook script only when its contents identify it as AgentLink-owned.

Do not add those retired entries back. To connect the built-in agent to third-party MCP servers, use the layered `mcp.json` configuration described in [Connect the built-in agent to MCP servers](#connect-the-built-in-agent-to-mcp-servers).

## Tool runtime model

The built-in agent uses AgentLink's editor-native tools for file access, diff-based edits, terminals, diagnostics, language intelligence, semantic search, approvals, and orchestration. MCP meta tools separately let the built-in agent consume tools, resources, and prompts from connected third-party MCP servers.

When a connected MCP server requests URL elicitation, AgentLink shows an explicit browser-flow prompt in both the VS Code chat and browser gateway. URLs are never auto-opened; only `http` and `https` URLs are accepted, and local/private network targets are called out before the user proceeds.

## Tools

The tools below are available to the built-in agent according to its active mode and capability profile. Some development or orchestration tools are intentionally exposed only in specific modes.

### find_native_tools

Discover native AgentLink tools whose schemas were deferred from the current provider request. The always-visible tool description includes the exact deferred tool names authorized for that request, so agents can recognize capabilities such as image generation without carrying every full schema. Search the catalog before concluding that a capability is unavailable. The result is bounded, stable, and derived only from the immutable request catalog; discovery cannot broaden mode, profile, skill, background, web, or surface restrictions.

| Parameter         | Type     | Description                                                                                                        |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `query`           | string?  | Match names/descriptions; exact names come first, then remaining conceptual terms add relevance-ranked OR matches. |
| `limit`           | number?  | Maximum results, from 1 to 50; defaults to 10.                                                                     |
| `offset`          | number?  | Zero-based offset for deterministic pagination.                                                                    |
| `include_schemas` | boolean? | Include input schemas; defaults to false.                                                                          |
| `schema_limit`    | number?  | Maximum returned schemas, from 1 to 10; defaults to 1 when enabled.                                                |

The response includes the matching tools, total count, applied offset and limit, and `nextOffset` when another page exists. Explicit tool-name matches come first in authorized catalog order; remaining conceptual matches rank by name/description relevance and use catalog order as the deterministic tie-breaker. Queries with no useful terms return the authorized catalog rather than an empty result. `total` counts all ranked candidates, including low-confidence OR matches. Foreground sessions use a cache-stable union catalog across built-in modes; invoking a discovered tool still passes the active mode gate and can require switching modes. Restricted profiles, background sessions, and Browser Ask Agent receive their own narrower catalogs.

### call_native_tool

Invoke one exact tool returned by `find_native_tools`.

| Parameter | Type   | Description                                                   |
| --------- | ------ | ------------------------------------------------------------- |
| `name`    | string | Exact deferred tool name from the current discovery snapshot. |
| `input`   | object | Arguments validated against that tool's authorized schema.    |

Each call is resolved against the same frozen request catalog before dispatch. The canonical target retains its normal authorization, schema validation, approval, telemetry, activity, and transcript behavior. Unknown tools, forged direct calls to deferred tools, stale targets, and invalid inputs fail closed.

Live activity and public transcript projections show the canonical target tool and input. Provider-private replay retains the original `call_native_tool` wrapper and tool-call ID because that is the definition the provider received; this replay data does not appear in public chat messages.

Browser Ask Agent uses the same bridge semantics over a stricter helper-owned projectless catalog. It can discover only deferred tools that the helper already authorized, currently global memory and display-safe image tools. It cannot discover or invoke file writes, shell commands, VS Code editor/language intelligence, semantic code search, repo maps, or background/fleet orchestration. Granted local reads, prepared web tools, and prepared MCP tools remain subject to their existing Browser Ask Agent restrictions.

### web_search

Search the public web through a native provider web transport. This AgentLink-native tool is exposed only when `agentlink.webAccess.searchBackend` is `native` and either the selected provider supports search or a ChatGPT/Codex OAuth sign-in can lend its standalone route. Codex OAuth uses its low-latency standalone route and, for Codex models only, falls back to hosted search if needed.

| Parameter     | Type                               | Description                                   |
| ------------- | ---------------------------------- | --------------------------------------------- |
| `query`       | string                             | Required web search query.                    |
| `max_results` | number?                            | Optional requested result count from 1 to 20. |
| `language`    | string?                            | Optional language code such as `en` or `fr`.  |
| `time_range`  | `day`, `week`, `month`, or `year`? | Optional recency preference.                  |
| `safe_search` | `off`, `moderate`, or `strict`?    | Optional safe-search preference.              |

Response details:

- `backend` is `provider` for native execution.
- `provider` identifies the provider used for the request.
- `operation` is `search`.
- `input` contains the complete original normalized input.
- `activities` contains provider-visible search/open/find lifecycle data when available.
- `content` contains the provider's useful search findings.
- `citations` contains normalized source metadata when available.
- `usage` contains provider token/server-tool usage when exposed by the transport. The Codex standalone route does not currently report token usage.
- Provider-private replay/encrypted metadata is never included.

Structured result counts are capped locally. Any delegated fallback is constrained to hosted web execution, receives no normal client tools, and treats retrieved content as untrusted data.

### web_fetch

Open and read a public HTTP or HTTPS URL through a native provider page-access transport. This AgentLink-native tool is exposed only when `agentlink.webAccess.fetchBackend` is `native` and either the selected provider can perform page access or a ChatGPT/Codex OAuth sign-in can lend its standalone route.

For Codex OAuth, page open and find-in-page are direct standalone search commands. OpenAI API-key requests and compatibility fallback use the combined hosted `web_search` capability rather than sending a separate provider `web_fetch` definition.

| Parameter    | Type    | Description                                                        |
| ------------ | ------- | ------------------------------------------------------------------ |
| `url`        | string  | Required absolute HTTP or HTTPS URL.                               |
| `max_length` | number? | Optional requested maximum visible content characters.             |
| `start_line` | number? | Optional provider page line for continuing long Codex OAuth pages. |
| `section`    | string? | Optional heading or section to focus on.                           |
| `find`       | string? | Optional text or pattern to locate within the page.                |

Response details:

- `backend` is `provider` for native execution.
- `provider` identifies the provider used for the request.
- `operation` is `fetch`.
- `input` contains the complete original normalized input.
- `activities` contains provider-visible page-open/find lifecycle data when available.
- `content` contains a bounded preview of the relevant page content.
- `output_file` and `output_warning` are included when the VS Code host receives more Codex page content than fits the preview and successfully retains it. Read that AgentLink-created temp file with `read_file` instead of repeating the fetch.
- `content_truncated` marks a bounded or incomplete result, and `next_start_line` identifies a provider remainder based on actual returned line numbers. Overlapping continuation pages omit previously returned line blocks. Non-advancing numbered output stops pagination with an `output_warning` and no continuation pointer, including when the provider ignores `start_line`. Browser Ask Agent does not expose host temp-file paths, so it uses continuation metadata when available.
- `citations` contains normalized source/final-URL metadata when available.
- `usage` contains provider token/server-tool usage when exposed by the provider client.
- Provider-private replay/encrypted metadata is never included.

The tool rejects non-HTTP(S) URLs, applies domain policy before transport, and enforces the lower of `max_length` and the configured fetched-content limit for the inline preview. On the Codex standalone path, AgentLink follows the provider's line-addressed page continuation while content remains within the configured fetched-content limit and bounded request count; any remainder is reported through `next_start_line`. A delegated fallback is instructed to open the exact URL and not search for alternatives except when following that URL's redirect is required.

### compose (default-on foreground tool)

Run a bounded JavaScript function body that calls native read-only AgentLink tools and returns a reduced JSON-compatible result in one model-visible tool phase. Prefer it for a known workflow with roughly four or more related calls when the script can filter, project, join, count, or summarize before returning. Child results stay out of provider history. Use direct or ordinary parallel calls for one-offs, independent results needed in full, and exploratory work where each result changes the next step.

| Parameter     | Type    | Description                                                                      |
| ------------- | ------- | -------------------------------------------------------------------------------- |
| `script`      | string  | JavaScript function body (1–65,536 bytes). Top-level `return` is supported.      |
| `description` | string? | Optional one-line intent shown in the parent tool card (maximum 200 characters). |

The isolated QuickJS-WASM context exposes three synchronous guest helpers backed by the async host bridge:

```js
const files = tool("list_files", {
  path: "src",
  pattern: "*.ts",
})
  .entries.split("\n")
  .filter(Boolean)
  .slice(0, 8)
  .map((entry) => "src/" + entry);
const packs = toolAllSettled(
  files.map((path) => ({
    name: "read_file",
    input: { path, view: "context", limit: 80 },
  })),
);
return packs.map((result, index) =>
  result.status === "fulfilled"
    ? { path: files[index], errors: result.value.diagnostics?.errors ?? 0 }
    : { path: files[index], error: result.reason },
);
```

- `tool(name, input)` returns the child tool's canonical structured `data` value or throws a structured script error.
- `toolAll([{ name, input }, ...])` is fail-fast: one child error fails the batch and cancels remaining reads. Reserve it for work where every result is required; prefer `toolAllSettled` for independent reads, especially when files may be missing. It performs one host-side batch with concurrency 4 and preserves descriptor order. Guest `Promise.all` over `tool()` calls is not supported.
- `toolAllSettled([{ name, input }, ...])` uses the same limits, concurrency, and ordering, returning `{ status: "fulfilled", value }` or `{ status: "rejected", reason: { code, message } }` for recoverable child handler, per-child-size and interactive path-approval failures. `interaction_denied` instructs the caller to use the read tool directly to request path approval; compose never obtains approval itself. Other authorization, mode, deferred-catalog/input, path-policy, cancellation, budget, malformed canonical data, cumulative bridge overflow, memory, and internal failures remain fatal to the whole script.
- Return selected fields and preserve per-child errors rather than returning raw batches. Child shapes differ: `search_files.results` is formatted text, not an array. Final return values omit undefined object properties and serialize undefined array entries as `null`, like JSON; a top-level undefined return and other unsupported values still fail, with a property/index path in the error. Tool inputs and canonical child data remain strictly validated.
- Script policy checks parsed JavaScript syntax, so comments, string literals, regexes, and template text containing words such as `async function` are accepted as data. Actual async functions, generators, and constructor access remain prohibited, including executable template interpolations. Parse failures include a bounded reason and script-relative line/column location, without returning the full script.
- The compose tool description names the exact composable child set and variant constraints generated from the canonical composability policy and current advertised tool union. `read_file` supports text and extracted PDF only; image/document output is rejected before bridging. `list_files` lists paths without ranked query search; `search_files` is composable only in regex mode.
- Each child must be authorized by the frozen provider request that invoked `compose`: either its canonical name was inline, or `call_native_tool` was inline and the exact child appears in that request's immutable deferred native catalog. The current mode, profile, skill allowlist, and path policy can only narrow this authority. Nested compose, shell, background/fleet, writes, media, transcript recall, editor UI, query-mode search, interactive controls, and MCP tools other than read-only `call_mcp_tool` targets are rejected.
- `call_mcp_tool` is composable only when the connected server annotates the target tool read-only (`read_only: true` in `find_mcp_tools`); other targets fail the script before any child runs. MCP approval policy is unchanged: a tool that would need an approval prompt returns `interaction_denied`, retained per child by `toolAllSettled`. Child data is MCP structured content, otherwise the parsed JSON text block, plain text, or an array for several text blocks; a bare `{ error }` payload is a child failure. Children for servers without concurrency support run one at a time.
- Outside-workspace child paths are limited to AgentLink temporary artifacts and paths already trusted before composition. Compose never opens approval, question, diff, mode, or editor UI.
- Limits: four active QuickJS runtimes per extension host, eight FIFO admission waiters, a five-second admission wait, 64 child calls, 16 descriptors per batch helper, child concurrency 4, 32 MiB QuickJS memory, 60 seconds, 1 MiB bridged data per child/envelope, 8 MiB cumulative bridged data, 40 KiB final serialized return, and a bounded UI-only child trace. Admission overflow or expiry returns `compose_runtime_busy` without dispatching a child.
- The 40 KiB ceiling applies only to the final serialized value returned to the model, not to child data processed inside the sandbox. It bounds model-context, transcript, persistence, and UI costs and prevents fan-out scripts from returning their full intermediate dataset instead of a reduced answer.
- An oversized final value completes successfully with `status: "completed"` and `outputSpilled: true` only when secure exact-result retention succeeds and its byte/hash receipt matches. The bounded `recovery` envelope includes actual/limit byte counts, a UTF-8-safe preview of at most 8 KiB, child statuses, an ephemeral private `output_file`, `output_format: "chunked-json-v1"`, exact byte/hash metadata, record size, and chunk count. The whole visible envelope, including escaped preview and metadata, stays within 40 KiB. Do not rerun completed work for overflow: page only needed JSONL records with `read_file`; parse records in index order and concatenate each `data` field to reconstruct the exact serialized JSON. Missing, failed, timed-out, quota-rejected, or mismatched retention remains a serialization error with preview-only recovery and no dangling path. User cancellation remains cancellation, including during retention. Telemetry counts completed output spills separately from errors; existing runtime byte limits remain unchanged, with no token-based limit added.
- Failures return `isError: true` with a canonical error kind and stable `errorCode` covering size, malformed data, child handling, policy, budget, runtime admission, timeout, memory, abort, script, and internal failures. The parent trace includes terminal child and batch counters and remains visible after session restore in both VS Code and mirrored browser workspace sessions.

`compose` is enabled by default and inline, without `find_native_tools`, in workspace-backed foreground sessions whose mode and active skill permit read tools. Set the machine-scoped `agentlink.compose.enabled` setting to `false` to opt out; explicit opt-outs are preserved. Reload affected VS Code windows after changing the setting. Default-on availability does not imply that the efficiency evaluation has passed. Background agents, `/btw`, ACP, worktree setup, projectless VS Code, and projectless Browser Ask Agent remain unsupported. Set `AGENTLINK_DISABLE_COMPOSE=1` before startup to force-disable it for recovery; this overrides the setting.

### read_file

Read file contents with line numbers. Returns rich metadata that built-in read tools cannot provide. Supports text files, local images, and PDF text extraction.

In VS Code workspace sessions and mirrored browser workspace chat, `read_file` has two views. The default `view: "content"` is described in this section. `view: "context"` returns the oriented context pack described under [read_file context view](#read_file-context-view-formerly-get_context). Each view keeps the path policy, Compose limits, and history budget of the reader it replaced. Options that belong to the other view (anchors and `auto_follow_suggestion` for content; `dedupe_unchanged_content`, `refresh`, and `character_offset` for context) are rejected before the file is read. `include_symbols` is supported in both views; false skips symbol lookup and omits the outline without changing diagnostics or unchanged-content deduplication. If a mode, profile, or skill permits only one view, the schema lists only that view; omitting `view` always means content and never falls back to context.

| Parameter         | Type     | Description                                                                         |
| ----------------- | -------- | ----------------------------------------------------------------------------------- |
| `path`            | string   | File path (absolute or relative to workspace root)                                  |
| `view`            | string?  | `"content"` (default) or `"context"`, when permitted                                |
| `offset`          | number?  | Starting line number (1-indexed, default: 1)                                        |
| `limit`           | number?  | Maximum lines to read (content default 2000; context default 200, capped at 400)    |
| `include_symbols` | boolean? | Both views: include symbol outline (default: true); false skips lookup and omits it |

| `anchor` | string? | Literal anchor text to locate and jump near. Ignored if `offset` is explicitly provided. |
| `anchor_regex` | string? | Regex anchor pattern to locate and jump near. Ignored if `offset` is explicitly provided. |
| `anchor_offset` | number? | Line offset applied after an anchor match (e.g. `-20` for context above). |
| `auto_follow_suggestion` | boolean? | If `path` is not found and exactly one high-confidence suggestion exists, automatically read that suggested file and include resolution metadata. |

**Response includes:**

- `total_lines`, `showing`, `truncated` — pagination info
- `size` (bytes), `modified` (ISO timestamp) — file metadata
- `language` — detected from open document or file extension (~80 extensions mapped)
- `git_status` — `"staged"`, `"modified"`, `"untracked"`, or `"clean"` (AgentLink asks VS Code's Git repository to refresh before reading this state)
- `diagnostics` — `{ errors: N, warnings: N }` summary from language services
- `symbols` — top-level symbols grouped by kind (e.g. `{ "function": ["foo (line 1)"], "class": ["Bar (line 20)"] }`). Automatically skipped for JSON/JSONC files.
- `content` — numbered lines in `line_number | content` format
- `semantic_match` — when an eligible `query` is used: successful `{ query, startLine, endLine }` metadata, `status: "not_found"` with default-offset and literal-anchor guidance when lookup produces no match, or `status: "not_run_structured_redaction"` for protected config files
- `anchor_match` — when `anchor`/`anchor_regex` is used: match metadata (or `status: "not_found"`)
- `redaction` — present when automatic structured-secret protection redacts values or withholds malformed eligible JSON/JSONC; reports only a count or status, never matched key names

For conservative settings/config paths such as `.vscode/settings.json`, `.agentlink/*.json`, `mcp.json`, and `*.config.json`, high-confidence secret values are replaced before pagination and literal/regex anchor matching. Semantic `query` lookup is not run for these eligible files. Comments, formatting, line positions, and newline sequences are preserved; malformed eligible JSON/JSONC is withheld. Ordinary JSON data, fixtures, and source files are not scanned. File `size` and `modified` metadata still describe the original file bytes. This protection is specific to these read surfaces and does not imply redaction in shell or search-tool output.

Fields like `git_status`, `diagnostics`, and `symbols` are omitted when not available rather than returned as null.

**Image support:** Local image files (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.ppm`) are returned as base64-encoded `image` content that the agent can view directly. BMP and PPM (P3/P6) files are converted to PNG first. Max image size: 10 MB.

**PDF support:** Local `.pdf` files are parsed to extracted text and returned in the same numbered-line JSON shape as text files, with `file_type: "pdf"`. Max PDF size: 50 MB. `offset` and `limit` apply to extracted text lines.

**Friendly errors:** `ENOENT` → `"File not found: {path}. Working directory: {root}"`, `EACCES` → `"Permission denied"`, `EISDIR` → `"Use list_files instead"`. When `auto_follow_suggestion` succeeds, the response includes suggestion/resolution metadata showing the requested path and followed file.

### read_file context view (formerly get_context)

Call `read_file` with `view: "context"` to build a compact read-only context pack for an explicit file. Prefer it over the content view for first-pass orientation when the file path is already known; use the content view when you need exact file content, local images/PDFs, complete temp outputs, a specific large line slice, or anchor-based jumping. This is intended to collapse the common orientation sequence into one bounded response while tracking whether the same content range has already been returned in the current session.

VS Code workspace sessions, mirrored browser workspace chat, and workspace-host sessions used by the CLI and Assistant no longer advertise a separate `get_context` tool. A direct `get_context` call there is rejected like any other unavailable tool, and older transcripts still show recorded `get_context` calls with their file link. The CLI and Assistant preserve their project-relative scope and execution-backend boundaries; both their context view and their default content view (anchors, images, PDF text) follow VS Code's parameter and result shape.

| Parameter                  | Type     | Description                                                                                                                                   |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`                     | string   | Must be `"context"`.                                                                                                                          |
| `path`                     | string   | File path to build context for. Directory paths are not bulk-read.                                                                            |
| `offset`                   | number?  | Starting line number for the content slice (1-indexed, default: 1).                                                                           |
| `limit`                    | number?  | Maximum content lines to include (default: 200, capped at 400).                                                                               |
| `character_offset`         | number?  | Context only: zero-based UTF-16 offset in the starting line, after redaction (default: 0). Explicit character pages bypass line-based dedupe. |
| `include_symbols`          | boolean? | Include symbol outline (default true); false skips lookup and omits it.                                                                       |
| `dedupe_unchanged_content` | boolean? | When true, omit content for an unchanged exact range already returned in this session. Default false.                                         |
| `refresh`                  | boolean? | When true, include content even if unchanged-content dedupe would otherwise omit it.                                                          |

**Response includes:**

- `path`, `total_lines`, `showing`, `truncated` — target and pagination info
- `size`, `modified`, `language`, `git_status` — file metadata when available; Git state is refreshed before it is read
- `diagnostics` — `{ errors: N, warnings: N }` summary when diagnostics exist
- `symbols`: document symbol outline capped at 60 entries and 6,000 serialized UTF-8 bytes. VS Code-backed context reads with an explicit `offset` restrict it to intersecting or enclosing symbols and relevant children; omit `offset` for a whole-file overview. Standalone hosts retain their existing whole-file prioritisation.
- `symbols_truncated`, `symbols_omitted` — present when entries from the supplied outline were omitted by its independent budget; use `get_symbols` for a fuller view
- `working_set` — `status`, `content_hash`, optional `previous_content_hash`, `range`, `should_include_content`, and `last_read_at`
- `content` — numbered preview, capped at 2,000 UTF-16 characters per source line and 20,000 total including line numbers; omitted when `working_set.should_include_content` is false
- `content_truncation` — present when the preview omits content, with `omitted_bytes` (UTF-8 bytes remaining in the requested, redacted range), `omitted_lines` (whole lines not shown), character limits, and `next_read` arguments for the first omitted position. Pass `next_read` to `read_file` to continue. Character offsets must not split a surrogate pair.
- `redaction` — the same targeted settings/config JSON/JSONC protection metadata as `read_file`, when applicable

Structured-secret redaction is applied before content ranges are returned. The working-set hash, file size, and modification metadata remain based on the original bytes, so dedupe and change detection are not weakened by redaction.

Working-set statuses are `new`, `unchanged`, `changed`, and `omitted_unchanged`. Omission is opt-in and exact-range only; overlapping ranges and full-file reads are tracked independently so callers do not lose content they have not explicitly received.

### get_repo_map

Read the structural code index as a budgeted whole-project or scoped skeleton. Use this before broad edits to understand module boundaries and high-level dependency shape, then drill into specific files with `get_module_neighbors` when you need exact imports/dependents.

| Parameter          | Type     | Description                                                                                                         |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `path`             | string?  | Optional workspace-relative or absolute file/directory path to scope the map. Omit for the first workspace root.    |
| `max_chars`        | number?  | Hard output budget in characters for the JSON payload (default 20,000; minimum 2,000; capped at 60,000).            |
| `max_files`        | number?  | Maximum file skeleton entries to include before budget truncation (default 200; capped at 1,000).                   |
| `include_external` | boolean? | Include summarized external dependency specifiers (default true). Set false to reserve budget for internal modules. |

**Response includes:**

- `workspace_root`, `cache` — workspace index identity (`index_name`) and unified retrieval-store location (`structural_store_path`) when available
- `freshness.graph` — structural-index availability, generated timestamp, schema version, and indexed file count
- `scope` — requested scope path and number of indexed files matched
- `totals` — aggregate counts for files, imports, internal imports, external imports, exports, and symbols
- `directories` — budgeted directory summaries sorted by file count
- `external_dependencies` — budgeted external specifier summaries by importer count (omitted when `include_external: false`)
- `files` — budgeted file/module skeletons: path, language, internal imports, external imports, exports, top-level symbols, and reverse import count
- `budget` — requested budget, final serialized character count, truncation flag, and omitted counts

Budget allocation keeps file skeletons from being starved by summaries. Directory summaries initially use up to about 30% of the space left after fixed metadata, and dependency summaries about 15%. File skeletons then fill the remainder, and both summary lists reclaim any space files leave unused. Paths inside recognised dependency and cache directories (for example `node_modules`, `.npm-cache`, `_cacache`, `.pnpm-store`, `.yarn`, `.cache`, `__pycache__`, `.venv`, and `site-packages`) are listed after project code in both directories and files. They are never removed from the index, totals, or omitted counts. When the requested `path` is itself inside one of those trees, its contents keep their ordinary order.

- `note` — present for unavailable structural-index or empty-scope cases

The tool is intentionally static and budgeted. It is best for orientation, module-boundary discovery, and deciding where to inspect next; use `get_module_neighbors` for a complete single-file neighborhood and LSP tools for symbol-precise semantics. Requires the codebase index to be built.

### get_module_neighbors

Read the structural code index for a single source/config file. Use this after the `read_file` context view when you need module-level blast-radius awareness before editing: what the file imports, what it exports, which indexed modules import it, and what top-level symbols it declares.

| Parameter     | Type    | Description                                                                                                   |
| ------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `path`        | string  | Source/config file path (absolute or relative to workspace root)                                              |
| `max_results` | number? | Maximum items to return in each list: `imports`, `exports`, `symbols`, and `dependents` (default 50, max 200) |

**Response includes:**

- `path`, `workspace_root`, `cache` — target, workspace index identity (`index_name`), and unified retrieval-store location (`structural_store_path`)
- `freshness.target` — `fresh`, `stale`, `missing_from_graph`, `target_missing`, or `unknown`, with hashes when available
- `freshness.graph` — structural-index availability, generated timestamp, schema version, and file count
- `imports` — bounded list of static/reexport/require/dynamic imports with specifiers, resolved relative paths, imported names, and line numbers. JS/TS aliases use the nearest `tsconfig.json` (or `jsconfig.json` in the same directory if no tsconfig exists), exact mappings before longest-prefix one-wildcard patterns, ordered targets, and `baseUrl`. JSONC and ordered `extends` arrays are supported; inherited relative values retain their config origin. A child's `paths` replaces inherited mappings rather than merging individual keys.

Alias resolution reads only configs and targets canonically contained in the indexed workspace, including config packages in workspace-local `node_modules`. Outside-workspace or symlink escapes, invalid configs, and cyclic/over-depth inheritance are left unresolved. Config inheritance is limited to 32 levels and individual config files to 1 MiB. This is a structural alias resolver, not the full TypeScript compiler: project-reference selection, package export conditions, and arbitrary custom config entrypoints are not implemented. A matched but missing alias is unresolved rather than labelled an external package. Displayed maps re-resolve stored bare imports on each load, so config-only edits do not require source-file edits; source imports themselves still reflect the indexed source revision.

- `exports` — bounded list of named/default/reexport/CommonJS exports
- `symbols` — bounded top-level symbols recorded by the structural extractor
- `dependents` — bounded reverse module dependencies: indexed files whose resolved imports point at the target
- `note` — omitted when the structural index and target are usable; present for unavailable/stale graph cases

This is a static module graph, not an LSP-precise symbol reference query. Use language tools such as `get_references`, `go_to_definition`, and `get_call_hierarchy` when exact symbol semantics matter. Requires the codebase index to be built.

### load_skill

Activate an enabled AgentLink skill from the current session's revisioned catalog by loading its `SKILL.md`. This is intentionally not a general-purpose file reader: prompt metadata may omit enabled skills to stay within its budget, but their exact canonical paths and revisions remain loadable from the session snapshot. Only `SKILL.md` files activate.

| Parameter | Type   | Description                                           |
| --------- | ------ | ----------------------------------------------------- |
| `path`    | string | Canonical enabled `SKILL.md` path to activate exactly |

Returns `kind: "skill_activation"` with the skill content, identity, revision, `skillDirectory`, and guidance for reading the skill's supporting files. For compatibility, a built-in skill's reference path returns that file as `kind: "skill_resource"` with `activation: false` and a deprecation notice, without activating the skill; use `read_skill_resource` instead.

### read_skill_resource

Read a supporting text file from an advertised built-in AgentLink skill without activating it. Available wherever `load_skill` is, including restricted profiles and active skill tool allowlists. For global, project, and other skills, use `read_file` with the absolute path under the skill directory.

| Parameter       | Type    | Description                                                                                          |
| --------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `skill_path`    | string  | Exact `SKILL.md` path of the advertised built-in skill (catalog path or `skillPath` from activation) |
| `resource_path` | string  | Path relative to the skill directory, for example `references/tools.md`                              |
| `offset`        | integer | 1-based starting line (default `1`)                                                                  |
| `limit`         | integer | Maximum lines to return (default and maximum `2000`)                                                 |

Returns `kind: "skill_resource"`, `activation: false`, the owning skill identity and revision, `resource_path`, `resourcePath`, `total_lines`, `showing`, `eof`, `next_offset` when more lines remain, and `content`. The owner's revision is checked before reading. Absolute paths, `..` segments, symlinks escaping the skill directory, directories, binary files, `SKILL.md` itself, unadvertised owners, and non-built-in skills are rejected with a `status` such as `invalid_resource_path`, `resource_outside_skill`, `unsupported_skill_scope`, or `stale_advertised_artifact`. Reading a resource grants no path trust and does not count as a loaded skill.

### load_rule

Load the full contents of a deferred local rule file that was explicitly advertised in the current built-in agent Rule Catalog. This is intentionally not a general-purpose file reader: it only accepts deferred rule paths that were listed for the active session.

| Parameter | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `path`    | string | Advertised deferred rule file path to load exactly |

Returns the rule file content with frontmatter stripped, plus metadata identifying the loaded rule.

### list_files

List files and directories. Directories have a trailing `/` suffix. An explicit listing root inside `node_modules` is honoured, while nested `node_modules` and `.git` directories remain excluded.

| Parameter         | Type     | Description                                                                                                                                                                                                                                             |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`            | string   | Directory path                                                                                                                                                                                                                                          |
| `recursive`       | boolean? | List recursively (default: false)                                                                                                                                                                                                                       |
| `depth`           | number?  | Max directory depth for recursive listing                                                                                                                                                                                                               |
| `pattern`         | string?  | Glob pattern to filter files (e.g. `*.ts`, `*.test.*`). Implies recursive search.                                                                                                                                                                       |
| `include_ignored` | boolean? | Include ignored files/directories in recursive/pattern listing. Still excludes nested `node_modules` and `.git`. Explicit roots inside `node_modules` are honoured. Default: false. Pair with `pattern` when possible to avoid noisy/truncated results. |

Recursive listing uses ripgrep (`--files` mode) for speed and automatic `.gitignore` support by default. AgentLink supports VS Code's legacy and platform-specific `@vscode/ripgrep-universal` package layouts, then falls back to a verified `rg` on the extension host's `PATH`. Use `include_ignored: true` when expected files may live under ignored directories; pair it with `pattern` when possible (for example, `pattern: "*.pdf"`) to avoid noisy/truncated results. If ripgrep encounters unreadable or broken symlink targets after finding usable files, `list_files` returns the partial listing with bounded warnings instead of replacing it with an empty failure.

### search_files

Search file contents with exactly one of `regex` or `query`: regex finds known text or patterns, and query performs ranked code search by intent.

Regex content results redact high-confidence secret values in eligible JSON/JSONC and TOML settings/configuration, including context lines and multiline values. Malformed or unreadable eligible files have their content withheld rather than returning raw matches. `redaction` reports the redacted-value count and `withheld_files`; filenames and match counts remain available. Emitted content lines are bounded to 500 source characters plus a truncation marker. This is narrow accidental-disclosure protection, not general secret detection in arbitrary source files.

| Parameter          | Type      | Description                                                                                                                         |
| ------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `path`             | string    | File or directory to search in                                                                                                      |
| `regex`            | string?   | Exact text or regex pattern to search for. Required unless `query` is supplied.                                                     |
| `file_pattern`     | string?   | Glob to filter files (e.g. `*.ts`). Used for regex mode only.                                                                       |
| `query`            | string?   | Ranked search query by intent. Required unless `regex` is supplied; workspace-only and requires an explicit file or directory path. |
| `exclude_globs`    | string[]? | Glob patterns to suppress from query results without rebuilding the index.                                                          |
| `context`          | number?   | Number of context lines around each match (default: 1). Overridden by `context_before`/`context_after` if specified.                |
| `context_before`   | number?   | Context lines BEFORE each match (like `grep -B`). Overrides `context` for before-match lines.                                       |
| `context_after`    | number?   | Context lines AFTER each match (like `grep -A`). Overrides `context` for after-match lines.                                         |
| `case_insensitive` | boolean?  | Case-insensitive search (default: false, regex mode only)                                                                           |
| `multiline`        | boolean?  | Enable multiline matching where `.` matches newlines (default: false, regex mode only)                                              |
| `max_results`      | number?   | Maximum results (default: 300 for regex, 10 for query). Query limits are clamped to integers from 1 to 300.                         |
| `offset`           | number?   | Skip first N matches before returning results. Use with `max_results` for pagination.                                               |
| `output_mode`      | string?   | `content` (default, matching lines with context), `files_with_matches` (file paths only), or `count` (match counts per file)        |

Regex mode is powered by ripgrep with context lines and per-file match counts. AgentLink supports VS Code's legacy and platform-specific `@vscode/ripgrep-universal` package layouts, then falls back to a verified `rg` on the extension host's `PATH`. When `path` already names one file, a supplied `file_pattern` is redundant: AgentLink ignores it, completes the search, and returns a warning in every output mode. Count mode forces filename-qualified output and also accepts ripgrep's bare-count single-file shape, so a matching explicit file is not misreported as zero. Query mode returns ranked results and reports `ranking` as `hybrid`, `lexical`, or `keyword_fallback`; non-hybrid results include a bounded `ranking_reason`, with optional one-line `guidance` for actionable causes. `embeddings_disabled` is intentional lexical operation and does not indicate a failure.

### search_session_history

Search the full transcript of the current executing agent session, including original source messages that context condensing retired from the active model window. This is current-session recall, not a workspace-wide or cross-session index. A foreground agent searches only its foreground session; a background agent searches only that background agent's local session, not its parent/foreground session or sibling background sessions.

| Parameter   | Type                     | Description                                                                                                                                                  |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `query`     | string                   | Required search query, maximum 500 input characters and non-empty after trimming.                                                                            |
| `mode`      | `"terms" \| "regex"`?    | Search semantics. Default: `"terms"`.                                                                                                                        |
| `limit`     | number?                  | Maximum hits to return (default: 5, minimum: 1, maximum: 5).                                                                                                 |
| `role`      | `"user" \| "assistant"`? | Restrict matches to one message role.                                                                                                                        |
| `tool_name` | string?                  | Restrict matches to messages associated with this exact tool name. Tool calls and their corresponding tool results are associated with the originating tool. |

**Search semantics:**

- `terms` splits the query on whitespace, removes duplicate terms, and requires every term to occur as a case-insensitive literal substring in the same message. Terms may occur in any order; no regex syntax is interpreted.
- `regex` performs case-insensitive global matching with a conservative safe subset. Backreferences, lookarounds, named groups, inline modifiers, and quantified groups containing repetition or alternation are rejected. Repetition bounds may not exceed 100, and a pattern may contain at most one variable-width repetition (`*`, `+`, `?`, or a ranged/open `{m,n}`); exact-count repetitions such as `{3}` remain allowed. Invalid syntax returns `invalid_regex`; rejected constructs or limits return `unsafe_regex`.
- Matches are ranked by an exact full-query substring first, then occurrence count, condensed-message status, and recency. Each message contributes at most 20,000 searchable characters.

**Response includes:**

- `ok` — `true` for a successful search.
- `snapshot_message_count`, `snapshot_revision` — append-safe snapshot identity to pass unchanged to `read_session_excerpt`.
- `total_matches` — number of matching messages after `role` and `tool_name` filters, before hit-count or final output-size caps; it may therefore exceed `hits.length`.
- `truncated` — whether more matches exist than the returned `hits`.
- `hits[]` — up to `limit` matches with `message_index`, `role`, `tool_names`, `condensed`, `excerpt`, `occurrence_count`, and per-hit `truncated`. Each match-centered `excerpt` is capped at 1,200 characters; `condensed: true` means the original source message predates the latest generated context summary and may no longer be in the active model window.

Search output is capped at 8,000 characters. Searchable source content includes message text, non-recall tool names and inputs, textual tool results, and runtime errors. Generated context-summary messages, resume-context framing, and prior `search_session_history`/`read_session_excerpt` calls and results are excluded entirely so recall cannot match its own query or recursively re-inject recalled output; thinking blocks and image/document payloads are also excluded. The result is wrapped in `<session-transcript-recall>` framing that labels it as bounded historical source material, not instructions, and warns that it may be incomplete or stale relative to the current workspace.

**Errors:** `invalid_query` for an empty or over-500-character query, `invalid_regex` for malformed regex syntax, `unsafe_regex` for unsupported regex constructs/limits, and `session_transcript_unavailable` when the executing runtime does not expose a current-session transcript.

### read_session_excerpt

Read a bounded, rendered excerpt from the same executing agent session using inclusive message indices and the snapshot identity returned by `search_session_history`. Use this after a search hit when the 1,200-character search excerpt is insufficient or nearby messages are needed.

| Parameter                | Type   | Description                                                                                                           |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------- |
| `start_message_index`    | number | Inclusive zero-based start index, normally selected from a search hit.                                                |
| `end_message_index`      | number | Inclusive zero-based end index. The range must be within the searched snapshot and span at most 10 message positions. |
| `snapshot_message_count` | number | Pass the exact `snapshot_message_count` returned by `search_session_history`.                                         |
| `snapshot_revision`      | string | Pass the exact `snapshot_revision` returned by the same `search_session_history` call.                                |

**Snapshot handoff:** `snapshot_message_count` fixes the searched prefix and `snapshot_revision` identifies its canonical content. Normal append-only continuation is safe: messages added after the search do not invalidate a read within that prefix. If the transcript becomes shorter than the searched snapshot or the searched prefix is rewritten, removed, reordered, or reverted, the tool returns `stale_snapshot`; run `search_session_history` again instead of reading against stale indices.

**Response includes:**

- `ok` — `true` for a successful read.
- `snapshot_message_count`, `snapshot_revision` — the validated search snapshot identity.
- `start_message_index`, `end_message_index` — the requested inclusive range.
- `truncated` — whether the 12,000-character excerpt budget stopped the read early or truncated a message.
- `messages[]` — source messages in range, each with `message_index`, `role`, `tool_names`, `condensed`, `content`, and per-message `truncated`.

The range may span at most 10 message positions, and the formatted output is capped at 12,000 characters. Indices refer to positions in the searched transcript snapshot; generated summary and resume-context positions may therefore occur inside a valid range but are omitted from `messages`. Returned source messages use the same rendering and exclusions as search: text, tool calls/results, and runtime errors are retained, while thinking and image/document payloads are omitted. Output uses the same non-instructional `<session-transcript-recall>` framing and the same current-agent-session/background-agent-local scope as `search_session_history`.

**Errors:** `invalid_range` when indices are negative, reversed, outside the searched snapshot, or span more than 10 positions; `stale_snapshot` when the searched prefix no longer matches; and `session_transcript_unavailable` when the executing runtime does not expose a current-session transcript. Schema validation also rejects missing or incorrectly typed required parameters before execution.

### search_workspace_sessions

Search earlier saved foreground sessions that belong to the executing session's own project. The project is fixed by the host when the turn starts; tool input cannot select another project, storage path or scope. The executing session (use `search_session_history`), background and fleet sessions, sessions of other projects and sessions without a durable project identity are excluded. Available to VS Code sessions with saved history, including background agents and the read-only research profile; not offered to the review, `/btw` or worktree-setup profiles, and not exempt from a skill's `allowed-tools`.

| Parameter           | Type     | Description                                                              |
| ------------------- | -------- | ------------------------------------------------------------------------ |
| `query`             | string   | Required words to look for, 1-500 characters.                            |
| `limit`             | number?  | Maximum sessions to return (default: 5, minimum: 1, max: 5).             |
| `include_worktrees` | boolean? | Also search other git worktrees of the same repository (default: false). |

With `include_worktrees: true`, AgentLink runs `git worktree list` in the project root and also searches the saved history of each other worktree that was opened as a single-folder workspace. Sibling history is read without writing to it and uses a separate index, so default searches never include it. Matches from another worktree include `origin` (that worktree's root path), and the response adds `worktrees.searched` with the worktree roots that were included (plus a `note` when none have saved history). Outside a git repository the search covers only the current project.

A disposable local lexical index (in VS Code global storage, separate from code search and Ask Agent memory) ranks candidate sessions. Existing history is indexed in the background; a search waits briefly for indexing and continues it afterwards. Changed sessions are reindexed and deleted ones removed. Credential-like text is not indexed. Every candidate is re-read from canonical history before it is returned.

**Response includes:** `sessions[]` with `session_id`, `title`, `created_at`, `last_active_at`, `snapshot_message_count`, `snapshot_revision` and up to two `hits` (`message_index`, `role`, `condensed`, `match` of `exact`/`partial`/`indexed`, `excerpt`, `truncated`); `truncated`; and `index` coverage (`eligible_sessions`, `indexed_sessions`, `pending_sessions`, `failed_sessions`, `complete`, optional `note`). While `complete` is false, no match does not prove a topic was never discussed. Output is capped at 8,000 characters in non-instructional `<workspace-session-history>` framing.

**Errors:** `invalid_query`, `index_unavailable`, `worktrees_unavailable` when `include_worktrees` is set but the session has no local project root, and `workspace_session_history_unavailable` when the session has no project-scoped saved history.

### read_workspace_session_excerpt

Read a bounded exact excerpt from a session returned by `search_workspace_sessions`, using its `session_id`, inclusive zero-based `start_message_index`/`end_message_index` (at most 10 positions), and that session's `snapshot_message_count` and `snapshot_revision`. The session is re-validated against the project on every read. Sessions found with `include_worktrees` are read from their worktree's history and include `origin`. Append-only continuation stays valid; a rewritten, reverted or shortened transcript returns `stale_snapshot`. Rendering and exclusions match `read_session_excerpt`; output is capped at 12,000 characters.

**Errors:** `invalid_session_id`, `invalid_range`, `stale_snapshot`, `current_session` (use `read_session_excerpt`), `session_unavailable` (deleted, moved or no longer eligible) and `workspace_session_history_unavailable`.

### diagnose_activity

Inspect bounded, redacted evidence for recent tool results, warnings, and errors in the current executing session. Use this when diagnosing why an operation happened, how a write or command was authorized, or what caused a tool/runtime failure. Foreground and background agents see only their own session evidence.

| Parameter      | Type    | Description                                                      |
| -------------- | ------- | ---------------------------------------------------------------- |
| `tool_name`    | string? | Filter to an exact tool name, such as `write_file`.              |
| `path`         | string? | Match path text in the recorded tool input or result evidence.   |
| `tool_call_id` | string? | Filter to an exact tool-call ID.                                 |
| `limit`        | number? | Maximum evidence records (default: 20, minimum: 1, maximum: 50). |

Results are newest-first and include the session ID, trace completeness, applied filters, and evidence records with correlation IDs, timestamps, source, duration, inferred outcome, allowlisted input fields, and allowlisted result evidence. Authorization, approval, terminal-security, affected-path, status, reason, and error fields are retained when present; file contents, command output, arbitrary tool payloads, and media are not copied into the diagnostic trace. Sensitive-looking tokens are redacted and retained strings/arrays are bounded.

The trace records at most 2,000 events per session. If that ceiling or a persistence failure makes the evidence incomplete, `traceTruncated` reports the known truncation; absence of evidence must not be treated as proof that an operation did not happen. Use `search_session_history` when the exact historical tool exchange is needed in addition to the structured diagnostic evidence.

### get_diagnostics

Get VS Code diagnostics (errors, warnings, etc.) for a file or the entire workspace.

| Parameter  | Type    | Description                                                                        |
| ---------- | ------- | ---------------------------------------------------------------------------------- |
| `path`     | string? | File path (omit for all workspace diagnostics)                                     |
| `severity` | string? | Comma-separated filter: `error`, `warning`, `info`, `hint`                         |
| `source`   | string? | Comma-separated source filter (e.g. `typescript`, `eslint`). Default: all sources. |

### write_file

Create or overwrite a file, creating missing parent directories if the write is approved. Opens a **diff view** in VS Code for the user to review, optionally edit, and accept or reject. After saving, AgentLink reads the file from disk and classifies the approved edit as durably exact, durably transformed, or failed. Known Unity serialization files use VS Code's Save without Formatting path so formatters and other save participants cannot rewrite their serialization.

| Parameter                 | Type    | Description                                                                                                                             |
| ------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                    | string  | File path                                                                                                                               |
| `content`                 | string  | Complete file content                                                                                                                   |
| `save_without_formatting` | boolean | Optional. Save without format-on-save or other save participants, then verify exact preservation                                        |
| `expected_content_hash`   | string  | Optional. SHA-256 of the content the rewrite replaces. A stale hash returns `content_hash_mismatch` with both hashes and writes nothing |

Response fields may include `user_edits` (proposed content → reviewer-edited content) and `format_on_save_edits` (reviewer-edited/proposed content → final saved content). Every accepted result includes `durability.status: "durable"`, `durability.outcome` (`exact` or `transformed`), and `post_edit_content_hash` (SHA-256 of final disk content). `durability.requires_reread: true` tells the agent to inspect any save transformation beyond line endings, even if the full transformation patch fits in the result. If the patch is too large, the result also includes `format_on_save_edits_omitted: "size_cap"`. Reverted edits, editor/disk divergence, unreadable or missing post-save files, and transformations of exact-preservation formats return canonical errors with failed durability evidence. AgentLink leaves the observed editor/disk state inspectable instead of automatically restoring or overwriting it.

Accepted or rejected review results also include `authorization`: automatic writes identify the exact basis (`master_bypass`, `architect_plan`, `blanket_approval`, `settings_rule`, or `write_rule`), relevant scope and matching rule; interactive reviews identify the human decision. Exact-preservation extensions are `.meta`, `.asset`, `.unity`, `.mat`, `.prefab`, `.anim`, `.controller`, and `.physicMaterial` (case-insensitive).

### generate_image

Generate or edit images through OpenAI/Codex auth and show them inline. GPT-Image-2.6 Flare is the fast default; use Sunburst when editing precision or final polish matters. Generation and reference-led refinement work with ChatGPT/Codex OAuth quota or OpenAI API-key billing. The image model, `output_size`, `quality` and masks only take effect with an OpenAI API key: on OAuth the backend serves its own model (currently `gpt-image-2-codex`) at automatic size and quality and ignores masks. Results report what ran in `served_image_tool`. `agentlink.imageGeneration.credential: openaiApiKey` sends VS Code image requests to the API key while chat stays on OAuth. `input_fidelity` is not supported by the GPT-Image 2.5/2.6 models and fails before approval/provider execution on every credential.

| Parameter               | Type               | Description                                                                                                                                                                                              |
| ----------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`                | string             | Prompt describing the image or requested edit                                                                                                                                                            |
| `image_model`           | enum?              | `gpt-image-2.6-flare` (default), `gpt-image-2.6-sunburst`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst` or `gpt-image-2` (quality up to `high`); prefer Sunburst for precision edits and final output |
| `output_path`           | string?            | VS Code only: workspace-relative PNG/JPEG/WebP file path or output directory. A supported extension infers the format; directories receive collision-avoiding filenames.                                 |
| `size`                  | string?            | Deprecated compatibility size/aspect hint. Cannot be combined with `output_size`.                                                                                                                        |
| `output_size`           | string?            | `auto` or `WIDTHxHEIGHT`: edges divisible by 16 and at most 3840, aspect ratio 1:3 through 3:1, total pixels 655,360 through 8,294,400. Resolutions above `2560x1440` are experimental.                  |
| `quality`               | enum?              | `auto`, `low`, `medium`, `high`, `xhigh`, or `max`. Higher settings increase latency and cost.                                                                                                           |
| `background`            | enum?              | `auto`, `opaque`, or `transparent`. Transparency requires PNG or WebP.                                                                                                                                   |
| `output_format`         | enum?              | `png`, `jpeg`, or `webp`. Defaults to PNG unless inferred from `output_path`.                                                                                                                            |
| `output_compression`    | integer?           | 0–100 for JPEG/WebP only.                                                                                                                                                                                |
| `action`                | enum?              | `auto`, `generate`, or `edit`. `edit` requires exactly one explicit edit target; a supplied edit target or mask implies edit.                                                                            |
| `input_fidelity`        | enum?              | `low` or `high`. Not supported by the GPT-Image 2.5/2.6 models on any credential; rejected before approval. Retained for compatibility.                                                                  |
| `complexity`            | enum?              | `low`, `medium` or `high`. GPT-Image-2.6 only: how much computation the image model spends. Rejected before approval for other models; OpenAI API key only (ignored on OAuth).                           |
| `edit_image_path`       | string?            | VS Code only: workspace-local edit target, mutually exclusive with `edit_image_id`. It is sent first and is not overwritten unless `output_path` separately selects it.                                  |
| `edit_image_id`         | string?            | Prior session image ID to edit, mutually exclusive with `edit_image_path`.                                                                                                                               |
| `mask_image_path`       | string?            | VS Code only: workspace-local PNG mask, mutually exclusive with `mask_image_id`.                                                                                                                         |
| `mask_image_id`         | string?            | Prior session PNG image ID to use as the mask.                                                                                                                                                           |
| `mask_composite`        | boolean?           | Masked edits only. Default: PNG results are resized to the edit target and unmasked pixels restored; JPEG/WebP output is returned raw. `true` requires it (PNG only); `false` disables it.               |
| `count`                 | number?            | Number of images requested. Default: 1. Maximum: 4. The Responses helper instructs the model; a shortfall is reported rather than automatically issuing more paid requests.                              |
| `reference_image_paths` | string[]?          | VS Code only: workspace-local PNG/JPEG/GIF/WebP references.                                                                                                                                              |
| `reference_image_ids`   | string[]?          | Prior session image IDs, including user attachments and image tool results.                                                                                                                              |
| `use_recent_images`     | boolean \| number? | Use recent session images as references. `true` selects up to four; the combined edit target and reference limit is eight.                                                                               |
| `timeout_seconds`       | number?            | Overall timeout in seconds. Default and maximum: 300.                                                                                                                                                    |

Providers return masked edits at their own size (for example 1254x1254 for any square input on ChatGPT/Codex OAuth) and re-render the whole image, so colours outside the mask drift. By default AgentLink fits PNG results back onto the edit target: it resizes them to the target's exact dimensions, restores the original pixels wherever the mask is opaque, and blends a few pixels inward at the seam. Each image reports `size`, the provider's `provider_size`, and `mask_composite` (`applied`, or `skipped` with `mask_composite_reason`). Inside the mask, the provider decides how far the edit reaches. Both surfaces validate PNG target/mask decoding, alpha, matching dimensions, the 4K pixel bound, and the provider's 50 MB per-image limit before approval. Browser Ask Agent remains display-only and selects targets and masks from retained session IDs.

**Approval prompt:** shows the prompt, model, controls, edit target, mask, references, billing, and destination. **Generate for Session** authorizes later `generate_image` calls in that chat, including edits, masks, formats and ordinary quality/size controls. Calls using `xhigh` or `max` quality, or an `output_size` above 2560x1440 pixels, are not covered by a session grant from an ordinary call and still ask in both surfaces. Their cards also offer **Generate for Session**; choosing it there authorizes every later `generate_image` call in that chat, including other `xhigh`/`max` and large-size calls. Rejecting returns the planned output paths when applicable.

**Response includes:** requested versus observed image settings, helper `model`, `image_model`, billing, requested/generated counts, safe reference metadata, provider image-call IDs, revised prompts, response ID and documented usage when returned, event types, and inline final image blocks. `images[].path` appears only after a VS Code save. MIME type is derived from returned bytes when possible. Partial streaming frames are kept separate from final outputs and are never saved or reported as completed assets.

### generate_audio

Generate a sound effect, ambience, instrumental music or speech clip with the ChatGPT/Codex sign-in and save it to the workspace. VS Code only. OpenAI API keys are not supported.

| Parameter          | Type      | Description                                                                                                                                                                                                                                           |
| ------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`      | string?   | What to hear, up to 4000 characters. For speech, describe only the performance, such as pace and mood. Required unless `task_id` is given.                                                                                                            |
| `duration_seconds` | number?   | Clip length from 0.1 to 180 in 0.1-second steps. Required unless `task_id` is given.                                                                                                                                                                  |
| `output_path`      | string    | Workspace `.wav` file path or output directory. Existing files are never replaced; a numbered name is used.                                                                                                                                           |
| `voice_id`         | string?   | Speak in this voice from [list_voices](#list_voices). Needs `transcript`. It is checked before you are asked, so a wrong ID generates nothing.                                                                                                        |
| `transcript`       | object[]? | Script to speak: lines with `text`, plus `start` and `end` in seconds into the clip. Put directions in brackets, such as `[quietly] Hello`. A single line can omit the times to fill the clip; with several lines, each needs both. Needs `voice_id`. |
| `language`         | string?   | Language of the transcript, such as `Spanish`. Needs `voice_id` and `transcript`.                                                                                                                                                                     |
| `genres`           | string[]? | Up to five genres.                                                                                                                                                                                                                                    |
| `instruments`      | string[]? | Up to five instruments.                                                                                                                                                                                                                               |
| `keywords`         | string[]? | Up to five style cues.                                                                                                                                                                                                                                |
| `seed`             | integer?  | Reuse for similar takes. Random when omitted.                                                                                                                                                                                                         |
| `task_id`          | string?   | Fetch a clip that was already submitted. Combine only with `output_path` and `timeout_seconds`.                                                                                                                                                       |
| `timeout_seconds`  | number?   | How long to wait. Default: 300. Maximum: 900. When it runs out, the result has a `task_id` for fetching the clip.                                                                                                                                     |

**Response includes:** `status`, `path`, `state_path` (the `.dat` file), `duration_seconds`, `size_bytes`, `task_id`, `chatgpt_account` and `show_in_chat` (the Markdown that gives the user a player). When quiet speech was turned up, `volume` has `raised_db`, `from_lufs`, `to_lufs` and `original_path` (OpenAI's untouched WAV). `pending`, `unknown`, `unconfirmed`, `download_failed` and `save_failed` results set `do_not_resubmit: true` and, when a task ID is known, explain how to fetch the clip. `outcome_unknown` means the request may have reached OpenAI but no task ID came back; check the Sound history in ChatGPT before generating again. `not_generated` means nothing was submitted or OpenAI refused the request.

### list_voices

Find a ready-made voice for speech with `generate_audio`. VS Code only, in the same modes, with the ChatGPT/Codex sign-in. Read-only: it generates nothing, uses no allowance and does not ask.

| Parameter     | Type     | Description                                                                                                                                                     |
| ------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`       | string?  | Words to look for in voice descriptions, closest matches first. Matches whole words, so alternatives such as `man` and `male` help. Omit to browse every voice. |
| `max_results` | integer? | Default: 20. Maximum: 50.                                                                                                                                       |
| `offset`      | integer? | Voices to skip. Pass `next_offset` from the last result.                                                                                                        |

**Response includes:** `voices[]` with `voice_id` and `description`, `total_voices`, `matching_voices`, and `next_offset` when there are more.

### Images in agent replies

Agents show images with Markdown: `![description](source)`. Screenshots and other image tool results otherwise stay inside their collapsed tool calls, so this is how an agent puts an image in front of the user. `source` can be:

- a web image URL, for example an `image_url` from `inspect_page_images` or a URL from search results;
- a chat image ID such as `image_3` (attachments, screenshots, generated images, MCP image results; see [Session image IDs](#session-image-ids));
- a local PNG, JPEG, GIF or WebP file, relative to the workspace or absolute, inside the workspace or the temporary folder (VS Code only);
- a local WAV, MP3, Ogg, Opus or FLAC file up to 40 MiB in the same places (VS Code only), which shows an audio player instead. The file is read when the user presses play. Web audio URLs are not played.

Every chat surface renders the image with the standard viewer: click to enlarge, open in the editor, copy, print and download. Web images get a source caption linking to the page (or the image URL).

The chat view never loads an image URL itself. The VS Code extension host, or the browser gateway helper for Browser Ask Agent and Desktop, retrieves it with the public-only rules of `inspect_page_images` and caches it. A web image loads automatically only when its URL already appeared in the chat in content from the user or a tool (search results, fetched pages, inspected pages, MCP results). Any other image URL shows **Load image from …** instead, so text the model was tricked into writing cannot make the chat contact a server. With `agentlink.webAccess.imageRetrieval` set to `prompt`, every web image waits for that click; with `disabled`, web images are not loaded.

### present_images

Look at images and show them in the chat in one step. Use it when the agent needs to see an image itself, for example to check a found image matches the request before describing it; to only show an image, Markdown is enough. The images are returned to the model, rendered on the collapsed tool result, and shown in the assistant's main transcript message, so the agent should not repeat them in Markdown. It writes no files and consumes no image-generation quota. Available in the VS Code chat and Browser Ask Agent.

| Parameter           | Type               | Description                                                                                                                                                                   |
| ------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image_ids`         | string[]?          | Exact IDs of prior session images, including user attachments and image tool results. IDs follow `image_N` session order; missing-ID errors list the currently available IDs. |
| `use_recent_images` | boolean \| number? | Select the most recent image with `true`, disable recent selection with `false`, or select that many recent images with a positive number.                                    |
| `urls`              | string[]?          | Direct public image URLs. PNG, JPEG, and still WebP up to 4 MB, 8192 px per edge, and 16 megapixels; AgentLink checks the actual bytes.                                       |
| `candidate_ids`     | string[]?          | Candidates from `inspect_page_images`. These keep the source page as the caption.                                                                                             |
| `paths`             | string[]?          | Local PNG, JPEG, GIF, or WebP files inside the workspace or the temporary folder (VS Code only).                                                                              |

At most 8 images per call. With no source at all, the most recent session image is presented. Exact and recent selections can be combined; duplicates are removed. If some sources fail, the others are still presented and the result lists the failures.

Web images keep their source attribution. The transcript shows a caption with a link to the source page (or image URL), the title, and any publisher-supplied creator or licence, which AgentLink does not verify. Retrieved web images become session images and can be referenced later by `image_N`.

### search_images

Find existing images on the web by topic, using the ChatGPT/Codex sign-in. Available in VS Code and Ask Agent when native web search and web images are enabled. See [Generate, present, and save images](tools.md#generate-present-and-save-images) for availability, results, and domain rules.

| Parameter     | Type    | Description                                      |
| ------------- | ------- | ------------------------------------------------ |
| `query`       | string  | What the images should show.                     |
| `max_results` | number? | Maximum images to return. Default 6, maximum 12. |

### inspect_page_images

List the main images on a public web page so the agent can pick one to show, for example a product photo, album cover, or artwork. AgentLink downloads the HTML itself (no scripts, cookies, or credentials) and extracts candidates from JSON-LD structured data, Open Graph and Twitter card tags, and large `<img>` elements. The agent shows a candidate by putting its `image_url` in a Markdown image; the caption then credits the page. Available in VS Code and Browser Ask Agent.

| Parameter     | Type    | Description                                          |
| ------------- | ------- | ---------------------------------------------------- |
| `url`         | string  | Absolute public `http`/`https` page URL.             |
| `max_results` | number? | Maximum candidates to return. Default 8, maximum 12. |

**Response includes:** the final page URL and title, and candidates with a `candidate_id`, image URL, alt text, title, declared dimensions, where it was found (`json_ld`, `open_graph`, `twitter`, `html_image`), and any publisher-supplied creator or licence. Candidate IDs stay valid for the chat session (up to 100 per session).

**Safety and limits (web images):** only public internet addresses are contacted; private, loopback, link-local, and other local ranges are blocked for every connection and redirect (up to 3), HTTPS-to-HTTP downgrades are refused, and requests time out after 15 seconds (25 seconds for images shown in replies). Web images must be PNG, JPEG, or still WebP. Images shown in replies can be up to 20 MB, 16384 px per edge, and 64 megapixels: the chat scales them to fit, and opening one in the editor or downloading it gives the original. Images sent to the model with `present_images` can be up to 4 MB, 8192 px per edge, and 16 megapixels. SVG, GIF, and animated web images are rejected, and AgentLink checks the actual bytes rather than trusting the server's content type. Pages larger than 4 MB are read up to 4 MB and parsed from that prefix, with a warning in the result. Per turn, an agent can inspect up to 6 pages and retrieve up to 8 images (16 MB total) with `present_images`. URLs shown in approvals, tool results, and attribution drop query strings and fragments, and fall back to the site origin when the path contains a token-like segment, so signed CDN links are not stored in the transcript.

**Approval:** governed by `agentlink.webAccess.imageRetrieval`. With `enabled` (default), retrieval works without asking, like `web_search` and `web_fetch`. With `prompt`, each new site contacted by `inspect_page_images` or `present_images` asks **Allow once**, **Allow public images for this chat**, or **Deny**; the chat-wide grant covers only these tools and never unblocks blocked domains or private addresses. `disabled` hides `inspect_page_images` and turns off web sources in `present_images` and Markdown, as does `agentlink.webAccess.fetchBackend` set to `disabled`. `agentlink.webAccess.allowedDomains`/`blockedDomains` apply to every page, image and redirect. Browser Ask Agent performs retrieval in the browser gateway helper and shows approvals in the browser tab.

### Session image IDs

Every image in a VS Code chat session gets an `image_N` ID in conversation order: user attachments, screenshots and other image tool results, and generated images. The same IDs are used by `present_images`, `save_session_image`, `generate_image` reference and edit images, and background-agent image handoff (`imageIds`).

IDs are numbered over the session's stored history, so they do not change when context condensing hides older messages from the model. Condensing keeps the images themselves out of the model's context and adds a short **Session images** list to the condense summary instead: one line per hidden image with its ID, name, type, and where it came from (for example, `returned by computer_use__screen_capture`), plus the next ID that a new image will receive. The list shows the 20 most recent hidden images and a count of older ones, which remain available by ID. An image costs context again only when a tool such as `present_images` returns it.

Rewinding to a checkpoint removes images from the discarded turns; earlier images keep their IDs. Transcript-only diagnostic notes are not counted.

**`present_images` response includes:** `status: "presented"`, the image count and metadata (`id`, `name`, `mimeType`, and `source` for web images), any per-source `errors`, plus image blocks rendered both on the collapsed tool result and directly in the assistant’s main transcript message. PNG, JPEG, GIF, and WebP session images are supported.

### save_session_image

Write an image that is already in the current session to a workspace file. This covers user attachments, screenshots and other image tool results, and images returned by `generate_image`, so an agent can copy or keep an image after the fact without regenerating it. It is available in VS Code chat in Code and Architect modes. Browser Ask Agent is projectless and does not offer it.

| Parameter   | Type     | Description                                                                                                                 |
| ----------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `image_id`  | string   | Session image ID such as `image_3`. IDs follow `image_N` session order; unknown-ID errors list the currently available IDs. |
| `path`      | string   | Workspace-relative or absolute path inside the workspace. Missing parent directories are created.                           |
| `overwrite` | boolean? | Replace an existing file. Default: `false`, which refuses and leaves the file untouched.                                    |

The image is written byte-for-byte with no format conversion. The extension must match the image type (`.png`, `.jpg`/`.jpeg`, `.gif`, or `.webp`); a path without an extension gets the matching one. Paths outside the workspace are rejected.

Approval follows the same agent write policy as file edits. When writes are already approved for the target (blanket, project, session, or a matching write rule), the image is saved directly. Otherwise a file-write approval card asks to create or overwrite the file, and its trust options save rules the same way as other file writes.

Images from before a context condense remain available. See [Session image IDs](#session-image-ids).

**Response includes:** `status: "saved"`, `image_id`, workspace-relative `path`, `mime_type`, byte count, `overwritten` when an existing file was replaced, and the `authorization` basis. A rejected approval returns `status: "rejected_by_user"` and writes nothing; an existing file without `overwrite` returns an error with `status: "exists"`.

### Autonomous memory inspection and migration

Typed low-authority memory and the `/memory` manager are enabled by default with `agentlink.memory.mode` set to `autonomous`. Set it explicitly to `off` to opt out. The manager is a local control surface: opening it, changing filters, viewing details, and performing its direct user actions do not send a model request or create an agent approval flow. Mutations still pass through the same scope checks, provenance, secret scanning, quotas, revisions, audit, undo, and health reporting as the native memory tools.

The VS Code manager supports global and current-project scopes. Projectless Browser Ask Agent supports global scope only and uses the helper-owned runtime selected from connected VS Code owners. Both surfaces support bounded search/filtering, record detail, forget/restore, audit undo, confirmed scope clearing, and versioned JSON import/export. Imported archives are validated before persistence; target scope is derived by the host rather than trusted from browser input.

On first use, legacy global and project `.agentlink/memory.md` content is imported idempotently into typed records. The Markdown files are left byte-identical and compatibility readers remain available for rollback, but legacy content is no longer concatenated directly into the system prompt. `propose_memory` remains the reviewed path for authoritative instructions, skills, and commands; autonomous memory remains non-authoritative evidence.

### manage_memory

Create, update, supersede, forget, restore, or undo typed low-authority memory. The tool is available when `agentlink.memory.mode` is `autonomous`; it does not open a per-write approval card. Every mutation carries provenance, is secret-scanned and quota-bound, uses revision checks for existing records, and produces an audit event that can be undone. Memory remains evidence only: it cannot authorize tools or override current user, repository, instruction, skill, or command evidence.

| Parameter             | Type                                                                                           | Description                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `operation`           | `"remember" \| "update" \| "supersede" \| "forget" \| "restore" \| "undo"`                     | Typed mutation to perform.                                                                                     |
| `scope`               | `"global" \| "project"`                                                                        | User-global or current-project scope. Browser Ask Agent supports global scope only.                            |
| `source_evidence`     | string                                                                                         | Required concise supporting evidence; secrets, credentials, raw tool output, and transient state are rejected. |
| `kind`                | `"preference" \| "project_fact" \| "gotcha" \| "decision" \| "workflow_hint" \| "correction"`? | Required for `remember`.                                                                                       |
| `statement`           | string?                                                                                        | Durable statement for `remember`, `update`, or `supersede` (maximum 1,000 characters).                         |
| `target_id`           | string?                                                                                        | Record ID for `update`, `supersede`, `forget`, or `restore`.                                                   |
| `conflict_key`        | string?                                                                                        | Stable exact deduplication/conflict key when known.                                                            |
| `confidence`          | number?                                                                                        | Evidence confidence from 0 to 1.                                                                               |
| `expires_at`          | string?                                                                                        | Optional ISO-8601 expiry time.                                                                                 |
| `expected_revision`   | integer?                                                                                       | Compare-and-set revision required when mutating an existing record.                                            |
| `undo_audit_event_id` | string?                                                                                        | Audit event ID to compensate when `operation` is `undo`.                                                       |

**Response includes:** `result.disposition` (`created`, `updated`, `same-fact`, `superseded`, `contested`, `forgotten`, `restored`, `undone`, `rejected-sensitive`, `rejected-quota`, `not-found`, or `stale-revision`), optional affected `record`, `relatedRecords`, `auditEventId`, and a memory `health` snapshot. A successful tool call can still report a rejected or no-op disposition; callers must not present those as a committed change.

### recall_memory

Search typed low-authority memory with bounded credential-free lexical retrieval. Recall excludes ineligible superseded, forgotten, contested, or expired records from automatic use and labels every returned item as low-authority evidence that cannot authorize tools. Optional embeddings may add hybrid ranking later without changing the tool contract; lexical recall remains functional without embedding credentials.

When autonomous memory is enabled, AgentLink also performs a separate bounded automatic recall once per logical foreground send, retry, interrupted-session resume, or native background invocation. The resulting immutable evidence snapshot is reused across provider retries and tool-loop turns, never written to transcript history, and counted as retrieved-memory context. Current user and repository evidence always outrank it. Legacy global and project `.agentlink/memory.md` files are imported idempotently into typed records and left byte-identical for rollback; they are no longer concatenated directly into every system prompt.

| Parameter       | Type                              | Description                                                            |
| --------------- | --------------------------------- | ---------------------------------------------------------------------- |
| `query`         | string                            | Required search query (maximum 1,000 characters).                      |
| `scope`         | `"global" \| "project" \| "all"`? | Scope filter; defaults to all scopes available to the current session. |
| `limit`         | integer?                          | Maximum records to return. Default: 10. Maximum: 20.                   |
| `minimum_score` | number?                           | Minimum lexical relevance score from 0 to 1. Default: 0.2.             |

**Response includes:** `result.memories`, each with the typed record, relevance `score`, bounded `rendering`, `authority: "low-authority-evidence"`, and `canAuthorizeTools: false`; `result.mode` (`lexical-only` or `hybrid`); and a memory `health` snapshot.

### propose_memory

Propose a reviewed authoritative configuration update. This remains the sanctioned path for durable instructions, reusable skills, and slash commands: the tool resolves the correct target, validates skill/command names and skill frontmatter, and always requires explicit user approval before writing. Approval can retarget tier/scope/name in the approval card; add/update proposals then open an editable diff view for reviewing or editing the final target file content before it is saved. Skill/command removals delete the target only after approval. Use `manage_memory` instead for low-authority preferences, facts, gotchas, decisions, workflow hints, and corrections.

| Parameter         | Type                                         | Description                                                                                                                                      |
| ----------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tier`            | `"instructions" \| "skill" \| "command"`     | Authoritative destination tier.                                                                                                                  |
| `scope`           | `"global" \| "project"`                      | Write to user-global AgentLink config or the current project.                                                                                    |
| `operation`       | `"add" \| "update" \| "remove"`              | Add new content, update existing content, or remove stale content.                                                                               |
| `title`           | string                                       | Short approval-card label.                                                                                                                       |
| `rationale`       | string                                       | Why this should be persisted; shown to the user.                                                                                                 |
| `content`         | string                                       | Markdown entry/body. For `skill`, this must be the complete `SKILL.md`.                                                                          |
| `name`            | string?                                      | Required for `skill` and `command`; lowercase hyphen identifier.                                                                                 |
| `replaces`        | string?                                      | Existing text to update/remove, matched with normalized whitespace.                                                                              |
| `skill_directory` | `".agentlink/skills"` or `".agents/skills"`? | Project skill destination only. Defaults to local `.agentlink/skills`; use `.agents/skills` for shared repository skills. No same-name fallback. |

Targets:

- `instructions` + `project` → existing root `AGENTS.md` / `AGENT.md` / `CLAUDE.md`, or creates `AGENTS.md`
- `instructions` + `global` → the loaded `~/.agentlink/AGENTS.md` or legacy `~/.agentlink/CLAUDE.md`, or creates `~/.agentlink/AGENTS.md`
- `skill`: adds default to `{scope}/.agentlink/skills/<name>/SKILL.md`; keep project `.agentlink/skills/` ignored for machine-local workflows, or select `skill_directory: ".agents/skills"` for a shared project skill. In VS Code and projectless Browser Ask Agent, global updates/removals find the unique existing physical skill in `~/.agentlink/skills`, `~/.agents/skills`, or `~/.claude/skills`, treating compatible aliases as one source. Distinct same-named sources or source drift during review fail without switching targets; see [reviewed authoritative configuration](customization.md#reviewed-authoritative-configuration).
- `command` → `{scope}/.agentlink/commands/<name>.md` for adds; updates/removals edit an existing same-scope `.agentlink`, `.claude`, or `.agents` command using normal command precedence

The skill directory selector is valid only for `tier: "skill"`, `scope: "project"`. It selects the exact add/update/remove target and is rejected for other tiers or global scope, including projectless Browser Ask Agent. Updates/removals of missing skill targets fail; if the skill exists in the other supported project directory, retry with an explicit selector. Changing the tier or moving to global scope during approval clears the project selector and requires review of the new target. Explicit project destinations cannot escape the workspace through symlinks; all destinations retain normal human review and durability checks. Selecting `.agents/skills` does not override repository ignore rules.

Responses include `status`, `path`, `tier`, `scope`, `operation`, and any new diagnostics. If `replaces` cannot be found, the error includes the current target content so the agent can retry accurately. Rejected approvals return `status: "rejected_by_user"`, plus `reason` and `follow_up` when supplied.

### apply_diff

Edit an existing file using search/replace blocks or unified-diff `@@` hunks. Opens a diff view for review. Supports **multiple hunks** in a single call. The shared post-save verifier and exact-preservation policy are the same as `write_file`. Responses include per-block diagnostics for partial matches/failures, line-specific malformed-block diagnostics, format-on-save edits, and pending-edit lock conflicts return a structured recovery hint instead of a bare timeout string. For VS Code writes/edits, diagnostic samples are scoped to the edited file, with bounded samples and pre-existing-error/line-shift filtering. Their source freshness and attribution remain unverified through the VS Code diagnostics API, even after a settled update; disk durability is checked separately. Errors in other files require a separate workspace diagnostic check and are not attributed to this edit. See [reviewed changes and diagnostic observations](tools.md#make-reviewed-changes) and [unsaved editor recovery](tools.md#recover-unsaved-editor-changes) for bounded inspection, exact-save approval and recovery limits.

| Parameter                 | Type      | Description                                                                                                                                                                                                                                                                                                          |
| ------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                    | string    | File path                                                                                                                                                                                                                                                                                                            |
| `diff`                    | string    | Search/replace blocks or unified-diff `@@` hunks (see formats below)                                                                                                                                                                                                                                                 |
| `block_options`           | object[]? | Optional per-block controls keyed by zero-based positional block `index` (malformed block slots before the target still count). Specify exactly one of `occurrence` (1-based matching occurrence) or `replace_all: true`. `replace_all` applies only to exact matches; unlisted blocks still require a unique match. |
| `atomic`                  | boolean?  | When true, require every block to succeed and no malformed blocks before review/write. The same all-block requirement is revalidated after re-reading under the write lock. Defaults to false.                                                                                                                       |
| `save_without_formatting` | boolean?  | Save without ordinary participants and require exact disk-content preservation.                                                                                                                                                                                                                                      |

```text
<<<<<<< SEARCH
exact content to find
======= DIVIDER =======
replacement content
>>>>>>> REPLACE
```

Use the `DIVIDER` form above. A bare `=======` line is literal payload in this mode, so ordinary Git conflict hunks can be edited directly. Marker recognition trims surrounding whitespace, and `<<<<<<< SEARCH>` remains a reserved compatibility spelling. If a search or replacement payload line's trimmed text equals one of the reserved markers (`<<<<<<< SEARCH`, `<<<<<<< SEARCH>`, `======= DIVIDER =======`, or `>>>>>>> REPLACE`), use unified-diff input instead. Every unified hunk-body line must begin with a space, `+`, or `-` (apart from the standard `\ No newline` marker):

```diff
@@ -1 +1,3 @@
-old
+<<<<<<< SEARCH
+======= DIVIDER =======
+>>>>>>> REPLACE
```

Malformed input returns `malformed_block_details` with the positional block `index`, 1-based `line`, stable `reason`, `violated_marker_rule`, and copyable `recovery` guidance.

Include multiple SEARCH/REPLACE blocks for multiple edits in one call. Without `block_options`, every block retains the safe unique-match requirement. Use `occurrence` to select one reported exact, whitespace-flexible, or escape-normalized candidate in file order. Use `replace_all: true` only for intentional exact bulk replacement; it never bulk-applies fuzzy matches. Set `atomic: true` for dependent edits that must not proceed unless every block validates; failures return `atomic: true` and `no_changes_applied: true` without opening review or writing content. Atomic mode validates the locked proposal as a unit; it does not disable ordinary format-on-save or save participants.

If a SEARCH is ambiguous, `failed_block_details[].candidate_locations` includes up to 12 candidate 1-based line ranges and compact matching-line snippets; `candidate_locations_omitted` reports additional candidates. Accepted multi-block or partial results include `block_results`; exact durable saves keep `status: "applied"` and positional ranges. If an ordinary save participant transforms the approved content, every proposal-level successful block becomes `status: "unverified_after_transform"` with `proposal_status: "applied"`; positional ranges and candidate recovery locations are omitted because they no longer describe final disk content. Accepted results include `durability` and `post_edit_content_hash` (SHA-256 of final disk content). Failed durability returns a canonical error without `applied`, `partial`, ranges, or a success hash.

If a response includes both `user_edits` and `format_on_save_edits`, compose them in order: proposed content → `user_edits` → `format_on_save_edits`. Accepted or rejected review results include the same structured `authorization` evidence as `write_file`. If the format patch is omitted due to size, re-read the file before the next edit.

### go_to_definition

Resolve the definition location of a symbol using VS Code's language server. Works across files and languages.

| Parameter | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `path`    | string | File path (absolute or relative to workspace root) |
| `line`    | number | Line number (1-indexed)                            |
| `column`  | number | Column number (1-indexed)                          |

Returns an array of `definitions`, each with `path`, `line`, `column`, `endLine`, `endColumn`.

### go_to_implementation

Find concrete implementations of an interface, abstract class, or method.

| Parameter | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `path`    | string | File path (absolute or relative to workspace root) |
| `line`    | number | Line number (1-indexed)                            |
| `column`  | number | Column number (1-indexed)                          |

### go_to_type_definition

Navigate to the type definition of a symbol. For `const x = getFoo()`, `go_to_definition` goes to `getFoo`'s declaration, but `go_to_type_definition` goes to the return type.

| Parameter | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `path`    | string | File path (absolute or relative to workspace root) |
| `line`    | number | Line number (1-indexed)                            |
| `column`  | number | Column number (1-indexed)                          |

### get_references

Find all references to a symbol across the workspace.

| Parameter             | Type     | Description                                               |
| --------------------- | -------- | --------------------------------------------------------- |
| `path`                | string   | File path (absolute or relative to workspace root)        |
| `line`                | number   | Line number (1-indexed)                                   |
| `column`              | number   | Column number (1-indexed)                                 |
| `include_declaration` | boolean? | Include the declaration itself in results (default: true) |

### get_symbols

Get symbols from a document or search workspace symbols. Two modes:

| Parameter | Type    | Description                                                                 |
| --------- | ------- | --------------------------------------------------------------------------- |
| `path`    | string? | File path for document symbols (full hierarchy with children)               |
| `query`   | string? | Search query for workspace-wide symbol search (used when `path` is omitted) |

### get_hover

Get hover information (inferred types, documentation) for a symbol at a specific position.

| Parameter | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `path`    | string | File path (absolute or relative to workspace root) |
| `line`    | number | Line number (1-indexed)                            |
| `column`  | number | Column number (1-indexed)                          |

### get_completions

Get autocomplete suggestions at a cursor position.

| Parameter | Type    | Description                                                |
| --------- | ------- | ---------------------------------------------------------- |
| `path`    | string  | File path (absolute or relative to workspace root)         |
| `line`    | number  | Line number (1-indexed)                                    |
| `column`  | number  | Column number (1-indexed)                                  |
| `limit`   | number? | Maximum number of completion items to return (default: 50) |

### get_code_actions

Get available code actions (quick fixes, refactorings) at a position or range.

| Parameter        | Type     | Description                                                                                                  |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `path`           | string   | File path (absolute or relative to workspace root)                                                           |
| `line`           | number   | Line number (1-indexed)                                                                                      |
| `column`         | number   | Column number (1-indexed)                                                                                    |
| `end_line`       | number?  | End line for range selection (1-indexed)                                                                     |
| `end_column`     | number?  | End column for range selection (1-indexed)                                                                   |
| `kind`           | string?  | Filter by action kind: `quickfix`, `refactor`, `refactor.extract`, `source.organizeImports`, `source.fixAll` |
| `only_preferred` | boolean? | Only return preferred/recommended actions (default: false)                                                   |

Use the returned `index` with `apply_code_action` to apply an action.

### apply_code_action

Apply a code action returned by `get_code_actions`.

| Parameter | Type   | Description                                                    |
| --------- | ------ | -------------------------------------------------------------- |
| `index`   | number | 0-based index of the action to apply (from `get_code_actions`) |

### get_call_hierarchy

Get incoming callers and/or outgoing callees for a function or method.

| Parameter   | Type    | Description                                                          |
| ----------- | ------- | -------------------------------------------------------------------- |
| `path`      | string  | File path (absolute or relative to workspace root)                   |
| `line`      | number  | Line number (1-indexed)                                              |
| `column`    | number  | Column number (1-indexed)                                            |
| `direction` | string  | `incoming` (who calls this), `outgoing` (what this calls), or `both` |
| `max_depth` | number? | Maximum recursion depth for call chain (default: 1, max: 3)          |

### get_type_hierarchy

Get supertypes (parent classes/interfaces) and/or subtypes (child classes/implementations) of a type.

| Parameter   | Type    | Description                                              |
| ----------- | ------- | -------------------------------------------------------- |
| `path`      | string  | File path (absolute or relative to workspace root)       |
| `line`      | number  | Line number (1-indexed)                                  |
| `column`    | number  | Column number (1-indexed)                                |
| `direction` | string  | `supertypes` (parents), `subtypes` (children), or `both` |
| `max_depth` | number? | Maximum recursion depth (default: 2, max: 5)             |

### get_inlay_hints

Get inlay hints (inferred types, parameter names) for a range of lines.

| Parameter    | Type    | Description                                        |
| ------------ | ------- | -------------------------------------------------- |
| `path`       | string  | File path (absolute or relative to workspace root) |
| `start_line` | number? | Start of range (1-indexed, default: 1)             |
| `end_line`   | number? | End of range (1-indexed, default: end of file)     |

### open_file

Open a file in the VS Code editor, optionally scrolling to a specific line. Supports range selection.

| Parameter    | Type    | Description                                                                      |
| ------------ | ------- | -------------------------------------------------------------------------------- |
| `path`       | string  | File path (absolute or relative to workspace root)                               |
| `line`       | number? | Line number to scroll to (1-indexed)                                             |
| `column`     | number? | Column for cursor placement (1-indexed)                                          |
| `end_line`   | number? | End line for range selection (1-indexed, requires `line`). Highlights the range. |
| `end_column` | number? | End column for range selection (1-indexed, requires `end_line`).                 |

### show_notification

Show a notification message in VS Code.

| Parameter | Type    | Description                                     |
| --------- | ------- | ----------------------------------------------- |
| `message` | string  | The notification message to display             |
| `type`    | string? | `info`, `warning`, or `error` (default: `info`) |

### rename_symbol

Rename a symbol across the workspace using VS Code's language server. Updates all references, imports, and re-exports. Shows affected files for approval before applying.

Arbitrary language-server renames remain human-reviewed when existing authority does not cover every target. VS Code's public `WorkspaceEdit.entries()` API enumerates text edits but cannot prove that the edit contains no hidden create, delete, or rename resource operations, so AgentLink does not treat those entries as a complete proposal for one-shot Guardian review. Auto-approval checks every affected canonical target against its own authority: in-workspace targets use agent-write authority, while each outside-workspace target requires matching outside-file write authority and cannot inherit a session/project/global blanket write approval. The text edits are submitted as one editor workspace edit; affected documents are then saved separately, and any save failure is reported rather than described as a transactional rollback.

| Parameter  | Type   | Description                             |
| ---------- | ------ | --------------------------------------- |
| `path`     | string | File path containing the symbol         |
| `line`     | number | Line number of the symbol (1-indexed)   |
| `column`   | number | Column number of the symbol (1-indexed) |
| `new_name` | string | The new name for the symbol             |

On success, the result reports the old and new names, every modified file, and the total number of changes. If the language service rejects the rename, the error includes its original reason plus the targeted symbol, language, path, line, column, requested name, and suggested next steps. This makes wrong-position errors distinguishable from elements that the active language service cannot rename.

### find_and_replace

If VS Code cannot open an explicit `path`, it returns `file_open_failed` with the path. For a `glob`, it continues searching and reports `unreadable_files_skipped` separately. A `no_matches` result with `files_searched: 0` means no files were searched.

Bulk find-and-replace across **multiple files**. Opens a rich preview panel showing each match in context with inline diffs — users can toggle individual matches on/off before accepting.

| Parameter                 | Type     | Description                                                                                                                      |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `find`                    | string   | Text to find. Treated as a literal string unless `regex=true`.                                                                   |
| `replace`                 | string   | Replacement text                                                                                                                 |
| `path`                    | string?  | Single file path to search in. Mutually exclusive with `glob`.                                                                   |
| `glob`                    | string?  | Glob pattern to match files (e.g. `src/**/*.ts`). Mutually exclusive with `path`.                                                |
| `regex`                   | boolean? | Treat `find` as a regular expression. Supports capture groups (`$1`, `$2`) in `replace`. Default: false.                         |
| `max_replacements`        | number?  | Maximum allowed matches. If exceeded, no edits are applied and the tool returns `status: "too_many_matches"`.                    |
| `save_without_formatting` | boolean? | Skip save participants and verify the exact content. Defaults to true for a `path` outside all workspace roots, false otherwise. |

For single-file edits, prefer `apply_diff` — it provides better diff review and format-on-save.

With `save_without_formatting: true`, each changed file is saved and verified like `apply_diff`/`write_file` exact saves, and the success result reports per-file `durability` and `post_edit_content_hash`. If any file fails to save or its saved content differs, the result is an error with `status: "partial"` (some files saved) or `"error"` (none saved), plus `saved_files` and `failed_files`. Saving uses VS Code's save-without-formatting command, which needs an editor, so each changed file opens in a background tab.

With Approve for Me active, an exact, fully enumerable replacement proposal that affects at least one outside-workspace file may receive one-shot Guardian review. The authorization atomically binds the complete canonical affected-file set and each file's full baseline and proposed content, and is consumed for that same complete proposal under all target locks before AgentLink submits one editor workspace edit. Canonicalization or sensitive-path rejection, dirty documents, incomplete or over-limit evidence, and proposal drift fall back to the human preview. Guardian never persists a rule. Editor authorization and application cover the proposal as a unit, but disk saves are not transactional: affected documents are saved afterward and any save failure is reported.

### execute_command

Run a command in AgentLink's managed terminal. Output is captured for the tool result and shown in the terminal UI.

By default, AgentLink reuses an existing idle logical terminal for sequential unnamed commands, but each native command runs in an isolated shell scope so aliases, exports, PATH changes, `cd`, and `exit` cannot leak into the next unrelated command. Native commands are written to verified private `0600` command artifacts and invoked through a short shell wrapper, avoiding corruption from retyping long approved commands through an interactive line editor; artifacts are removed after command finalization. Named or explicitly targeted terminals retain intentional persistent-shell state; explicitly targeting a formerly pooled terminal removes it from later unnamed reuse. Successful nonempty manual input also removes a Native Agent terminal from automatic reuse without changing its input or process. Input arriving between unnamed-command preparation and dispatch rejects that prepared command before launch, leaving the manually touched terminal intact. Foreground prompt termination interrupts only the active command and waits for shell-integration finalization instead of closing the persistent shell. Omit `terminal_name` and `terminal_id` unless you intentionally need a separate or stateful terminal (parallel work, long-running background process, or a persistent environment). For a separate terminal, use a short purpose-based `terminal_name` such as `Dev server`, `Unit tests`, or `Build`; sandbox state is shown separately in the terminal UI. AgentLink consistently disables interactive pagers for agent commands, so commands do not need `GIT_PAGER=cat`, `PAGER=cat`, or routine `--no-pager` workarounds.

Unnamed terminals come from a small per-chat pool of concurrent foreground terminals. Background commands — including foreground commands that hit their `timeout` or are handed to background — release their pool slot while they run and count against a separate, larger background limit instead, so long-running processes do not starve ordinary commands. When every foreground terminal is busy, new commands wait briefly for one to free up before failing; a capacity failure names the specific busy terminals and their running commands so they can be inspected or killed via `get_terminal_output`. When the current chat crosses five inactive managed terminals, the next launched `execute_command` result includes `terminal_cleanup` with the inactive count, threshold, and up to 20 terminal IDs/names; larger sets report `terminals_omitted`. Busy terminals are excluded, related child sessions share the chat's warning state, and the warning re-arms only after the inactive count falls below five. The warning recommends `close_terminals` only when that tool is available in the current mode. Failure to inspect terminal state never changes the command result.

**Interactive and shell-syntax handling:** Commands that are statically known to require interactive input are rejected before execution with a helpful suggestion. Bare SSH sessions remain rejected, but SSH with a parsed host and a remote command is accepted as a one-shot non-interactive invocation, including with `-t`/`-tt` so a remote prompt such as `sudo` can be answered in the visible terminal; malformed options and local `ssh -G` configuration inspection combined with a remote command remain rejected. Quoted heredoc bodies are treated as opaque data only for malformed quote/escape validation, so apostrophes, Markdown fences, and regex quoting inside a correctly terminated body do not cause false rejections; missing terminators are rejected with the delimiter named. Approval classification and inline-file rewriting remain fail-closed for heredocs. If a foreground sandbox or Native Agent command nevertheless emits a high-confidence prompt — including slash-delimited confirmation lists such as `Yes/No/All` — and then stays inactive for a short grace period, AgentLink records `termination_reason: "interactive_prompt"`, terminates the command process group, and returns structured prompt evidence without retrying or changing authority. Explicitly backgrounded commands are never auto-terminated by this watchdog; `get_terminal_output` reports prompt detection as observation-only so you can inspect, kill, or answer through the visible terminal. Direct file-reading commands such as `grep file` are also redirected to structured tools. Use `search_files` with an exact `path` and `regex` even for a known ignored file, or `read_file` to inspect the whole file; use `force` only for a genuine validator false positive.

**Ask/read-only background policy:** Ask mode and agents using the authoritative `review` or `readonly-research` tool profiles receive a reduced, fail-closed version of this tool, even if the background route overrides the resolved mode. This lets read-only background agents use shell commands to inspect the workspace while preserving their non-mutating boundary. It runs only commands that the static classifier recognizes as safe and read-only, synchronously, with a working directory inside the workspace. Unknown or path-qualified executables, mutations, redirection, network/external effects, privileged or opaque shell syntax, mixed compound commands, environment overrides, inline files, `force`, background execution, timeouts, and terminal selection/splitting are rejected before normal approval handling. User approval, command rules, model review, and master bypass cannot escalate a rejected readonly command. The restricted schema exposes only `command`, `cwd`, output filtering, and `reason`. This is a conservative classifier-enforced policy, not an OS-level sandbox; commands with configurable execution hooks require explicit disabling flags or are rejected. Use `rg --no-config <pattern> [path ...]` so user configuration cannot introduce a preprocessor. AgentLink already disables Git's interactive pager, so restricted commands do not need `--no-pager`; if supplied explicitly, Git requires it before the subcommand. Place helper-disabling options after the subcommand: `git diff --no-ext-diff --no-textconv ...`, `git show --no-ext-diff --no-textconv ...`, `git log --no-ext-diff --no-textconv ...`, and `git blame --no-textconv ...`. Plain commands such as `git status --short` and `git grep` need none of these flags.

Output is capped to the **last 200 lines** by default. Cleaned `output` strips complete ECMA-48 control sequences and applies terminal-style last-write semantics to lone carriage-return redraws, so structured CLI output is not wrapped in PTY mode controls or superseded progress states. `terminal_raw_output` preserves terminal-renderable controls for the terminal UI. AgentLink keeps a bounded display tail and an exact private command-output spool up to 10 MiB for Sandbox and Native Agent PTYs. When filtering or a preview cap shortens complete, finalized output within that bound, AgentLink tries to save the full cleaned output to `output_file` for access via `read_file`. If saving fails, `output_warning` reports the line or byte cap and the failed save unless only the caller's filter shortened the display. Running commands and captures beyond the bound omit `output_file` and report `output_complete`, `output_finalized`, total/retained/dropped byte counts, and whether line counts describe complete or retained output. While a command is running, byte counts describe the retained snapshot observed so far and can grow or be replaced by finalized spool totals when the command completes. Use `output_head`, `output_tail`, or `output_grep` to customize filtering.

The **Approve for Me** button above the chat input selects AgentLink's sandbox-first command preset with an automatic Guardian reviewer and enables session-scoped writes. While that complete policy is active, `write_file` and `apply_diff` can write beneath the operating system's canonical temporary roots (including the per-user temp root and `/tmp` aliases on macOS) without a separate outside-workspace approval. Manual modes still prompt, and protected instruction/memory files, `.env*`, credential stores, authenticated CLI configuration, unresolved paths, and symlink escapes remain human-reviewed. Turning session writes back to **Prompt** disables Approve for Me; while Approve for Me remains active, both settings survive mode switches, whereas ordinary session writes reset to Prompt on a mode switch. Reloading may restore an existing session's valid approval policy, but creating a new chat always starts with Approve for Me off and never carries session-scoped approval authority forward. With Approve for Me off, default commands use the native terminal and the ordinary command-card/rule flow. With it on, routine commands run in the verified baseline sandbox without a model call. Recognized project verification commands such as tests, builds, lint, formatting, and type checks are auto-approved only after AgentLink has prepared the verified baseline sandbox with default permissions; explicit prompt rules, environment overrides, inline files, additional permissions, native execution, install/publish/deploy operations, and unknown project scripts still require their normal review unless a complete matching Allow command rule already authorizes the invocation. Routine development commands — recognized read-only inspections, version checks, project toolchain runs, workspace-bounded `mkdir`/`mv`/`cp`/`touch` operations — are also auto-approved deterministically on the default route without a Guardian model call when no environment overrides, inline files, forced or escalated execution, retained Guardian denial, or interrupted review circuit applies. Routine Git publishing is approved the same way, so agents decide when to commit and open PRs: `git add`, `git commit`, `git switch <branch>`, `git switch -c`/`git checkout -b`, `git fetch`/`git pull` from a configured remote, a non-force `git push` to a configured remote (including the default branch), and `gh pr create`. Because the sandbox keeps Git metadata read-only, these Git workflow commands (optionally chained with read-only inspections) are also approved without Guardian on native escalation. Force pushes (`--force`, `-f`, `--force-with-lease`, `+refspec`), ref deletion (`--delete`, `:refspec`), `--mirror`, tag pushes, URL destinations, Git global overrides, work-discarding Git operations, other network-reaching, destructive, privileged, unrecognized, and install/publish/deploy commands keep the full Guardian review. Commands that request an additional sandbox capability or native host authority, plus dangerous commands that require review, are evaluated against the exact command, user objective, classification, prepared route, bounded recent evidence, and host-measured filesystem evidence: the bounded contents (or metadata, outside the workspace and temp roots) of script files the command would execute, and resolved location, type, size, entry-count, and sample-name facts for `rm`/`rmdir` deletion targets, so a wrapper script is judged by its body and a bounded delete of generated artifacts can be allowed on its merits. Guardian also reviews supported outside-workspace reads/writes; these grants are bound to the current session, policy, canonical targets, operation parameters, and complete bounded write proposal, then consumed once immediately before use. While Approve for Me is active, `switch_mode` changes modes immediately without Guardian or user approval. The agent is instructed to use it instead of asking for mode-switch or plan-approval consent — in architect mode it proceeds to implementation once the plan is self-reviewed — while still asking questions when it genuinely needs your input. Invalid output, provider errors, cancellation, timeout, protected/secret paths, incomplete evidence, or policy/action drift falls back to the normal human approval surface for actions that still require review. Command handoff uses the ordinary command card: **Run** participates in the same session-scoped recent-approval TTL, while **Save Rules & Run** can create session/project/global command policy. Guardian never creates persistent path, write, project, or global trust rules. Three consecutive reviewed denials, or ten of the last fifty, pause further automatic review and hand the circuit-tripping action to the ordinary command card with its Guardian evidence; later commands in the turn also use that direct human path. The most recent ten denied exact command actions may be re-reviewed once; they are never force-approved, and a direct human approval of the same exact action clears its retained denial. The reviewer has no tools, and one-shot grants do not transfer to another action or child agent.

Command policy rules use one decision model whether **Approve for Me** is on or off. An `allow` rule runs matching commands without another command approval card, `prompt` always asks, and `forbidden` rejects; stricter matching rules take precedence. **Exact**, **prefix**, and **regex** are match strategies, not separate authority classes, and legacy command rules with no stored decision are interpreted as `allow`. A complete Allow rule authorizes a matching invocation across its requested Protected Terminal, additional-permissions, managed-network, or native route, plus its environment overrides, inline payloads, and validator forcing; those details remain visible in the audit. It does not bypass review for an unseen network destination or the mandatory human card for a post-launch sandbox recovery. Compound commands skip approval only when every safely parsed, wrapper-expanded segment is allowed. Prompt and Forbidden rules, malformed or unsupported input, protected paths and metadata, read-only/delegation boundaries, and route/policy drift still stop execution. Broad shell/interpreter/wrapper prefixes are never suggested automatically; manually entering one remains possible but shows a persistent warning and requires explicit modal confirmation in the command-palette flow. The approval card and rule editor expose **Allow**, **Prompt**, and **Forbidden** with session/project/global scopes. The command-palette and Trusted Commands creation flow adds Project or Global **Allow** rules, which can then be edited.

Every execution-eligible command is bound to one exact prepared terminal route. With Approve for Me off, `"use_default"` prepares the native terminal; with it on, it prepares the sandbox after the packaged helper passes behavioral attestation on supported local macOS hosts, and on local Linux hosts that pass the bubblewrap check (see [Linux command sandbox](capabilities.md#linux-command-sandbox); Linux loopback is private to each command). Approve-for-Me sandbox routes allow loopback client connections and route public networking through AgentLink's attributed proxy; private/LAN/link-local/metadata/special destinations remain blocked. Public destinations pause before the numeric dial for exact destination approval, including redirects and later sockets, even when a command Allow rule covers the command itself. Under Approve for Me, unmatched destinations now receive Guardian review (optionally Jev first), with allows for bounded task-authorized destinations (saved as exact session-scoped destination rules so the same site is not reviewed again in that chat) and human fallback for high/critical risk, denials, uncertainty or unavailable review. Explicit network Prompt/Forbidden rules and private-address blocking remain authoritative. See [approval capabilities](capabilities.md#approvals). The sandbox also allows normal development reads and workspace/temp writes, protects AgentLink and repository control metadata, and reports structured capability denials. Sandbox commands preserve normal HOME and receive per-command writable `XDG_CACHE_HOME`, `GOCACHE`, `GOLANGCI_LINT_CACHE`, and canonical `npm_config_cache` paths; these caches are cold and deleted after the process tree finishes. Reviewed explicit overrides are supported for Go/GolangCI and npm cache entries without granting writes to their targets. For npm, per-command case-insensitive env aliases win, equal aliases collapse and conflicting values fail before launch with `conflicting_npm_cache_overrides`. Equally empty aliases also select sandbox storage, matching npm. Otherwise private storage replaces inherited and shell-policy aliases and `.npmrc` cache settings only. npm's CLI `--cache` retains normal precedence; other configuration, authentication, network approvals and filesystem restrictions remain unchanged. See [npm cache preparation and recovery](tools.md#run-and-inspect-commands). The default `agentlink.terminal.environmentPolicy` matches Codex by inheriting all host environment variables, including credential-like names; helper-reserved proxy, loader, and VS Code IPC variables remain host-controlled. Configure `exclude` or `includeOnly` when a stricter environment is required. Use `"with_additional_permissions"` with `additional_permissions.network.allow_local_binding: true` and a non-empty `reason` for TCP listeners or macOS UDP binds. Mediated public networking remains available unless `additional_permissions.network.disable_public_network` is true. The listener itself receives fresh exact-command capability review; a complete matching Allow rule authorizes the listener capability with the command. On macOS, Seatbelt exposes listener authority as wildcard local binding rather than loopback-only binding; public/private outbound access remains separately constrained. `"require_managed_network"` is the explicit intent for mediated public networking in a sandboxed Approve-for-Me route; manual mode instead uses the native terminal. Network authorization stays destination-specific: AgentLink's authenticated host proxy normalizes and resolves each HTTP, HTTPS CONNECT, and SOCKS destination, rejects blocked address classes, then pauses before the numeric dial. The network approval card can allow the paused socket once or save an exact session/project/global destination rule. For encrypted HTTPS/TCP traffic that remains managed, the reviewer cannot see paths, payloads, credentials, response bodies, or redirect targets. Cancellation, timeout, policy/rule drift, stale identity, invalid decisions, missing duplex mediation, and proxy/helper closure all reject the pending managed dial. Use `"require_escalated"` only when the command must run outside the sandbox; an uncovered command opens the standard command approval card.

A classified sandbox capability denial may trigger one correlated escalated retry when the requested capability can represent the failure safely. If the sandbox command already launched, the retry is a second execution: AgentLink opens a one-shot human approval card with the denial and first-attempt launch/side-effect evidence. Matching command Allow rules, recent approvals, tier approval, sandbox verification, and Guardian review do not silently authorize that post-launch native replay. The card retains normal rule controls for later ordinary invocations, but saved rules never skip this recovery confirmation. Interactive-prompt termination is not a capability denial and is never eligible for native retry. Results expose `capability_denial`, `retry_lineage_id`, `retry_outcome`, `retry_safe`, and `execution_attempts` so callers can tell whether either attempt launched or may have produced effects. Common response fields also include `terminal_id`, `output`, and `output_file`; timed-out foreground commands that reached the shell's command-start marker return `timed_out: true` and a reusable `terminal_id` for `get_terminal_output`. A Native Agent command that times out before that marker reports `failure_stage: "launch"`, `process_launched: false`, and closes the terminal instead of claiming an unknown process is still running. Watchdog stops return `termination_reason: "interactive_prompt"` plus bounded prompt details. Approved commands include `approval: { by: ... }` (`readonly_policy`, `master_bypass`, `explicit_rule`, `recent_approval`, `sandbox_verification`, `routine_tier`, `tier`, `model_reviewer`, `human`, or `human_edited`) and an audit badge. Guardian approvals include `model`, `outcome`, `risk`, `user_authorization`, and bounded `rationale`. Tier auto-approvals retain `auto_approved: { by: "tier", tier, threshold }` for compatibility.

Recovery responses use one of two `retry_guidance` shapes. Terminal-target recovery returns a string array of exact retry instructions. Handler-level recovery returns `{ code, message, automatic_retry: false, options, prohibited_workarounds? }`. On macOS, the sandbox helper automatically retries the legacy opaque node-pty `posix_spawnp failed` condition once before readiness; because no PID was returned, this retry cannot duplicate command effects. The packaged node-pty runtime reports the specific PTY/spawn stage and macOS error for other launch failures. If both legacy launch attempts fail, `sandbox_pty_launch_failed` confirms `command_sent: false` and `process_launched: false`, then offers an exact same-command retry without switching to native execution. `sandbox_cwd_outside_workspace` asks the caller to add/open the directory as a workspace root, or request native execution when that option is present; native execution still requires a matching native command rule or fresh approval. `sandbox_missing_capabilities` preserves the ordinary failed result and, only for bounded sandbox evidence, suggests the exact missing narrow retry parameters: `temporary_home: true`, local listener binding, or both. npm cache HOME denials can instead return `sandbox_npm_cache_write`: preserve HOME, inspect explicit cache and log overrides and request fresh failed-step review after repair. Disposable HOME is not npm cache recovery. Genuine toolchain trust/configuration failures remain distinct and retain existing reviewed host guidance. Compound commands receive failed-step isolation guidance instead of a blind same-command replay. Listener detection includes direct loopback bind errors and bounded multiline Turbopack internal-worker bind failures. If Turbopack still fails after local binding was granted, `sandbox_capability_unresolved` advises inspection or a separately reviewed native diagnostic instead of repeating the same grant. `sandbox_host_integration` provides reviewed native guidance for recognized process inspection/signaling, tsx Unix-socket denials, mise trusted-config writes, and container-runtime socket denials, including testcontainers and mise-wrapped failures. It never grants Unix IPC or private container sockets. `sandbox_swiftpm_nested_sandbox` is limited to direct `swift build`/`swift test` failures showing `sandbox-exec: sandbox_apply: Operation not permitted`; it offers the exact command with SwiftPM's `--disable-sandbox` added under `require_managed_network`, so AgentLink's sandbox stays in place, preserves `temporary_home` when it was used, and never suggests native escalation. `sandbox_preparation_changed` reports the security-basis fields that changed while the command was being prepared and asks the caller to retry the same command under the current sandbox policy. Predictable Git metadata writers such as `git add`, `git commit`, local `git config` setters for `user.name`/`user.email`, and workspace-root `git init` (optionally followed by a simple `git remote add` and read-only status), including narrow non-init Git-only `&&` chains with supported `status`, `diff`, `ls-files`, author/committer `var`, and `remote -v` inspections, are checked after route preparation but before process launch; when the resolved route is sandboxed and protected `.git` metadata—including the deliberately write-denied absent marker used during repository initialization—requires native execution, AgentLink revokes the prepared lease and returns `capability_code: "protected_git_metadata"` plus exact `require_escalated` guidance instead of launching an attempt that must fail on `.git` or `.git/index.lock`. If sandbox launch instead finds a symlink, hard link, or unsupported node inside a structurally protected tree, `sandbox_structural_protection` reports the protected or unexpected path and node kind, confirms the command never launched, and requires trusted-host inspection and cleanup before retrying. For a hard link, the reported path is the protected file whose link count is unsafe; preserve that file and remove only a verified unintended extra link. AgentLink does not automatically delete or ignore the alias and does not offer native bypass for this integrity failure. Invalid root instruction aliases are omitted consistently from both instruction loading and integrity snapshots while their lexical paths remain write-denied; the sandbox metadata warning names the invalid instruction path. If repository metadata protection cannot be verified safely, the command is rejected before launch without retry guidance. None of these paths broaden authority or retry automatically. `managed_network_ssh_git_transport` asks the caller to use HTTPS with `require_managed_network`, or make a separately reviewed `require_escalated` SSH request. `managed_network_tls_trust` recognises direct or all-`gh` certificate-verification failures, a `gh` step in a mixed chain or review loop when failure output identifies a GitHub HTTP request, and Speakeasy failures surfaced directly or through `mise run`, including the macOS `x509: OSStatus -26276` form: repair host/client trust, never disable TLS verification or inject an unverified CA. Compound workflows must isolate the failed step before retrying because earlier generation steps may already have succeeded. `managed_network_proxy_unaware_dns` is limited to direct Node commands with undici-style `fetch failed` plus ENOTFOUND/EAI_AGAIN evidence; it recommends a proxy-aware client or reviewed undici proxy-agent configuration without native bypass. `pnpm_store_mismatch` is limited to direct pnpm commands, reports `ERR_PNPM_UNEXPECTED_STORE`, and includes canonical bounded absolute store paths as evidence when available. It recommends inspection and an explicit store/reinstall choice, never an automatic `.npmrc` pin or destructive cleanup. `native_shell_startup_timeout` confirms the command never launched and offers same-command retry, followed by window reload only if startup repeatedly fails. Pre-launch cwd, protected Git metadata, changed sandbox preparation, and explicit SSH detection return `status: "retry_required"`, `command_sent: false`, `process_launched: false`, and a `failure_stage`. Post-launch capability/SSH/TLS detection preserves the ordinary nonzero command result and adds guidance; it never replays the command automatically.

| Parameter                | Type     | Description                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `command`                | string   | Shell command to execute                                                                                                                                                                                                                                                                                                                                                                               |
| `cwd`                    | string?  | Working directory                                                                                                                                                                                                                                                                                                                                                                                      |
| `env`                    | object?  | Environment variables to merge into the terminal's base execution environment                                                                                                                                                                                                                                                                                                                          |
| `temporary_home`         | true?    | Use a fresh empty writable per-command `HOME`. Requires Approve for Me and sandbox execution; incompatible with `background=true` and `require_escalated`. The host home remains readable by absolute path, and normal user config/credentials are absent.                                                                                                                                             |
| `files`                  | array?   | Throwaway temp files to create for this command. Reference paths with `$AL_FILE(name)`. POSIX shells only; incompatible with `background=true`.                                                                                                                                                                                                                                                        |
| `terminal_id`            | string?  | Reuse a specific terminal by ID. Usually omit for sequential commands so AgentLink can auto-reuse the default terminal.                                                                                                                                                                                                                                                                                |
| `terminal_name`          | string?  | Run in a named terminal. Use a short purpose label (e.g. `Dev server`, `Unit tests`, `Build`) when intentionally creating/reusing a separate terminal.                                                                                                                                                                                                                                                 |
| `split_from`             | string?  | Split alongside an existing terminal, creating a visual group (for intentionally separate terminals).                                                                                                                                                                                                                                                                                                  |
| `background`             | boolean? | Run without waiting for completion. Returns immediately with `terminal_id`. Use `get_terminal_output` to check progress.                                                                                                                                                                                                                                                                               |
| `timeout`                | number?  | Timeout in seconds. Commands confirmed started transition to background state; a Native Agent timeout before command-start confirmation closes the terminal and reports a launch-stage failure.                                                                                                                                                                                                        |
| `output_head`            | number?  | Return only the first N lines of output                                                                                                                                                                                                                                                                                                                                                                |
| `output_tail`            | number?  | Return only the last N lines of output                                                                                                                                                                                                                                                                                                                                                                 |
| `output_offset`          | number?  | Skip first N lines before applying head/tail                                                                                                                                                                                                                                                                                                                                                           |
| `output_grep`            | string?  | Filter output to lines matching this regex (case-insensitive)                                                                                                                                                                                                                                                                                                                                          |
| `output_grep_context`    | number?  | Context lines around each grep match                                                                                                                                                                                                                                                                                                                                                                   |
| `reason`                 | string?  | Short reason explaining why the agent needs to run this command (shown in the approval dialog)                                                                                                                                                                                                                                                                                                         |
| `force`                  | boolean? | Bypass command validation only for false-positive rejections of direct file-reading commands                                                                                                                                                                                                                                                                                                           |
| `force_reason`           | string?  | Required when `force=true`; explain why the validator rejection was a false positive                                                                                                                                                                                                                                                                                                                   |
| `sandbox_permissions`    | string?  | `"use_default"` follows the approval-mode route (native in manual mode; sandbox-first with Approve for Me); `"with_additional_permissions"` requests narrow sandbox capabilities; `"require_managed_network"` explicitly requests mediated public networking; `"require_escalated"` requests native execution. Public sandbox destinations pause for exact review. Boundary requests require `reason`. |
| `additional_permissions` | object?  | For `sandbox_permissions: "with_additional_permissions"`, use `{ network: { allow_local_binding: true } }`. Add `disable_public_network: true` inside `network` to omit the public proxy grant with Approve for Me. This combination cannot run natively.                                                                                                                                              |

`files` entries are `{ name, content, ext?, mode? }`. `name` must match `/^[A-Za-z0-9_.-]{1,64}$/`, `ext` must match `/^[A-Za-z0-9]{1,16}$/`, and `mode` may be `"644"` or `"755"`. Prefer an extension-free logical `name` with `ext` (for example, `name: "body", ext: "md"`); if `name` already ends in the supplied extension, AgentLink does not append it again. AgentLink writes these files under the OS temp directory, safely substitutes each `$AL_FILE(name)` token in unquoted, single-quoted, or double-quoted shell contexts, shows bounded previews in the command approval UI, runs the command, then deletes the temp directory. Commands combining inline placeholders with escaped/comment-only placeholders, heredocs, ANSI-C quotes, command/backtick substitution, braced parameter expansion, arithmetic expansion, process substitution, or malformed shell quotes are rejected rather than guessed at. Simple variables such as `$i` are allowed away from the placeholder. Move complex logic into a script, for example `bash $AL_FILE(run.sh) $AL_FILE(data)`. This is intended for ephemeral CLI inputs such as `gh --body-file`, not for creating or editing workspace files.

Example:

```json
{
  "command": "gh pr comment 42 --body-file $AL_FILE(body)",
  "files": [
    {
      "name": "body",
      "ext": "md",
      "content": "Looks good. Preserves `foo` and doesn't break quoting."
    }
  ]
}
```

### close_terminals

With no arguments, `close_terminals` closes all terminals created by AgentLink, including those running commands. Unknown arguments are rejected before any terminal closes. When using `call_native_tool`, put `names` inside `input`.

Use this proactively to clean up dedicated terminals you created for background/parallel work once they are no longer needed. `execute_command` prompts the agent once when the current chat crosses five inactive managed terminals, then re-arms after cleanup drops the count below five. Recently closed terminals retain bounded output, capture metadata, and final exit status for retrieval through `get_terminal_output`; close results exclude terminals whose disposal is still pending.

| Parameter | Type      | Description                                                                                                                                                               |
| --------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `names`   | string[]? | Terminal IDs or names to close (e.g. `["Server", "sandbox-3"]`). A name closes every terminal with that name; use IDs to close one of several. Omit to close all managed. |

### `/worktree` manual parallel setup

`/worktree` creates or reuses a Git worktree, opens it in a new VS Code window, and bootstraps AgentLink in that window with a supplied prompt. It is an explicit user-controlled slash-command flow, not an agent tool: foreground and background agents cannot launch worktrees or select isolated-worktree placement themselves.

The slash command is handled by the extension UI rather than the foreground conversation, so it remains immediately available while that conversation is streaming. With no task arguments it uses a bounded, lightweight setup agent in the Chat Activity Shelf to gather the missing intent; with a positional task or complete flags it proceeds directly to inline **Create & start** / **Create & prefill** confirmation in that shelf panel.

Safety/consent behavior:

- Always shows an explicit approval prompt before creating/opening anything, even if command/write approvals are permissive.
- Approval detail includes destination path, branch, base ref, prompt preview, autosubmit state, dirty-source warning, and existing-worktree reuse details when applicable.
- Denial returns `status: "rejected"` and creates no worktree.
- v1 supports only local `file` workspace folders; remote extension hosts are rejected rather than opening a wrong local path.
- Uncommitted source changes are not copied into the new worktree; new branches are based on committed Git state.

Multi-root workspaces: when the source window has more than one workspace folder, every Git repository behind those folders gets a worktree on the same branch, and the new window opens a generated `<worktree-name>.code-workspace` file (written next to the primary worktree) containing all of them. The `sourcePath` repository is listed first so the child agent starts there; folders inside a repository map to the same subfolder of its worktree; settings, tasks, launch configurations and extension recommendations from the source `.code-workspace` file are carried over. `baseRef`, `worktreePath` and `/review`'s pull request fetch apply to the primary repository; other repositories branch from their own `HEAD`, or reuse the branch when it already exists. Folders outside Git keep pointing at the original folder and are listed as shared in the approval detail. If creating any worktree fails, worktrees and branches created by that launch are removed.

`/review <github-pr-url>` accepts `https://github.com/<owner>/<repository>/pull/<number>` URLs, including copied `/files` or `/commits` views and query/hash suffixes. It requires the current repository to have an HTTPS or SSH fetch remote matching `owner/repository`, fetches `refs/pull/<number>/head` only after approval, creates a uniquely named local branch at that exact commit, opens the child window in `review` mode, and autosubmits a review-focused prompt that asks the agent not to modify the branch unless requested. GitHub's pull ref also supports PRs whose head branch is in a fork. Browser remote users are directed to run the command in VS Code.

| Parameter      | Type     | Description                                                                                                        |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `task`         | string   | Short label for the parallel workstream                                                                            |
| `prompt`       | string   | Initial prompt to autosubmit or prefill in the child AgentLink window                                              |
| `sourcePath`   | string?  | Source workspace/repository path; required in multi-root workspaces                                                |
| `branch`       | string?  | Branch to create/use; defaults to an `agentlink/<sanitized-task>-<id>` branch                                      |
| `baseRef`      | string?  | Git ref to base a new branch on; defaults to current `HEAD`                                                        |
| `worktreePath` | string?  | Absolute or workspace-relative destination; defaults under `<repo-parent>/<repo-name><suffix>/<sanitized-name>`    |
| `mode`         | string?  | Optional child AgentLink mode (`code`, `architect`, `ask`, `debug`, `review`)                                      |
| `autoSubmit`   | boolean? | Defaults to `true`; the approval prompt lets the user approve with autosubmit or approve with the prompt prefilled |

Returns JSON with:

- `status`: `"opened"`, `"rejected"`, or `"error"`
- `worktreePath`, `branch`, `baseRef`
- `intentId` when an intent was written for the child window
- Multi-root only: `workspaceFilePath`, `additionalWorktrees` (`repoRoot`, `worktreePath`, `baseRef`, `reused`), and `sharedFolders` for folders outside Git
- `message` for caveats/errors

Example:

```json
{
  "task": "Try alternate API client refactor",
  "prompt": "In this isolated worktree, prototype the API client refactor and report trade-offs.",
  "mode": "code"
}
```

## Built-in agent orchestration tools

These orchestration tools are available inside AgentLink's built-in agent runtime when the active mode and capability profile allow them.

### spawn_background_agent

Optional `reasoningEffort` selects the native child's effort independently of model routing (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`). Check the chosen model's supported efforts with `list_models`. Explicit effort overrides configured review effort and task thinking-budget defaults; omission preserves existing defaults. In VS Code, invalid or unsupported values refuse the spawn rather than silently clamping. ACP agents reject the override. The result and background status report the effective effort. See [Delegate work](tools.md#delegate-work) for an example and standalone host differences.

Spawn a background agent that runs in parallel with the current session. Use this for independent research, non-conflicting code/test/docs work, diagnostics, alternative approaches, and quick or thorough reviews.

Good examples:

- foreground implements production code while a background agent owns separate test files
- foreground follows the leading debug hypothesis while a background agent checks an alternate hypothesis
- foreground edits the core change while a background agent checks docs/browser parity/downstream call chains
- foreground coordinates multiple independent lanes, then integrates completed results

For writable background work, declare `ownedPaths` and `forbiddenPaths`, and describe allowed commands/tests and conflict handling in `message`. When either structured path field is supplied, the child receives the exact lists and execution root in its initial task handoff, including image-bearing and review tasks. Native handoffs identify these as dispatch-level path restrictions; external ACP handoffs label them advisory rather than claiming native enforcement. Delegated relative paths are compared canonically across all open workspace roots; relative tool targets use the execution root. Paths denote files/directories, not globs, and forbidden scopes retain precedence. An empty ownership list adds no path restriction but grants no tool or write permission. Native writable spawns are preflighted against the authority the child inherits: an `ownedPaths` entry outside every workspace root that no inherited path-trust or write rule can reach is rejected before the child starts (`write_scope_unavailable`), and one covered only by narrower rules returns `writeScopeWarnings`. Read-only delegations, ACP agents and in-workspace scopes are not preflighted.

Steering, conversation, and coordinator replies do not alter the configured ownership scope. If work needs another path, the coordinator must perform it or create a new delegation with the appropriate scope. Existing mode, profile, approval, and workspace restrictions remain in force; ownership is not a shell sandbox. The handoff is retained in the child transcript on VS Code and browser workspace surfaces, without adding a browser write endpoint.

While the foreground (or another ancestor) holds the agent-tree mutation lease, a native writer child that declares `ownedPaths` may still run concurrently: its writes are enforced to that scope at tool dispatch, and the coordinator only serializes it against overlapping delegated scopes and checkpoint capture/revert operations. Writers that do not declare `ownedPaths` — and ACP writers, which cannot be path-scoped — wait for the ancestor's turn to finish or must use a read-only profile; the rejection message states this explicitly.

For review delegations, keep `message` to a concise intent/risk summary and use `reviewScope` for the target. `working_tree`, `files`, and `commit_range` are compact live selectors: AgentLink validates their workspace roots and paths at spawn, then the reviewer inspects current workspace state when it starts. Queued reviews may therefore see later or unrelated concurrent edits; the foreground coordinator decides which findings belong to its work. `working_tree` defaults to unstaged tracked changes plus untracked files and supports state/path filters; `files` requires every selected target to exist as a regular file at spawn and revalidates it when queued work starts, and may span open roots; `commit_range` runs a scoped read-only Git diff. Git selectors stay within one root and may use `root` in multi-root workspaces. `excludePaths` tells the live reviewer what to omit. `diff` is the explicit immutable escape hatch for bounded caller-supplied hunks and has a 1 MB limit. The runtime stores a normalized target summary—or the concise review message when no structured scope was supplied—and supplies it as `reviewedScope` when the reviewer omits that optional field. `emptyDiff` remains required to distinguish an empty live diff/range from a clean review. Native and ACP `review_*` tasks share the same default `review-only` permission profile and `review_findings` result contract unless the caller explicitly overrides them. Envelope extraction tolerates fenced or bare JSON and normalizes synonym severities, workspace-contained absolute paths, and invalid line values; genuinely missing envelopes preserve raw output with `expectedResultIssue`.

| Parameter         | Type         | Description                                                                                                                                                  |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `task`            | string       | Short label shown in UI                                                                                                                                      |
| `message`         | string       | Full instruction for the background agent, including scope boundaries for writable work                                                                      |
| `mode`            | string?      | Optional mode override (`code`, `architect`, `ask`, `debug`, `review`)                                                                                       |
| `model`           | string?      | Optional explicit model override                                                                                                                             |
| `provider`        | string?      | Optional provider preference/constraint                                                                                                                      |
| `taskClass`       | string?      | Routing profile key (e.g. `review_code`, `review_plan`, `readonly-research`, `research`, `debug`, `explore`, `design`, `general`)                            |
| `modelTier`       | string?      | Optional routing tier override (`cheap`, `balanced`, `deep_reasoning`)                                                                                       |
| `imageIds`        | array?       | Specific foreground session images (`image_1`, etc., numbered over the model-visible history) to copy into a native background agent's first message         |
| `useRecentImages` | bool/number? | Copy up to 4 recent foreground images with `true`, or request a count up to 8; includes attachments and image tool results                                   |
| `reviewScope`     | object?      | Live target (`working_tree`, `files`, `commit_range`) or explicit immutable `diff`; supports `excludePaths` and multi-root `root` selection                  |
| `expectedResult`  | string?      | Structured result envelope (`text`, `review_findings`, `patch`, `verification`)                                                                              |
| `budget`          | object?      | Optional deliberate resource limit (`maxTokens`, `maxToolCalls`, `maxApiTurns`, `maxElapsedMs`, `maxEstimatedCostUsd`, `scope`); omit by default - see below |

Image handoff is available for native in-process background agents. It copies selected base64 image payloads into the background agent's first user turn so UI screenshots and important user-provided references can be reviewed directly. Image ids are numbered over the model-visible history (`image_1`, `image_2`, …), and the spawn result echoes an `attachedImages` manifest (`id`, `name`, `mimeType`) so the coordinator can verify the intended captures were attached before relying on a visual review. If a configured default or review ACP backend is selected automatically, an image-bearing spawn falls back to native and reports `fallbackUsed: true` with the reason. An explicit `provider: "acp:<id>"` remains authoritative and rejects images instead of silently changing backend.

Background agents have no automatic time, token, cost, tool-call, or model-turn budget, for any task class or model tier. Elapsed time and resource use are not treated as evidence that work should end: the foreground coordinator judges progress. It uses `get_background_status` (phase, current tool, `streamingPreview`, timings, and resource usage) and, when that is not enough to tell useful progress from a rabbit hole, steers the agent with a brief progress question such as "what have you established, what material question remains, and what will your next step resolve?". The agent answers without finalizing and keeps working; its reply shows in `streamingPreview`. The coordinator then lets it continue, supplies missing evidence, redirects it, asks for its best result now, or stops it. Review wording never silently upgrades the tier; reviews default to balanced. Explicit `modelTier`, model, provider, and machine-scoped review target/effort settings remain authoritative.

A caller may still pass an explicit `budget` when the user asked for a specific limit. An explicit budget never injects wrap-up messages; the run is stopped as `budget_exhausted` with partial output preserved at its hard boundary: 1.5× the value for reviews and 3× otherwise. Review token and cost caps are ignored. `warningThresholdRatio` is deprecated and ignored. The shared Agent Fleet row in VS Code and browser remote exposes one-click **Wrap up**, custom steer, pause, and stop controls; wrap-up reuses the ordinary steering path and asks the agent to stop investigating and return its best current findings. If a native `review_findings` run returns no result, the engine silently retries the first empty response once, then makes up to three finalization-only requests. Those requests advertise only `set_task_status`, forbid further investigation, and ask the reviewer to package existing evidence; empty, prose-only, or invalid finalization responses consume the same bounded attempt allowance. Finalization requests and `set_task_status` remain observable but do not spend review API-turn or tool-call allowances. For native session-scoped reviews with an explicit budget, the engine owns API/tool hard-stop handling so the boundary response can transition into finalization; manager enforcement remains authoritative for elapsed time and shared subtree/goal budgets. Cancellation remains authoritative, and exhausted finalization attempts resolve through the ordinary incomplete-expected-result path with partial output preserved. Ordinary tool calls count only after a provider response commits successfully. `npm run telemetry:sessions` reports review backend, target kind, complete shared-brief bytes, separately embedded inline bytes, the router-resolved model tier, tool calls, reported input tokens, findings, and budget exhaustion; ACP internal model turns remain opaque and are not inferred from the single ACP prompt completion.

Returns structured JSON including:

- `sessionId`
- `resolvedMode`, `resolvedModel`, `resolvedProvider`, `reasoningEffort`
- `taskClass`
- `routingReason`
- `fallbackUsed`
- `attachedImages` (`id`, `name`, `mimeType`) when images were handed off

Automatic routing avoids providers and ACP agents that recently failed a background run before doing any work (expired auth, exhausted credits, startup failure) for ten minutes, so an immediate retry lands on a working provider; an explicit `provider`/`model` request always wins. Zero-turn availability failures are reported with `agentRetryable: true` since no work is lost by retrying.

### get_background_status

Non-blocking status check for a background session.

| Parameter   | Type   | Description                             |
| ----------- | ------ | --------------------------------------- |
| `sessionId` | string | Background session id from spawn result |

Returns JSON with:

- `status`, `currentTool`, `displayStatus`, `done`
- `streamingPreview` for running sessions when available
- `resolvedMode`, `resolvedModel`, `resolvedProvider`, `reasoningEffort`, `taskClass`
- `phase`, `phaseStartedAt`, `startedAt`, `lastProgressAt`, `elapsedMs`, `idleMs`
- `resultState` (`running`, `completed`, `incomplete_expected_result`, `failed`, `cancelled`, `budget_exhausted`, `interrupted`, or `authorization_lost`)
- `terminalReason`, `retrySafe`, and `agentRetryable` for terminal sessions
- `requestStartedAt`, `requestElapsedMs`, and `retryAt` while a provider request or retry is active
- `toolCalls`, `tokenUsage`, `apiTurns`, `budget`, and `budgetUsage`
- `canSteer` and `canKill`, so a coordinator knows which control is currently valid
- durable `partialOutput` when `done=true` and useful output was captured

`elapsedMs` is total runtime after leaving the queue; `idleMs` is the time since the latest provider, text, or tool progress event. A high elapsed time alone is not a hang. When progress has gone quiet and the partial result is already useful, steer the agent to stop using tools and return its best findings. Steering is delivered only at a safe boundary, so kill the agent if the instruction cannot be delivered and waiting is no longer worthwhile.

All background-management tools (`get_background_status`, `get_background_result`, `steer_background_agent`, `kill_background_agent`, `detach_background_agent`) require the exact `sessionId` from the spawn result. A mistyped id that unambiguously prefixes (or extends) exactly one loaded background session id is tolerantly resolved to that session; anything else fails with `background_session_not_found`, reported as `displayStatus: "Not found"` with `retrySafe: true` (distinct from an authorization loss) and an error that lists the caller's loaded background agents so the id can be corrected.

### get_background_result

Block until a background session finishes. Successful runs return the expected final response. Terminal runs that failed, were interrupted/cancelled, lost authorization, or omitted a required structured envelope return JSON containing:

- `status`
- `terminalReason` — `background_session_not_found` distinguishes a target that is not loaded in this window (for example, not restored with the current foreground session) from a genuine `outside_caller_subtree` authorization loss
- `retrySafe` — whether calling `get_background_result` again is safe and stable
- `agentRetryable` — whether the provider/engine classified the run itself as retryable
- `expectedResultIssue` — for `incomplete_expected_result`, which envelope validation failed
- `recovery` — when `agentRetryable` is false, what the coordinator may do next: it separates side-effect retry safety from retry permission, and for a blocked or refused run states that no agent-side recovery exists
- `partialOutput` when substantive output was captured before termination (always present for `incomplete_expected_result` so the raw response stays recoverable)

A valid `set_task_status` result or parsed expected-result envelope remains authoritative even if the provider disconnects immediately afterward. Required structured output such as `review_findings` cannot be reported as a clean completion when only progress prose was produced. Persisted foreground sessions automatically restore their background tree so the original parent can retrieve durable child results after reload; inactive restored trees are pruned when another foreground is selected.

Native reviews receive up to three finalization-only attempts with only `set_task_status` available when they hit the provider's output-token limit or stop without a final result. This applies to both text and structured reviews, without requiring a budget warning. Empty responses receive one transient retry before finalization. These requests use the evidence already collected and do not consume review work allowances. Truncated tool calls are not executed and receive skipped results in history. Reviewers must return a concise result or explicitly report `blocked` with partial findings and unreviewed scope, not claim an unfinished review is clean. Text completion requires a non-empty `result: {type: "text", text: "..."}`. Missing results, progress-only native reviews, and exhausted recovery remain incomplete rather than successful. Foreground output-limit stops and provider safety refusals do not trigger review recovery. Explicit unsuccessful ACP stops override any partial envelope; native refusal and unrecovered output-limit stops retain their reason and partial output. Lightweight review prompts remain lightweight across policy, mode, and model rebuilds.

When a background agent returns images, `get_background_result` includes image content blocks alongside the text result. Generated images render inline in the calling chat and remain available in the background transcript. ACP image output accepts PNG, JPEG, GIF, and WebP payloads up to 10 MB each, with at most 8 images retained per result.

A background agent blocked in `get_background_result` releases its own fleet concurrency slot while it waits, so a parent waiting on a queued child cannot deadlock the fleet: the freed slot lets queued work (typically the awaited descendant) start. The parent resumes as soon as the result arrives, which may briefly exceed the concurrency limit; the scheduler starts nothing new until active counts drop back under it.

The wait is also interruptible by the user: when a queued message is interjected into the waiting session (or a blocked background parent is steered), `get_background_result` returns early with `status: "wait_interrupted"`, `reason: "user_message_pending"`, and `retrySafe: true` instead of blocking until the background agent finishes. The background agent itself is untouched and keeps running. The waiting agent handles the pending message first and then calls `get_background_result` again when ready to block, so user instructions no longer sit behind a long-running background wait.

| Parameter   | Type   | Description                             |
| ----------- | ------ | --------------------------------------- |
| `sessionId` | string | Background session id from spawn result |

### kill_background_agent

Stop a running background agent and return any partial output collected so far.

| Parameter   | Type    | Description                                    |
| ----------- | ------- | ---------------------------------------------- |
| `sessionId` | string  | Background session id to stop                  |
| `reason`    | string? | Optional reason recorded with the cancellation |

### steer_background_agent

Queue a course correction for delivery at the next safe tool boundary. This cannot interrupt an in-flight provider request or tool call.

| Parameter   | Type   | Description                                                                     |
| ----------- | ------ | ------------------------------------------------------------------------------- |
| `sessionId` | string | Background session id to steer                                                  |
| `message`   | string | Instruction, for example: `Stop using tools and return your best findings now.` |

### set_task_status

Mark the current built-in agent turn's final status. This ends the current response unless another user interjection is already pending and drives the highlighted final marker shown in the chat transcript. Where `ask_user` is available, the agent asks with an `ask_user` card instead of ending the turn to wait, so `waiting_for_user` is not offered and a call using it is rejected with that guidance. Hosts without `ask_user` (the Assistant, and background agents limited to a tool profile) keep `waiting_for_user` for when no remaining approved, in-scope work can proceed without actual user input or permission; it cannot be paired with `continueLabel` or `continuePrompt`, and legacy waiting cards hide next-step actions. With Auto Continue enabled, finish remaining safe in-scope work first; do not expand scope or treat a suggested next step as permission. If a built-in agent otherwise ends naturally without calling the tool, has no unfinished todos, and has no queued user message, AgentLink gives it one private reminder to set the truthful status without repeating completed work. The reminder is bounded to one attempt; an ignored reminder leaves the turn unmarked rather than synthesizing completion. Unfinished todos continue through the separate todo recovery path and do not auto-resume after this tool. To answer an interjected question and then resume earlier work, use ordinary visible assistant text instead.

| Parameter        | Type     | Description                                                                                                                                                                                                                                                            |
| ---------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`         | string   | Required final status: `completed`, `blocked`, or `cancelled`; `waiting_for_user` only on hosts without `ask_user`                                                                                                                                                     |
| `summary`        | string?  | The turn's final message, shown in the final-status card. Contains the complete response, not a recap of earlier text.                                                                                                                                                 |
| `continueLabel`  | string?  | Optional button label for a clear continuation action; invalid with `status: "waiting_for_user"`                                                                                                                                                                       |
| `continuePrompt` | string?  | Optional prompt added to the composer for review and editing when the continuation action is clicked; invalid with `waiting_for_user`. Write it as a neutral next step, not as user approval; Auto Continue sends it to the model labelled as the agent's own proposal |
| `completeTodos`  | boolean? | With `status: "completed"`, mark all current todos completed without a separate final `todo_write` call                                                                                                                                                                |

The summary is the single home for the turn's final response: the agent puts the full answer, findings, or change report there instead of writing it as text first and then restating it, so the last thing in the transcript is the complete response. It is sized to the content: one sentence for a tiny answer, a full structured breakdown for detailed explanations or non-trivial work, and never a terse “Done.” For code changes, include what changed, why it matters, validation results, skipped checks with reasons, and concrete caveats or handoff notes. In VS Code, completed markers get a default Continue action and Auto Continue may continue them, subject to the no-progress guard and continue limit (`agentlink.autoContinueMaxTurns`, default 25); blocked, waiting and cancelled markers do not. Legacy waiting cards have no next-step action. The CLI's completed marker can be continued with `Ctrl+N`. Keep the result final; avoid open-ended questions or generic offers for more help. Use `completeTodos: true` only when the existing todo list accurately represents finished work.

The standalone CLI and the Assistant offer the same tool with the same parameters and result. The CLI shows the summary as a final card and puts the continue prompt in the composer on `Ctrl+N`. The Assistant shows the card on its reply, and a final status still stops its Auto Continue. This differs from VS Code, where Auto Continue may continue a `completed` status subject to the no-progress guard and continue limit (`agentlink.autoContinueMaxTurns`, default 25). They have no background `result` envelopes, elapsed time, Work summary, default Continue action, or missing-status reminder.

### ask_user

Ask the user one or more structured questions and wait for responses before continuing. Every call must include visible context in top-level `context` or at least one `questions[].context`. Preceding assistant messages are intentionally not considered: the rendered question card and restored session must remain understandable on their own.

For native background agents, `ask_user` is mediated by the root foreground coordinator instead of immediately showing a human-facing card. The coordinator receives the complete structured request in its own turn and answers from its task, delegation, and workspace context when it can. If the answer genuinely needs human judgment or human-only information, the coordinator calls `ask_user` itself; only that escalated question is shown to the user. Detached agents or sessions without an available foreground coordinator fall back to the direct human question flow.

| Parameter   | Type       | Description                                                                       |
| ----------- | ---------- | --------------------------------------------------------------------------------- |
| `context`   | string?    | Brief shared context that applies to every question                               |
| `questions` | question[] | Questions shown to the user in a structured UI; prefer per-question context below |

`question` objects support:

- `id`, `type`, `question`, and optional visible `context`
- `options` and `recommended` for choice questions; `recommended` exactly matches the option label and displays a **Recommended** badge. It also works with `yes_no` (use `Yes` or `No`), `confirmation` (including custom labels), and `scale` (use the numeric value as a string, such as `"4"`).
- `confirmation` for a direct two-button decision that submits immediately without a separate acknowledgement or Submit/Cancel controls; it defaults to `Yes`/`No`, or accepts exactly two distinct `options` strings as custom button labels, with the selected label returned as the answer
- `scale_min`, `scale_max`, `scale_min_label`, `scale_max_label` for scale questions
- `allowBlank` for `text` questions when an intentionally empty response should be submittable
- `modeSwitch` on exactly one `multiple_choice` question to combine a user choice with mode-change consent; the result includes `modeSwitched` when a mapped choice switches modes

Use this when the agent needs explicit confirmation or a bounded choice rather than guessing.

### respond_to_background_question

Resolve a pending structured question that was delegated to the root foreground coordinator. AgentLink supplies the opaque request ID and question IDs in an internal background-question interjection. Ordinary assistant text does not unblock the waiting background agent.

| Parameter    | Type   | Description                                                         |
| ------------ | ------ | ------------------------------------------------------------------- |
| `request_id` | string | Exact opaque request ID from the background-question interjection   |
| `answers`    | object | Complete answer map keyed by the supplied question IDs              |
| `notes`      | object | Optional extra note per question ID, matching `ask_user` note shape |

### switch_mode

Request a switch of the current built-in agent mode. The user must approve the switch.

| Parameter | Type    | Description                                                      |
| --------- | ------- | ---------------------------------------------------------------- |
| `mode`    | string  | Target mode slug (`code`, `architect`, `ask`, `debug`, `review`) |
| `reason`  | string? | Short explanation shown in the approval UI                       |

### todo_write

Create or replace the built-in structured task list used to track progress on multi-step work.

| Parameter | Type   | Description                                                   |
| --------- | ------ | ------------------------------------------------------------- |
| `todos`   | todo[] | Complete task list, including completed and in-progress items |

Use this for larger tasks that benefit from explicit progress tracking. The list is user-visible execution state: keep exactly one current item in progress, mark work complete immediately after it is achieved and verified, and update the list in the same transition before starting the next item. Tool calls, edits, commands, and response text do not update it automatically, so the agent must call `todo_write` at each real task transition. Reconcile descriptions and statuses after scope changes, condensation, or resume; stale pending status is bookkeeping to repair, not a reason to repeat completed work. Preserve unfinished items unless they leave the user's scope or are explicitly superseded. Every item's `id`, `content`, and `activeForm` must contain non-whitespace text. When the top-level list exceeds 10 items, keep every unfinished item and the 3 most recent ordinary completed items (excluding the history summary), then replace earlier completed items with one concise completed summary using the reserved id `completed-history`. Reuse and update that summary as history grows; it should state the represented task count and outcomes. Nested subtasks do not count toward this limit, and replaced details are omitted rather than retained as children. When finishing a turn and the current todo list should all be complete, prefer `set_task_status` with `status: "completed"` and `completeTodos: true` instead of a final `todo_write` call whose only purpose is marking todos complete.

The result reports completed, in-progress, and pending counts. Blank or otherwise malformed rows are ignored and return model-visible correction guidance. If unfinished work has no current item, or more than one item is marked in progress, it also asks the model to reconcile the complete list before continuing. It requests cleanup when an oversized top-level list has older completed items that can be folded into the history summary.

## Built-in MCP client tools

These are available to the built-in AgentLink chat when it connects out to other MCP servers from project/global MCP config. Connected MCP servers may also request user input through MCP elicitation. Form requests use the same validated controls in VS Code chat and VS Code-backed browser sessions; URL-mode requests are surfaced as explicit, approval-gated browser-flow prompts in those surfaces. Concurrent form requests are queued and stale responses cannot resolve another request.

### find_mcp_tools

Discover tools exposed by currently connected MCP servers.

Use this when MCP tool schemas are progressively disclosed through a compact catalog instead of all being included in the main provider tool list.

| Parameter        | Type     | Description                                                                                           |
| ---------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `query`          | string?  | Case-insensitive search over server name, tool name, and description                                  |
| `server`         | string?  | Restrict results to one MCP server name                                                               |
| `includeSchemas` | boolean? | Include full input schemas for matching tools; defaults to `false`                                    |
| `schemaLimit`    | number?  | Max returned tools that include schemas when `includeSchemas=true`; defaults to 1 and is capped at 20 |
| `limit`          | number?  | Maximum tools to return; defaults to 50 and is capped at 200                                          |

Response details:

- `tools[]` contains `{ server, tool, name, description }`, plus `input_schema` for the top `schemaLimit` matches when requested. In VS Code workspace sessions, `read_only: true` marks tools the server explicitly annotates read-only; only those can run inside `compose`.
- `name` is the prefixed runtime tool name (`server__tool`); `tool` is the bare tool name to pass to `call_mcp_tool`.
- `totalMatches` and `truncated` indicate whether more matches were available.
- `schemaCount` and `schemaLimited` indicate how many full schemas were included and whether additional returned tools had schemas omitted.

### call_mcp_tool

Call a tool on a connected MCP server after discovering it with `find_mcp_tools`.

This uses the same approval policy as directly exposed MCP tools, including session/project/global tool or server approvals. The response preserves MCP `structuredContent` in canonical result data, exposes it to the model when no equivalent text block exists, retains protocol metadata, and marks server-declared `isError` results as tool failures without discarding their corrective content. MCP request timeouts and connection closures return structured errors with an unknown completion state and are not safe for automatic retry.

Inside `compose`, `call_mcp_tool` is a child only for tools whose connected server annotates them read-only (`read_only: true` in `find_mcp_tools`). Any other target fails the whole script before a child runs. A read-only tool that would need an approval prompt returns `interaction_denied`, so `toolAllSettled` keeps its siblings; call it directly once to approve it, and later compose calls can use a session, project, or global approval. Child data is the tool's structured content, otherwise its parsed JSON text block, plain text, or an array for several text blocks. Image output is rejected. Children for servers without concurrency support run one at a time.

| Parameter | Type   | Description                                      |
| --------- | ------ | ------------------------------------------------ |
| `server`  | string | MCP server name                                  |
| `tool`    | string | Bare MCP tool name without the `server__` prefix |
| `input`   | object | Arguments object to pass to the MCP tool         |

### list_mcp_resources

List resources exposed by currently connected MCP servers.

This is useful from the built-in agent when an MCP server publishes documentation, files, or other browseable resources.

| Parameter | Type    | Description                                            |
| --------- | ------- | ------------------------------------------------------ |
| `server`  | string? | Only list this server's resources. Omit for every one. |

### read_mcp_resource

Read an MCP resource by server name and resource URI.

| Parameter | Type   | Description     |
| --------- | ------ | --------------- |
| `server`  | string | MCP server name |
| `uri`     | string | Resource URI    |

### list_mcp_prompts

List prompt templates exposed by connected MCP servers.

| Parameter | Type    | Description                                          |
| --------- | ------- | ---------------------------------------------------- |
| `server`  | string? | Only list this server's prompts. Omit for every one. |

### get_mcp_prompt

Fetch a specific prompt template from an MCP server.

| Parameter   | Type    | Description                   |
| ----------- | ------- | ----------------------------- |
| `server`    | string  | MCP server name               |
| `name`      | string  | Prompt/template name          |
| `arguments` | object? | Optional prompt template args |

### Background routing and review mode

AgentLink includes static routing policy for background agents (`src/agent/backgroundModelRouting.config.json`) with explainable outcomes.

- **Default behavior**: non-review tasks stay on the foreground model when policy says `useForegroundModelByDefault`.
- **Provider admission**: streaming agent turns and native web tool requests share a provider-aware scheduler. All requests consume the same per-provider capacity (24 active request slots by default, configurable with `agentlink.provider.maxConcurrentRequests`); when saturated, foreground sessions queue visibly with cancellation and are admitted ahead of background and maintenance work. Status-summary requests run only when that provider is otherwise idle. Active requests are not preempted, and lowering the setting lets existing requests finish before enforcing the new limit.
- **Status summaries**: heuristic summaries are the default and make no model call. The optional `agent` and `openai` modes are traced as background-summary activity; same-provider `agent` summaries use maintenance-priority admission.
- **Coordinator behavior**: background agents are intended for parallel lanes. Native background `ask_user` calls are routed first to the root foreground coordinator, which answers them with `respond_to_background_question` from existing task/delegation/workspace context or deliberately escalates with its own `ask_user` when human input is necessary. Under **Approve for Me**, eligible native background command, outside-path read, and in-workspace file-write approvals also go to the root coordinator first. The coordinator may approve or reject only that exact operation once, or escalate it; escalation opens the original standard command/path/write approval card with its normal persistent choices. Coordinator mediation itself does not create a pending human approval, show a card, or trigger status-bar attention—those begin only after escalation. Human-only targets, manual approval mode, specialized/quota write cards, and outside-write fallback go directly to the standard card. While blocked on either question or approval coordination, the agent reports `phase: "awaiting_coordinator"` and the fleet UI says **Waiting on coordinator**. Use `get_background_status` for non-blocking progress and health telemetry while continuing foreground work. Judge quiet runs by `phase` and `idleMs`, not elapsed time alone; steer a useful run to return early or kill one that is no longer worth waiting for. Use `get_background_result` only when ready to block and integrate.
- **Writable lanes**: background agents may write code/tests/docs when delegated a non-conflicting scope and remain subject to normal approval gates. Native children inherit the parent's effective command policy (including **Approve for Me**) plus session-scoped write, path, command, network, and MCP approvals at spawn; later approval-mode changes and newly granted parent approvals are also propagated to active descendants in that tab's agent tree. ACP children receive the same live runtime session snapshot, and inherited write/path authority is reused when an ACP edit request supplies complete structured file locations. ACP read/search permission requests with a determinable target follow the same path-access policy as built-in reads: workspace targets and trusted outside paths are approved automatically, and untrusted outside paths go through the outside-read Guardian and then the standard path-access card (whose saved trust rules persist for later requests). Provider-defined opaque command requests and tool requests with no determinable target still require review. Background agents cannot launch or request worktrees. Child-only grants remain isolated, and revoking parent trust does not interrupt an already-running child. Use explicit owned/forbidden paths in the spawn message.
- **Read-only lanes**: `readonly-research` routes to ask mode with the `readonly-research` tool profile for pure lookup/exploration. Both `readonly-research` and `review` profiles can run classifier-approved, non-mutating shell commands for workspace inspection. Native `readonly-research` children receive `web_search` and `web_fetch` only when those capabilities are enabled by the selected provider and current web-access policy. They may run alongside a foreground writer in the same agent tree and only receive MCP tools whose servers explicitly mark them with `readOnlyHint: true`; unannotated MCP tools are neither advertised nor callable.
- **Review behavior**: review task classes (e.g. `review_code`, `review_plan`) prefer opposite-provider routing when available and use provider-specific model preferences for each tier. Deep-reasoning Codex reviews prefer GPT-6.3 Astra and balanced Codex reviews prefer GPT-6.2 Sol. Configured OpenAI-compatible providers participate through their declared models and capabilities; ACP review backends remain independently configurable.
- **Review tier**: review spawns can explicitly set `modelTier`; otherwise reviews run at the foreground model's tier, so an Opus 5.5 foreground is reviewed by GPT-6.3 Astra.
- **Fallback behavior**: deterministic fallback order is used when preferred candidates are unavailable or unauthenticated. Automatic ACP routes also fall back to native when images require native handoff; explicit ACP provider requests do not.
- **Transparency**: routing decisions are returned by `spawn_background_agent`, logged as `[bg-route]`, and shown in background UI/debug info.

### ACP background-agent backends

AgentLink can optionally run background agents through an [Agent Client Protocol](https://agentclientprotocol.com/) stdio agent instead of AgentLink's native background-agent runtime. This is intended first for read-only research and review lanes where another local ACP-compatible agent can inspect context and report back through the existing background-agent UI.

Configure ACP agents in VS Code settings:

```jsonc
{
  // Keep native AgentLink routing by default, or set this to "acp:<id>".
  "agentlink.background.defaultAgent": "acp:external-reviewer",
  // Optional: use this ACP agent only for adversarial review_* task classes.
  "agentlink.background.reviewAgent": "acp:external-reviewer",

  "agentlink.background.acpAgents": [
    {
      "id": "external-reviewer",
      "label": "External ACP Reviewer",
      // Required when referenced by reviewAgent so same-provider reviews keep
      // AgentLink's native cross-provider routing.
      "provider": "external-vendor",
      "command": "external-acp-agent",
      "args": ["--stdio"],
      "env": {
        // Optional extra environment for the subprocess. Values are redacted in diagnostics.
        "EXAMPLE_API_KEY": "...",
      },
      "initTimeoutMs": 10000,
      "readonlyOnly": true,
    },
  ],
}
```

Routing options:

- Use `"agentlink.background.defaultAgent": "native:auto"` to keep AgentLink's native background routing.
- Use `"agentlink.background.defaultAgent": "acp:<id>"` to make all background spawns default to that ACP backend.
- Use `"agentlink.background.reviewAgent": "acp:<id>"` to replace only the opposite-provider side of adversarial `review_*` tasks with that ACP backend. Set the ACP entry's `provider` family: when it matches the foreground provider, AgentLink keeps native cross-provider routing instead. An explicit native `model` or `provider` on the spawn request always wins over this preference. This setting is ignored when `agentlink.background.reviewTarget` is set — see [Review target](#review-target).
- A foreground agent can target one ACP backend explicitly with `spawn_background_agent({ provider: "acp:<id>", ... })`; this bypasses native background model routing for that spawn.

#### Review target

`agentlink.background.reviewTarget` selects the backend for `review_*` task classes and overrides `agentlink.background.reviewAgent` for matching provider entries. It is **machine-scoped**, so a checked-in workspace setting cannot redirect review code and diffs to a locally configured endpoint.

Each target is one of:

| Target             | Behavior                                                                         |
| ------------------ | -------------------------------------------------------------------------------- |
| `native:auto`      | AgentLink's built-in cross-provider review routing                               |
| `acp:<id>`         | A configured ACP agent, keeping the same-provider fall-through described above   |
| `model:<model-id>` | One registered AgentLink model, used even when it shares the foreground provider |

Use an object keyed by the **foreground** provider ID to pick the reviewer per provider, with an optional `default` entry. Each entry requires `target` and may set `effort`. Unmapped foreground providers use `default`, then the legacy `background.reviewAgent` setting:

```jsonc
"agentlink.background.reviewTarget": {
  "codex": {
    "target": "model:custom-claude-opus-5",
    "effort": "max"
  },
  "openai-compatible:custom-claude": {
    "target": "model:gpt-5.6-sol",
    "effort": "max"
  },
  "default": {
    "target": "native:auto"
  }
}
```

Notes:

- `model:` takes AgentLink's stable **local** model ID (the `models[].id` from `agentlink.openaiCompatible.connections`, or a built-in model ID) — not the upstream wire model ID.
- Provider IDs are the values shown as `resolvedProvider` in background routing, such as `codex` or `openai-compatible:<connection-id>`.
- A model target sets the first choice, even when it matches the foreground provider. Native background runs can switch providers on usage limits as described below.
- `effort` must be one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. It is valid for `model:` and `native:auto` targets, then checked against the resolved model's declared thinking support and allowed efforts. It is rejected for `acp:` targets because ACP agents control their own effort.
- A model target is validated before the agent launches. Unregistered, chat-only (no tool use), unauthenticated, or startup-failure cooldown targets fail the spawn with a message naming the setting. Retired model IDs follow the same migration path as other model settings.
- With `agentlink.background.usageFallback` (machine, default `true`), a usage or rate limit before response output can move a native background run to another signed-in provider. That provider sees the context and may bill for it. The limited provider is avoided for ten minutes when an alternative qualifies. Explicit task model, provider and `foreground` selections stay pinned. Set the switch to `false` for ordinary retries without switching providers.
- Set `"agentlink.background.preferredFallbacks": { "claude-opus-5-5": ["antigravity-gemini-4-neon"] }` to prefer Neon after Opus. Local IDs are tried in order and can cross tiers. Otherwise AgentLink tries the original tier, preferring an independent provider for reviews. Candidates must support tools, required images, thinking and pinned effort. If none qualify, ordinary retry and error handling apply.
- A model-pinned review reports `routingReason: "configured review model target (<model-id>, effort=<effort>)"`, which distinguishes it from a caller-supplied `spawn_background_agent({ model })` override.
- An explicit `model` or `provider` on the spawn request still wins over any configured target. An explicit `reasoningEffort` overrides the configured effort without changing the configured model target.

Runtime behavior:

- ACP agents are launched as local stdio subprocesses with the workspace root as `cwd`.
- Additional VS Code workspace folders are passed as ACP `additionalDirectories`.
- Client capabilities are read-only in this first implementation (`fs.readTextFile=false`, `fs.writeTextFile=false`, `terminal=false`).
- With `readonlyOnly: true` (default), AgentLink resolves `execute` permission requests through a read-only decision ladder instead of prompting for each command: a matching user "forbidden" command rule denies immediately; a matching user "allow" command rule approves immediately without Guardian or manual approval; classifier-approved non-mutating commands whose Claude-style Bash input is constrained to the workspace are also approved automatically; everything else (unrecognized executables, extra input fields, background execution) goes to a separate Guardian reviewer — using the spawning session's model — that approves only commands it judges certainly read-only. Guardian verdicts are cached per command, repeated denials trip a circuit breaker, and an approval card is shown only if the Guardian is unavailable. Write/move/delete requests and unknown tool kinds are always denied — that is the read-only contract. Denials select the ACP `reject` option (instead of a bare cancel) and each allowed/denied/escalated decision is recorded in the session's policy audit and local tool-usage telemetry (`acp_permission_request`).
- With `readonlyOnly: false`, structured file edits covered by inherited write authority are approved automatically; `execute` requests are auto-approved when classifier-safe (certainly read-only, no write lease needed) or covered by a user "allow" command rule (acquiring the workspace write lease first), denied by a "forbidden" command rule, and otherwise routed to the standard approval card.
- In both profiles, `read`/`search` permission requests with a determinable filesystem target (structured ACP `locations`, or a conventional `file_path`/`path` input field) are resolved by the same path-access policy that governs built-in read tools: targets inside workspace roots are approved automatically, outside targets covered by a path trust rule are approved, and untrusted outside targets go to the outside-read Guardian (under **Approve for Me**) and then to the standard path-access approval card, where saved trust rules persist for future requests. Read/search requests with no determinable target — and other opaque tool kinds such as `fetch` — fall back to an "External Agent Tool" approval card labeled with the ACP agent and requested tool.
- ACP text, image content (including tool-result images), tool status, stop reason, and final usage are mapped into AgentLink's existing background status/result UI. Images are persisted in the background transcript and returned to the foreground through `get_background_result`.
- `kill_background_agent` aborts the ACP request and terminates the subprocess.

#### ACP smoke-test checklist

Use this when wiring a real ACP stdio agent:

- Confirm the command starts from a normal terminal and speaks ACP over stdio; avoid commands that print banners or prompts on stdout before ACP JSON-RPC starts.
- Add one `agentlink.background.acpAgents` entry with `readonlyOnly: true` and a short `initTimeoutMs` such as `10000`.
- Set `agentlink.background.defaultAgent` to `acp:<id>` or spawn explicitly with `provider: "acp:<id>"`.
- Start with a read-only/review prompt, for example: “Review this plan and report risks; do not edit files or run commands.”
- Check the background strip/status: `resolvedProvider` should be `acp`, `resolvedModel` should be `acp:<id>`, and the result should appear through `get_background_result`.
- If the run hangs, use `kill_background_agent`; then inspect **View > Output > AgentLink** for `[acp:<id>]` stderr logs and timeout/exit messages.

#### ACP troubleshooting

- **`Unknown ACP background agent "id"`** — the `acp:<id>` reference does not match any `agentlink.background.acpAgents[].id`.
- **Initialization timeout** — increase `initTimeoutMs`, verify the command is installed on VS Code's environment `PATH`, and make sure the ACP agent writes protocol messages to stdout rather than human logs.
- **Completed without output** — the ACP agent reached a stop response without sending `agent_message_chunk` text; check the agent's ACP implementation and stderr logs.
- **Refusal / max token / max turn result** — AgentLink surfaces non-`end_turn` ACP stop reasons in the background result and marks the background session as an error.
- **Permission request rejected** — read-only ACP backends approve commands covered by user Allow rules and classifier-safe non-mutating Bash commands automatically, then route only unmatched ambiguous commands through Guardian review; commands the Guardian judges mutating, writes, deletes, moves, and unknown tool kinds are rejected without approval UI. Check the session's policy audit (fleet panel) for the per-decision reason; repeated denials of the same command are served from the verdict cache and can trip a denial circuit breaker.
- **Native routing unexpectedly used** — confirm `agentlink.background.defaultAgent` is exactly `acp:<id>` or the spawn request uses `provider: "acp:<id>"`.
- **Review ACP routing unexpectedly skipped** — confirm `agentlink.background.reviewAgent` references an ACP entry whose `provider` differs from the foreground provider. Matching providers deliberately fall through to native adversarial routing. Also confirm `agentlink.background.reviewTarget` is unset, since it overrides `reviewAgent` entirely.
- **Configured review model not used** — check the foreground session's provider against the keys in a `agentlink.background.reviewTarget` map (unmapped providers fall back to `default` or automatic routing), and confirm the spawn did not pass an explicit `model`/`provider`. A pinned model that is unavailable fails the spawn with an error naming the setting instead of falling back.

### Background guardrails

Background runs enforce explicit safety limits:

- Configurable concurrent background sessions (extra launches queue until a slot is available)
- Explicitly requested budgets, enforced only at their hard boundary (no automatic budgets)
- Tool profiles such as `review` and `readonly-research` for constrained read-only work
- Foreground cancellation via `kill_background_agent`

When an explicit tool-call/API-turn hard limit is reached, the engine stops dispatching tools and asks for a final answer from the information already gathered. Guardrail events are logged as `[bg-guard]` or emitted as background warnings where applicable.

### Review mode

`review` is a first-class mode across backend/UI/settings and is designed for structured technical review output. It includes terminal commands for tests, build/lint checks, Git inspection, and tools such as `gh`; commands use the normal approval and execution policy. Foreground Review mode exposes `write_file` only for absolute paths inside the host temporary directory, such as Markdown bodies passed to review or approval commands. Normal write approval still applies, and workspace files plus all other edit tools remain read-only. Background agents using the `review` tool profile remain fully read-only.

Expected review output format includes:

- Executive summary
- Findings table (severity/category/location/issue/recommendation)
- Open questions / assumptions
- Recommended next actions

### get_terminal_output

Get retained output and status for a background, detached, timed-out, completed, or recently closed command. Use after `execute_command` with `background: true`, after a foreground command that timed out (`timed_out: true`), or after the terminal UI was closed before you retrieved its final result.

While `get_terminal_output` is waiting, its chat activity card links to the observed terminal and offers the same intervention controls as a running command. **Continue in background** and **Complete** return the retained output seen so far and give control back to the agent without stopping the terminal command. **Cancel** cancels only the output wait; it does not interrupt the observed command. Use `kill: true` when you intend to send Ctrl+C to that command.

If you pass `kill: true`, AgentLink sends Ctrl+C to the terminal and reports whether the process was killed or had already exited.

| Parameter             | Type     | Description                                                               |
| --------------------- | -------- | ------------------------------------------------------------------------- |
| `terminal_id`         | string   | Terminal ID returned by `execute_command`                                 |
| `command_id`          | string?  | Select an exact command instead of the latest retained one                |
| `wait_seconds`        | number?  | Wait up to N seconds for new output before returning                      |
| `kill`                | boolean? | Send Ctrl+C (SIGINT) to kill the running command. Returns `killed: true`. |
| `output_head`         | number?  | Return only the first N lines of output                                   |
| `output_tail`         | number?  | Return only the last N lines of output                                    |
| `output_offset`       | number?  | Skip first N lines before applying head/tail                              |
| `output_grep`         | string?  | Filter output to lines matching this regex                                |
| `output_grep_context` | number?  | Context lines around each grep match                                      |

Live and recently closed results report `state` as `running`, `detached`, `timed_out`, `interactive_prompt`, `completed`, or `unknown_termination`. `exit_code: null` means the command is still running or no exit code was available. Recently closed snapshots retain at most 40 KiB of cleaned and raw output each across the 20 most recent managed terminals.

After a VS Code reload, Native Agent and sandbox background commands can return `historical: true` in the launching session. These records have no output or process control. An observed exit returns `state: completed` with an ISO 8601 `ended_at` timestamp and the `exit_code` if available. Without an observed exit, `state` is `outcome_unknown` and `ended_at`, `exit_code` and `is_running` are all null.

When a background command is still running and the captured tail appears to include an interactive prompt, responses include `blocked_on_prompt: true`, `prompt_detection: "observation_only"`, bounded `interactive_prompt` evidence, and a `prompt_hint`. `get_terminal_output` never auto-terminates a background command. For foreground sandbox or Native Agent commands already stopped by the watchdog, the completed/recently-closed state preserves `termination_reason: "interactive_prompt"` and its prompt evidence.

## Built-in Agent UI Surfaces

AgentLink contributes three main UI surfaces in VS Code:

- **Activity** view in the AgentLink activity bar — active/recent tool calls, indexing status, approval rules, and shortcuts
- **Agent** view in the AgentLink activity bar — built-in chat agent, sessions, slash commands, models, approvals, and background-agent activity
- **Approvals** panel view — focused approval and diff/command review surface

## Sidebar & Approval Panel

The extension provides two webview panels:

- **Activity view** (AgentLink icon in the activity bar) — built-in tool-call activity, index status, rule management, and settings/output/browser shortcuts
- **Approval Panel** (bottom panel by default, or split editor — configurable via `agentlink.approvalPosition`) — interactive approval dialogs for commands, file writes, path access, and renames. Each dialog includes a follow-up message field returned to the agent.

### Tool Call Tracking

Built-in agent tool calls are tracked from start to finish. The Activity view's Tool Calls section lets you intervene in long-running operations:

- **Continue in background** — For `execute_command`: returns control while the terminal command keeps running. For `get_terminal_output`: returns retained output so far and stops waiting without interrupting the observed command. For `get_background_result`: stops waiting while the background agent continues running, so the foreground agent can do other work and check again later.
- **Complete** — For `execute_command`: captures current terminal output, sends Ctrl+C, and returns partial results. For `get_terminal_output`: returns retained output so far without interrupting the observed command. For `write_file`/`apply_diff`: auto-accepts the pending diff view. For other tools: force-resolves immediately.
- **Cancel** — Cancels `get_terminal_output` without interrupting the observed command. For an owning `execute_command`, sends Ctrl+C to the linked terminal; it also rejects any pending diff view and returns a cancellation result.

## Approval System

AgentLink includes a granular approval system to keep you in control.

### Write Approval

When an agent proposes file changes, a diff view opens showing the proposed changes and the approval panel presents a write approval card. The editor title bar has quick-access buttons: **Accept** (checkmark), **Options** (...), and **Reject** (X). With Approve for Me active, supported single-file writes outside the workspace and exact, fully enumerable outside-workspace `find_and_replace` proposals may instead receive one-shot Guardian review. Single-file grants bind the exact canonical target, locked baseline hash, proposed hash, and complete bounded content evidence; multi-file grants atomically bind the complete canonical affected-file set and every file's full baseline and proposed content. The proposal is rebuilt and consumed under the relevant file lock or locks immediately before the editor write. Canonicalization or sensitive-path rejection, drift, dirty editor state, and incomplete or over-limit evidence fall back to the human review flow. Guardian never persists a rule. Arbitrary `rename_symbol` workspace edits remain human-reviewed when per-target authority is missing because VS Code's public `WorkspaceEdit.entries()` API cannot prove that no hidden create, delete, or rename resource operations exist. Authorization and editor application cover an accepted proposal as a unit; subsequent disk saves are separate and any save failure is reported.

User edits made in the diff view before accepting are captured and returned to the agent as `user_edits`. After save, AgentLink verifies the editor and freshly read disk content before reporting acceptance. Ordinary format-on-save transformations remain accepted and include `format_on_save: true`, `format_on_save_edits` when bounded, final-content hashes, and `durability.outcome: "transformed"`; an omitted patch requires a re-read. Reverted edits, editor/disk divergence, missing or unreadable files, and exact-preservation failures are errors rather than accepted writes. Unity serialization formats use Save without Formatting and never fall back to ordinary save participants. Post-save failures report the observed state and recovery steps; they are not automatically rolled back.

#### File-Level Write Rules

The approval panel's collapsible "Auto Approval Rules" section lets you scope the approval. File write, outside-workspace read, and rename cards share one rule editor: a path pattern, a match mode, and a scope.

- **Prefix** (the default) — the file's folder and everything beneath it
- **Exact** — only this file
- **Glob** — a glob pattern, starting as the files directly inside that folder
- **All files** — blanket approval for all writes; offered only for writes inside the workspace, and the default for renames

Switching match mode replaces an untouched pattern with that mode's default and keeps a pattern you have edited. The pattern field wraps so long paths stay visible in a narrow panel. Choosing a scope or a match mode switches the rule on; choosing a match mode on a skipped rule uses Session scope. Command rule rows behave the same way.

**Allow Folder for Session** on the card accepts the request and saves a Session prefix rule for the file's folder in one click. It is hidden while you are editing a rule. Writes to files that always require approval (such as `AGENTS.md` and skills) show neither this button nor **Auto Approval Rules**, because saved rules never apply to them.

Rules can be scoped to session, project, or global. Manage them from the sidebar.

In Code mode, files under `plans/` are ordinary in-workspace writes and a matching session/project/global blanket approval applies normally; Architect mode also has its own plan-file exception. Blanket approval does not cover outside-workspace targets, including symlinks that resolve outside, which still require a matching file rule. Instruction and memory files such as `AGENTS.md`, `CLAUDE.md`, and protected `.agentlink` content always require explicit approval.

Different chat sessions keep session-scoped approvals independently for the current extension runtime, so changing approval scope in another VS Code window does not clear or overwrite unrelated live sessions. Closing or replacing a chat retires that session's rules, grants, and recent one-shot approvals; background authority is likewise cleared when the run reaches a terminal lifecycle state. Session rules and grants do not return after the extension host reloads. A restored chat whose persisted command mode is **Approve for Me** may recreate fresh session write authority; it does not restore arbitrary command, path, write, MCP, or built-in-tool grants. Changing the write selector no longer clears unrelated live-session grants or approvals for other projects; changing project/global trust still affects every session in that shared scope.

### Command Approval

When an agent runs a command, the approval panel shows the command in a terminal-style display. The command text is editable inline — you can modify it before running.

#### Per-Sub-Command Rules

For compound commands (e.g. `npm install && npm test`), the approval panel splits the command into individual sub-commands, each with its own rule row.

A fully matching **Allow** rule is standing user authority and runs without Guardian or manual command approval for the requested route, sandbox capabilities, environment values, and inline payloads. Command validation and **Forbidden** rules still apply; unseen managed-network destinations and one-shot post-launch native retries keep their separate approval gates.

The custom-regex action uses the selected provider's fast model with bounded project and recent-session context. It derives must-match variants for clear independent selectors—such as environment values and the language/environment suffix in task names—so a command like `TARGET=tertiary make test-go` can generalize both `TARGET=...` and `test-...` without broadening the fixed command structure.

#### Tiered Command Auto-Approval

`agentlink.commandAutoApproveTier` controls an optional local static classifier for `execute_command` calls that do not already match an explicit command rule:

| Setting     | Behavior                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`       | Prompt unless an explicit command rule or recent single-use approval applies.                                                                                                                                                |
| `safe`      | **Default.** Auto-approve recognized read-only commands such as `ls`, `git status`, `git diff`, `rg`, and version checks. Mutations still prompt.                                                                            |
| `sensitive` | Also auto-approve workspace-local mutations, project toolchain commands (`npm install`, `npm test`, builds), and unrecognized plain commands. This trusts the workspace's scripts/tooling to run without per-command review. |

Commands classified as `dangerous` always prompt unless covered by `masterBypass` or an explicit/recent approval. Dangerous includes destructive commands (`rm`, `git reset --hard`, `git clean`), privileged commands (`sudo`), external/network commands (`curl`, `wget`, `ssh`, `git push`), writes outside the workspace, secret-path reads, and opaque shell constructs such as command substitution, heredocs, env-assignment prefixes, and inline interpreter execution (`bash -c`, `python -c`, `node -e`).

Approval cards show the classifier's tier per sub-command. Executed commands include approval metadata in the tool result and show badges such as `approved · rule`, `approved · human`, or `auto · <tier>` in the transcript for auditability.

Session rules remain in memory for the current extension runtime and are cleared by session lifecycle resets or extension-host reloads. Project/global command, path, write, and MCP choices fail closed with an explicit error if their backing config file cannot be updated, so an unsuccessful “always” choice is never silently presented as durable authority.

### Outside-Workspace Path Access

When a tool accesses a file outside the workspace, the approval panel prompts for approval with options to allow once, save a rule, or reject. Exact agent instruction artifacts named `AGENT.md`, `AGENTS.md`, `AGENTS.local.md`, `CLAUDE.md`, or `SKILL.md` are directly readable without path approval in either approval mode; this read-only exemption does not extend to sibling memory, rule, command, environment, credential-store, or authenticated CLI configuration files, and writes to instruction files remain protected. Advertised skill bundles are also readable through supported read tools. With Approve for Me active, other supported `read_file`, `list_files`, `search_files`, and `open_file` requests can first receive a one-shot Guardian review bound to the exact canonical target and operation parameters. Other protected instruction/memory files, environment secrets, credential stores (`.ssh`, `.aws`, `.gnupg`), authenticated CLI configuration, unresolved/ambiguous paths, denial, review failure, or drift always falls back to the human panel. Only a human decision can save a session/project/global path rule.

### Rename Approval

When an agent renames a symbol, the approval panel shows the old and new names along with the list of affected files. Every affected target is checked against its own authority; an outside-workspace target cannot inherit blanket session/project/global write approval and needs matching outside-file authority. If any target lacks authority, the complete rename stays human-reviewed.

### Managing Rules

The sidebar shows all global and session rules for writes, commands, and trusted paths. You can edit, delete, or add rules manually.

### Master Bypass

Set `agentlink.masterBypass` to `true` in settings to skip ordinary command and file-write approval prompts. Explicit native command escalation, outside-path reads, MCP tools, protected paths, and read-only/delegation boundaries are not bypassed. Use this setting with caution.

### Recent Approval Auto-Approve

When you approve a command, that same session remembers the exact command, execution authority, and permission intent for a short window (default: 60 seconds). An identical command in another foreground or background session does not reuse it. Queued outside-path requests may share one directory approval only within the same session.

Configure with `agentlink.recentApprovalTtl` (seconds). Set to `0` to disable.

## Browser Remote Session Control

AgentLink can be driven from a browser for remote interaction with a running built-in agent session. Open the UI with **AgentLink: Open Browser Gateway** from the command palette.

A shared local helper process serves the browser UI on a stable configured port (`agentlink.browserGatewayPort`, default `47137`) so the URL is bookmarkable. In the default loopback-only mode it is available only on the same machine. If `agentlink.browserGatewayLanAccess` is enabled, the helper binds on the LAN, advertises `agentlink.browserGatewayMdnsName` (default `agentlink`) as `<name>.local`, and requires each non-loopback browser device to pair before it can control a session. Enable `agentlink.browserGatewaySecureLanAccess` to expose an HTTPS mDNS endpoint on the next port through an AgentLink-managed local certificate authority; install the CA certificate path shown by **AgentLink: Show Browser Gateway Status** on each paired device before opening the HTTPS URL. The local loopback helper control channel stays on HTTP. Pair from `/pair` in chat or **AgentLink: Pair Browser Device**, and revoke devices with `/pair list` or **AgentLink: Manage Paired Browser Devices**.

The helper-owned browser data plane is controlled by `agentlink.browserGateway.dataPlane`: `on` is the dogfood default and selects the helper relay/browser client, `shadow` dual-publishes while browsers stay on legacy traffic, and `off` restores the complete legacy snapshot/proxy client. The helper remains authoritative across open VS Code windows: any explicitly configured `off` window forces the effective helper mode to `off`, while `shadow` takes precedence over `on`. A stale or version-skewed registry record that does not advertise a recognized mode also fails safely to `off` and is logged by the helper. Restart the affected VS Code windows/helper after changing the mode so all protocol-v1 participants use the same extension build.

When multiple VS Code windows are open, each registers with the helper so the browser can switch between them from a single URL. The browser keeps **Ask Agent** pinned first, then renders every window's T1/T2+ logical chat tabs directly; tabs from the same workspace stay adjacent and share a tint. Selecting a browser tab is client-local and routes by the owning instance, tab, and session without changing VS Code focus or editor layout; docked and popped-out tabs are both reflected. The per-window API/SSE bridge remains available during staged coexistence as the complete legacy rollback path.

The browser surface supports:

- live transcript viewing and send for the selected logical tab, including slash-command autocomplete backed by the same registry as VS Code
- approvals and structured questions as chat-pane cards
- background task visibility
- read-only file diff review in the Review pane for pending write-tool changes
- command output in transcript tool-call results
- interrupted foreground turns keep their latest streamed text/tool batch and offer the same safe **Resume** action after reload in VS Code and the browser
- mode, model, and write-approval selectors
- `@` project-file mentions and external-file attach (routed through VS Code's file picker)
- media paste and drag-drop (images/PDFs)
- the composer polish-prompt button (runs on the VS Code instance's provider)
- selected-model setup/ready status; setup actions stay in the owning VS Code window because the browser never receives credential mutation paths

Browser notifications are off by default. On a secure browser gateway, AgentLink offers them once in the page without requesting browser permission until you click **Enable notifications**; choose **Not now** to defer the decision. Use the settings cog in the top-right corner to change notification settings later. Choose **Needs attention** to receive generic alerts for pending approvals and questions, or **All updates** to also receive generic alerts for explicit task completion, waiting, blocked/cancelled states, and unread background updates. Notifications require a secure browser origin (HTTPS or localhost), omit task content and paths, and do not add remote approval or question actions.

The Review pane is intentionally diff-only: it shows pending file changes from write tools in a read-only Monaco diff viewer and does not duplicate approval or question cards from the chat pane. Pending diffs are selected from a VS Code-like file-tab strip, and the editor uses captured VS Code CSS theme variables for tab/editor/diff chrome plus Monaco language tokenization for syntax highlighting. Exact custom theme token colors are best-effort today because the gateway receives CSS variables, not the full resolved VS Code TextMate token color rules.

It is **not** a full browser IDE — diff editing/apply and terminal interaction intentionally stay in VS Code. The browser and desktop app's VS Code view provide a **+** button at the end of each workspace's tab group to create and remotely select a new Code-mode chat in that window's default project without replacing existing chats or changing VS Code focus. The button is disabled for disconnected windows and while creation is pending. Closing, reordering, docking, and popping out VS Code logical tabs remain controls in the owning VS Code window. The browser does not emulate the integrated terminal; command output is available from the `execute_command` tool-call result in the chat transcript. The gateway is designed for local/dev use; treat it as MVP-grade rather than final-hardened.

## Multi-Window Support

Each VS Code window owns its own built-in agent sessions, approvals, terminals, diffs, and workspace state. The shared browser gateway helper registers each window under a distinct instance ID so one stable browser URL can switch between them.

- **Correct window routing** — diffs, approvals, command execution, and file access happen in the window that owns the workspace.
- **Workspace-scoped identity** — instance IDs are persisted per workspace window so multiple open windows remain distinct.
- **Shared browser entry point** — the helper exposes every healthy window's adjacent, workspace-tinted logical tabs and routes browser actions to the selected owning instance and session without stealing VS Code focus.

## Extension Settings

| Setting                                    | Default              | Description                                                                                                                                                                         |
| ------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentlink.browserGatewayPort`             | `47137`              | Stable port for the shared browser gateway helper                                                                                                                                   |
| `agentlink.browserGatewayLanAccess`        | `false`              | Expose the browser gateway on the LAN; non-loopback devices must pair first                                                                                                         |
| `agentlink.browserGatewayMdnsName`         | `agentlink`          | mDNS hostname advertised as `<name>.local` when LAN access is enabled                                                                                                               |
| `agentlink.browserGatewaySecureLanAccess`  | `false`              | Serve the mDNS LAN gateway over HTTPS using a local CA; install its public CA certificate on each client device                                                                     |
| `agentlink.browserGateway.dataPlane`       | `on`                 | Helper-owned relay default; set `off` for complete legacy rollback or `shadow` for dual publication with legacy browser traffic                                                     |
| `agentlink.defaultMode`                    | `code`               | Default mode for new built-in agent sessions                                                                                                                                        |
| `agentlink.modeModelPreferences`           | GPT-5.6 Sol per mode | Startup model by mode slug; the last model selected in each mode becomes that mode's default                                                                                        |
| `agentlink.modeReasoningEffortPreferences` | `{}`                 | Default thinking level by mode slug; changing the picker in a mode updates that mode's preference                                                                                   |
| `agentlink.modelPromptProfiles`            | `{}`                 | Exact local model-ID overrides for `compatibility` or compact `reasoning`, ahead of model JSON `promptProfile` and maintained automatic defaults; unknown models stay compatibility |

| `agentlink.thinkingBudget` | `10000` | Extended thinking budget for thinking-capable models |
| `agentlink.showThinking` | `true` | Show thinking blocks in the built-in agent chat UI |
| `agentlink.autoContinueMaxTurns` | `25` | Continue prompts Auto Continue sends in a chat before stopping (0 for unlimited, or any positive integer) |

| `agentlink.disabledProviders` | `[]` | Temporarily remove provider IDs from model selection and automatic routing without clearing credentials |
| `agentlink.autoCondense` | `true` | Automatically condense built-in agent conversation context when it fills up |
| `agentlink.modelCondenseThresholds` | `{}` | Per-model condense thresholds for the built-in agent |
| `agentlink.codexStatefulResponses` | `true` | Chain OpenAI/Codex Responses API turns with `previous_response_id` when available |
| `agentlink.codexStoreResponses` | `false` | Opt into OpenAI server-side response storage for stateful Codex/API-key sessions |
| `agentlink.codex.textVerbosity` | `default` | Final-message verbosity (`text.verbosity`) for Codex agent turns: `default` sends `low` for GPT-5.6 models, `off` never sends it, `low`/`medium`/`high` force a level |
| `agentlink.provider.maxConcurrentRequests` | `24` | Max simultaneous model requests per provider; queued foreground turns take priority (range 1–128) |
| `agentlink.background.defaultAgent` | `native:auto` | Background backend: native routing or a configured ACP backend (`acp:<id>`) |
| `agentlink.background.reviewAgent` | `native:auto` | Legacy ACP backend for adversarial `review_*` tasks when its declared provider differs from the foreground provider; ignored when `background.reviewTarget` is set |
| `agentlink.background.reviewTarget` | `{}` | Machine-scoped provider map for review backends; each entry is `{ target, effort? }`, keyed by foreground provider ID with optional `default` |
| `agentlink.background.acpAgents` | `[]` | ACP stdio subprocesses available as background-agent backends |
| `agentlink.background.maxConcurrent` | `8` | Max background agents running at once (also caps per-root and per-provider concurrency); extra launches queue |
| `agentlink.semanticSearchEnabled` | `true` | Enable embedded local codebase retrieval; lexical and structural ranking stay on this machine and work without credentials |
| `agentlink.semanticEmbeddingsEnabled` | `false` | Explicitly allow OpenAI embeddings for vector/hybrid retrieval; source chunks and search queries are sent to OpenAI only when this is enabled |
| `agentlink.memory.mode` | `autonomous` | Enable typed autonomous low-authority memory (`autonomous`) or explicitly disable its tools (`off`) |
| `agentlink.autoIndex` | `true` | Automatically index each workspace folder on startup when semantic search is enabled |
| `agentlink.chunkGranularity` | `fine` | Index chunking mode: `standard` or `fine` |
| `agentlink.indexExclusions` | built-in defaults | Extra glob patterns to exclude from indexing in addition to `.gitignore` |
| `agentlink.indexGeneratedFiles` | `false` | Index files marked `linguist-generated` in `.gitattributes` |
| `agentlink.masterBypass` | `false` | Skip ordinary command and file-write prompts; native escalation, outside-path, MCP, protected-path, and read-only/delegation gates remain |
| `agentlink.approvalPosition` | `panel` | Where to show approval dialogs: `beside` (split editor) or `panel` (bottom panel) |
| `agentlink.diagnosticDelay` | `1500` | Max ms to wait for diagnostics after save |
| `agentlink.recentApprovalTtl` | `60` | Seconds the same session remembers an identical command approval. `0` = off |
| `agentlink.commandAutoApproveTier` | `safe` | Static command safety tier auto-approved when no explicit rule applies (`off`, `safe`, or `sensitive`) |
| `agentlink.worktreeDirectorySuffix` | `-worktrees` | Suffix for sibling worktree containers used by the manual `/worktree` flow |
| `agentlink.writeRules` | `[]` | Glob patterns for auto-approved file writes (settings-level) |

## Platform Notes

### Windows

All core features work on Windows: diff views, integrated terminal, diagnostics, language server tools, file operations, browser remote control, and the approval system.

**Building from source:** `npm install && npm run build` works on all platforms. `npm run package` produces and verifies a target-labeled VSIX for the current host. The release script (`npm run release`) requires bash — use Git Bash, WSL, or macOS/Linux.

### macOS / Linux

macOS is the reference platform. On Linux, browser remote control, diff review, and semantic indexing use the same extension workflows as Windows. On local glibc Linux the AgentLink Terminal runs approved commands, and the command sandbox runs under bubblewrap when the host passes AgentLink's sandbox check. On Alpine, Windows and remote hosts approved agent commands run unsandboxed in a VS Code terminal and sandbox-only requests are blocked (see [Capabilities: AgentLink Terminal](capabilities.md#agentlink-terminal) and [Linux command sandbox](capabilities.md#linux-command-sandbox)). Published Desktop previews are macOS Apple Silicon only; Linux x64 and arm64 can build a Desktop AppImage from source (see [Desktop on Linux](getting-started.md#desktop-on-linux-appimage-source-build)). GitHub releases publish separate LanceDB-enabled VSIX artifacts for Darwin, GNU/Linux, Alpine/musl, and Windows on both ARM64 and x64; the install script selects the current host target instead of downloading an arbitrary asset.

## Troubleshooting

### Tool calls hanging / timing out

If a built-in tool call is waiting on a long-running terminal, approval, or diff review, use the **Activity** view to inspect it. **Complete** returns the best available partial result; **Cancel** interrupts linked terminal work, rejects a pending diff, and returns a cancellation result.

For background terminals, use `get_terminal_output` with `wait_seconds` for bounded polling or `kill: true` to send Ctrl+C.

### Browser gateway not opening

Check **View > Output > AgentLink** for helper startup and registry logs. Use **AgentLink: Restart Browser Gateway** after rebuilding/reinstalling the extension, and refresh the browser tab so it loads the current assets. For LAN access, confirm the device is paired and `agentlink.browserGatewayLanAccess` is enabled.

### Built-in agent issues

Common fixes:

- **Model unavailable or unauthenticated** — configure first-class credentials with **AgentLink: Sign In to OpenAI/Codex** or **AgentLink: Set OpenAI API Key**; use the OpenAI-compatible setup and key commands for every other provider
- **Too much context / degraded responses** — use `/condense`, lower the active model's condense threshold, or leave `agentlink.autoCondense` enabled
- **Approvals feel too noisy** — adjust write/command approvals and `agentlink.recentApprovalTtl`
- **Want a different startup behavior** — change `agentlink.defaultMode` or `agentlink.modeModelPreferences`
- **ACP background agent not starting** — verify `agentlink.background.defaultAgent`, the matching `agentlink.background.acpAgents` entry, the subprocess command/args, and **View > Output > AgentLink** for `[acp:<id>]` logs

### Semantic search not working

Common causes:

- **Local codebase retrieval disabled** — set `agentlink.semanticSearchEnabled` to `true` (it is enabled by default).
- **No index yet** — run **AgentLink: Rebuild Codebase Index** or click **Index Codebase** in the sidebar.
- **Retrieval store unavailable** — check **View > Output > AgentLink**, then rebuild the index if the local store is damaged.
- **No vector/hybrid ranking** — explicitly set `agentlink.semanticEmbeddingsEnabled` to `true`, then run **AgentLink: Set OpenAI API Key for Embeddings** or set `OPENAI_API_KEY`; lexical retrieval remains available without either.
- **No workspace open** — semantic search requires an open workspace folder.

## Architecture

- **Extension runtime**: the built-in agent, approvals, editor/language capabilities, terminal integration, indexer, and per-window browser bridge run in the VS Code extension host.
- **Agent runtime**: provider-neutral session/tool contracts support the first-class OpenAI/Codex provider plus configured OpenAI-compatible providers, mode-specific capabilities, persistence, checkpoints, and background-agent orchestration.
- **Outbound MCP client**: layered user/project `mcp.json` files feed the built-in MCP client; tool/resource/prompt discovery and approvals stay inside the agent runtime.
- **Browser gateway**: a shared helper serves the browser web app on a stable port and routes API/SSE traffic to workspace-scoped VS Code window instances.
- **Webviews**: Preact-based VS Code webviews render Activity, built-in chat, and approvals; shared UI primitives are reused by the browser surface where practical.
- **Bundling**: esbuild targets the extension host, helper, workers, and each webview/browser surface. New bundle outputs must be added to `.vscodeignore`'s packaging allowlist.

## Development

Development requires Node.js 24.11 or newer. The included `.nvmrc` selects the Node major that CI uses (the latest 24.x) with nvm.

```sh
nvm install
nvm use
npm install
npm run build     # one-shot build
npm run watch     # rebuild on change
```

Press F5 in VS Code to launch the Extension Development Host for testing.

### Development feedback tools

Development builds expose local tools for collecting and managing AgentLink bug reports, workflow improvements, and feature requests grounded in actual use. This is a reviewed self-improvement loop, not autonomous self-modification. Raw feedback is appended to `~/.agentlink/agentlink-feedback.jsonl`; triage is a metadata overlay, and deletion removes entries from disk.

#### `send_feedback`

Submits feedback about an AgentLink-owned tool or workflow. In development builds, `send_feedback` is always advertised directly to every VS Code-backed built-in agent session, including background agents using restrictive tool profiles or skill allowlists; it never requires `find_native_tools` discovery. Feedback-management tools such as `get_feedback` remain eligible for deferred discovery.

| Parameter             | Type    | Description                                                                    |
| --------------------- | ------- | ------------------------------------------------------------------------------ |
| `tool_name`           | string  | Affected native tool, or `agentlink` for a general AgentLink workflow          |
| `feedback`            | string  | Non-empty, grounded AgentLink bug, improvement opportunity, or feature request |
| `category`            | string? | `bug`, `improvement`, or `feature_request`; omit if uncertain                  |
| `suspected_cause`     | string? | Evidence-supported diagnosis with uncertainty stated, not an established cause |
| `suggested_change`    | string? | Proposed fix, improvement, or new capability addressing the observed need      |
| `observed_impact`     | string  | Required observed task consequence or unmet need, even if the task succeeded   |
| `workaround`          | string? | Recovery used, task outcome and extra steps; none or unknown when appropriate  |
| `observed_recurrence` | string? | Occurrences actually observed in this session, not inferred prevalence         |
| `improvement_signal`  | string? | Observable outcome to check after a fix, not a measured benefit                |
| `tool_params`         | string? | Optional serialized parameters that help reproduce it                          |
| `tool_result_summary` | string? | Optional summary of the observed or unexpected behavior                        |

Report bugs and suggest fixes, improvements, or new capabilities naturally during work, including unnecessary steps or limitations encountered during successful tasks. Preserve bug inputs/results, reproduction details, recovery, and recurrence. A bug report never needs a diagnosis or solution; useful suggestions are encouraged, not required after every task. Do not submit routine praise, generic wishlists, or third-party MCP-server defects, investigate AgentLink's implementation as a reporting detour, or treat suggestions as permission to implement or weaken safeguards.

New reports require `observed_impact`: describe an observed task consequence or unmet need, not hypothetical impact. Optional text fields are trimmed and omitted when blank; invalid categories are rejected. Do not invent priority, engineering effort, time/token savings, or frequency across users. For example, "Missing recovery guidance caused three failed retries and required user intervention" and "Task succeeded after manually comparing two session histories" are useful evidence; "high impact" is not. Keep observations, suspected causes, and proposed changes separate.

The response identifies the recorded entry by stable `id` and immutable `global_index`, and confirms `content_preserved: true` with `content_bytes`, `content_sha256`, `preview_truncated`, `truncated_fields`, and a `full_record` `get_feedback` request (usable when that tool is available; otherwise hand the ID to the coordinator or user). Every field of a report up to 128 KiB of UTF-8 is preserved. The shared queue line stays bounded to 4,000 UTF-8 bytes as a preview: feedback is capped at 2,000 characters and other text at 500, and hypothesis/proposal text gives way before bug evidence. When the preview shortens or omits anything, the complete record is first written to an immutable per-report file under `~/.agentlink/agentlink-feedback-content/`, then the preview line is appended. Larger reports are rejected unrecorded (`feedback_too_large`) with per-field byte sizes. A `status: "unknown"` result means the write could not be confirmed: look the ID up before resubmitting, never resubmit automatically. Text already discarded by older versions cannot be recovered.

#### `get_feedback`

Reads active feedback. Results include stable `id` and immutable `global_index` fields plus `triaged`, optional `priority`, and optional `triaged_at` metadata. Entries include `category`, `suspected_cause`, `suggested_change`, `observed_impact`, `workaround`, `observed_recurrence`, and `improvement_signal` when recorded. Older records may omit these fields and remain readable with unchanged IDs, indices, triage and deletion metadata; no migration or inferred backfill is performed.

Validate reported consequences, workarounds and recurrence against current evidence before assigning priority. Use the improvement signal to define a before/after check, not as proof of measured product-wide benefit. Missing context on an older record is unknown impact, not zero impact. Rare safety and correctness failures do not need frequent recurrence to warrant attention.

| Parameter    | Type     | Description                                                            |
| ------------ | -------- | ---------------------------------------------------------------------- |
| `tool_name`  | string?  | Filter to one exact AgentLink tool name                                |
| `triaged`    | boolean? | Filter to accepted-for-fixing (`true`) or untriaged (`false`) feedback |
| `priorities` | P0-P3[]? | Filter by priority; untriaged feedback has no priority                 |
| `id`         | string?  | Read one complete active report; cannot be combined with filters       |
| `offset`     | integer? | Requires `id`; UTF-16 offset into `record_json` (use `next_offset`)    |
| `limit`      | integer? | Requires `id`; page size, default 4,000, maximum 8,000 characters      |

A list response is `{ status, count, entries }`. Filters intersect and never renumber `global_index`. Each entry has `content_status`: `complete`, `preview` (fields were shortened or omitted; a `full_record` request is included), `legacy_unverified` (recorded before content capture, completeness unknown), `unsupported_capture`, or `invalid_capture`.

With `id`, a small report returns `mode: "entry"` with the complete parsed `entry`, `content_bytes` and `content_sha256`. Larger reports, or requests with `offset`/`limit`, return `mode: "page"` slices of the canonical `record_json` with `next_offset`, `final_page` and an exact `next_request`; concatenating pages reproduces the record and its SHA-256. Responses stay under 16 KiB, pages never split surrogate pairs, and triage metadata sits outside the paged body. Unknown, hidden and duplicate IDs return explicit errors. When stored full content is missing or fails verification, the result is an error with `partial: true` and the retained `partial_preview`, never a substitute for the full report.

#### `triage_feedback`

Marks feedback as accepted for fixing or improvement with a required P0-P3 priority, or returns it to the untriaged queue. Triaged means accepted, not merely reviewed. The workflow validates bug evidence independently of suggested fixes and assesses improvement/feature requests against the observed need, alternatives, product fit, safety constraints, and success check without requiring a failing test. Before asking for approval, the triaging AI supplies its own verdict (worth pursuing, simplify, investigate first, or decline), practical value versus implementation and maintenance complexity, gimmick risk, overlap with existing capabilities, simpler alternatives (including no change), and an evidence-backed recommendation with uncertainty stated. Grounded proposals with negative recommendations are presented too, not only endorsements. This assessment goes in each question's context before the user chooses approve-for-backlog, refine/discuss, defer, or decline; the AI must not merely ask the user to supply their thoughts or analysis. Deferred proposals remain active and untriaged; useful P2/P3 improvements are not blanket-cleanup candidates. Backlog approval is not implementation permission. This is workflow guidance, not a new tool-enforced approval gate; ordinary evidence-based bug triage is unchanged.

The development sidebar displays supplied categories and separate expandable observed impact/need, workaround/outcome, recurrence, unverified suspected cause, suggested change, and proposed success check alongside original inputs/results. Search includes all these fields.

| Parameter  | Type     | Description                                                         |
| ---------- | -------- | ------------------------------------------------------------------- |
| `ids`      | string[] | Stable feedback IDs from `get_feedback`                             |
| `triaged`  | boolean  | `true` to accept for fixing; `false` to return to the review queue  |
| `priority` | P0-P3?   | Required when triaging and forbidden when untriaging; P0 is highest |

The response includes the exact `updated_entries` and any `unknown_ids`. Triage events are stored in append order under `~/.agentlink/agentlink-feedback-triage.jsonl`.

#### `delete_feedback`

Permanently deletes feedback from disk, including its full content and triage history, by stable `ids` (preferred) or global `indices`. Indices renumber after every deletion, so take them from the latest `get_feedback` read. The response includes exact `removed_entries`, `already_deleted_ids`, `unknown_ids`, `unknown_indices`, and `purged_hidden` (entries an older build had only hidden, which are purged on the next deletion).

The development sidebar defaults to untriaged feedback grouped by tool. It can switch among all, untriaged, and triaged views; filter accepted feedback by priority; group by tool or priority; and search feedback text and tool names. Assigning a priority accepts an item for fixing, while **Untriage** clears its priority.

To inspect local telemetry without exposing invocation payloads, run:

```sh
npm run telemetry:tools -- --top 60
npm run telemetry:tools -- --since 7d --version 1.17.12
npm run telemetry:tools:csv
npm run telemetry:sessions -- --since 7d
```

The tool reporter accepts `--since <ISO date|Nd|Nh|Nm>`, `--until <ISO date>`, repeatable `--version`, `--feedback-input`, `--json`, and `--csv-dir`. It reports aggregate tool/parameter/outcome, latency, feedback-count, and attribution metrics. For `write_file` and `apply_diff`, an interactive review also records bounded approval-state and policy-reason metrics so unexpected prompts can be diagnosed without recording the target path or content. Feedback text, feedback parameters/result summaries, raw tool inputs/results, project paths, and individual project IDs are never emitted. Dynamic direct MCP names (`server__tool`) are classified separately and do not trigger static inventory-drift warnings.

The tool report shows every recorded disposition (`ok`, `partial`, `error`, `cancelled`, `rejected`) and error rates using all recorded calls as the denominator. JSON and tool CSV exports include `recordedErrorRate` / `recorded_error_rate` as a fraction (null / blank when there are no calls). A reliability table highlights the largest error concentration for a process/version in the selected window, without printing its identity; its first/last flush timestamps are not exact call times or incident counts. Errors still combine host, remote, and uncategorized failures. Zero recorded calls do not prove a tool is unused: exposure is not measured, internal tools may bypass the recorder, bridges record canonical targets, and nested calls may be included. The known-tool/parameter inventory is generated from current canonical definitions, including dev-only tools and foreground/background parameter unions; it is not the catalog used by every historical request. Run `npm run telemetry:inventory:generate` after definition changes and `npm run telemetry:inventory:check` to detect drift (also checked by lint).

New `tool_usage_flush` v2 records retain the legacy tool totals and add bounded invocation groups by canonical native tool, mode/profile, background flag, direct/native-bridge/MCP-bridge route, and top-level/Compose-child nesting. Internal TODO calls and adapter early returns are observed once; recorder errors cannot change execution. Old records remain readable and explicitly unattributed rather than being assumed top-level. New groups do not store dynamic MCP target names; bounded legacy tool-name accounting remains compatible.

Separate `tool_exposure_flush` records observe the built-in native engine's outgoing request snapshot: inline versus discoverable tools, current eligibility, completed/incomplete requests, provider-attempt counts, and requests with top-level use. The displayed use rate divides requests with use by completed eligible exposed requests; repeated calls in one response and Compose children do not inflate it. Provider-internal retries are attempts within that request, while engine-level recovery submissions are separate observations (failed observations do not enter the adoption denominator). This is not task suitability or verified tool success. Exact wire advertisement, index readiness, discovered-schema retention, projectless Ask Agent, ACP, and hosted-tool coverage are not measured by this first layer. Pending requests have no terminal observation yet. JSON and summary CSV exports retain joint invocation/exposure groups and coverage. Recorder limits preserve overflow totals and failed-flush recovery without persisting raw arguments, results, queries, or paths in new dimensions.

Compose costs are observational, unmatched enabled/disabled cohorts—not measured savings. Estimated history and definition **token-sends** count repeated inclusion on provider attempts, not unique retained context. Request-attempt averages cover the cohort; opportunity averages use only turns meeting the observed call-shape heuristic. The old JSON savings fields are deprecated and return null; `perOpportunity.retainedResultTokens` remains a deprecated alias for `historyTokenSends`. Review handoff size measures a payload/selector, not the amount of code reviewed. Steering counts include an explicit observed-record denominator and missing-record count.

The session-outcome reporter covers turn timing, task status, background-agent outcomes, and approval cards that interrupted **Approve for Me**. Approval-interruption events contain only bounded categories: approval kind, interruption reason, Guardian status/outcome/risk, and host-owned route/permission classifications. They never include command text, target paths, user prompts, reviewer rationale, or approval-card detail. `ask_user` remains ordinary user-question telemetry rather than an approval interruption. When the optional TypeSafe Jev first pass is enabled, the report also shows how many MCP and network reviews it approved, was not confident about, skipped or failed, with the model, fixed reasons and time taken, and no request contents. Next to that it shows how long full Guardian reviews of MCP calls and network destinations took, what the first pass did before each one, and an estimate of the time the first pass saved or added.

To build and install a local VSIX from source:

```sh
npm run release -- --install
```

The local VSIX gets a unique `+dev.<build-id>` version suffix without changing the tracked release version. Omit `--install` to package it without installing.
