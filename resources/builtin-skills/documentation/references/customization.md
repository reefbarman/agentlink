# Customizing AgentLink

AgentLink layers configuration from three directory conventions — `.agents` (cross-agent standard), `.claude` (Claude Code compatibility), and `.agentlink` (AgentLink-specific) — at global (`~/`) and project scope. Later sources take precedence; `.agentlink` is highest within a scope, and project scope beats global.

## Instruction files (AGENTS.md / CLAUDE.md)

Loaded in priority order (later overrides earlier):

1. Global: `~/.agents/AGENTS.md` + `~/.agents/rules/*.md`, then `~/.claude/CLAUDE.md` + rules, then `~/.agentlink/AGENTS.md` (falling back to `~/.agentlink/CLAUDE.md`) + rules
2. Workspace root: first found of `AGENTS.md` / `AGENT.md` / `CLAUDE.md`
3. Project dirs: `.agents/AGENTS.md`, `.claude/CLAUDE.md`, then `.agentlink/AGENTS.md` (falling back to `.agentlink/CLAUDE.md`), each with `rules/*.md`
4. Subfolder instructions: the first non-empty `AGENTS.md` / `AGENT.md` / `CLAUDE.md` in each directory from the root down to the active file's directory, plus `AGENTS.local.md`
5. `AGENTS.local.md` in workspace root — personal overrides, gitignored by convention

Use project `.agentlink/AGENTS.md` for AgentLink-specific shared instructions. AgentLink loads the first non-empty file between `.agentlink/AGENTS.md` and `.agentlink/CLAUDE.md`. Global `~/.agentlink/` instructions follow the same rule: `AGENTS.md` wins, and the legacy `CLAUDE.md` is read only when `AGENTS.md` is missing or empty.

For personal additions to committed root instructions, create a workspace-root `AGENTS.local.md` and keep it uncommitted. Prefer adding `/AGENTS.local.md` to `.git/info/exclude` when the exclusion should remain local rather than changing the project's shared `.gitignore`. Subfolder `AGENTS.local.md` files provide personal instructions scoped to files below those directories. Changes to workspace-root and project `.agentlink` instruction files are picked up automatically for subsequent agent requests; start a new session after changing global instructions or other sources that are not watched.

Rules can also be advertised and loaded on demand via the `load_rule` tool.

## Custom modes

Project-level only, from `modes.json` in `.agents` / `.claude` / `.agentlink` (ascending priority). Custom modes can override built-in modes (`code`, `review`, ...). A mode defines a slug, name, and `toolGroups`. Use the `media` group to grant image generation without the general file-editing tools in `edit`; existing custom modes using `edit` continue to receive image generation. Note: `get_completions`, `get_inlay_hints`, `get_code_actions`, and `apply_code_action` are hidden from ordinary modes; expose them only via an explicit mode with the `language-benchmark` tool group.

## Custom slash commands

Markdown prompt files in `commands/` directories, later sources winning:

`~/.agents/commands/`, `~/.claude/commands/`, `~/.agentlink/commands/`, then project `.agents/commands/`, `.claude/commands/`, `.agentlink/commands/`.

Each file becomes a `/<name>` command that injects its body as a prompt.

## Skills

Directories containing a `SKILL.md` with single-line YAML frontmatter (`name`, `description`, optional `modeSlugs`, `allowed-tools`, `invocation`). Discovery walks the workspace ancestor chain and reads `skills/` plus mode-specific `skills-<mode>/` directories under the global/project `.agents`, `.claude`, and `.agentlink` conventions; AgentLink's bundled skills have the lowest priority. The canonical catalog validates identity and frontmatter, resolves collisions deterministically with provenance diagnostics, applies per-skill enablement and mode/dependency policy, and preserves each skill's tool restrictions through activation and restored/background sessions. Detected skills:

- appear in the bounded system-prompt Skills catalog and activate on demand via `load_skill`, which loads only the skill's `SKILL.md`
- appear in the slash-command picker as `/skill:<name>`; in VS Code workspace sessions and mirrored browser workspace chat, choosing one activates it directly before the model request, without an extra `load_skill` call
- can be listed with `/skills` (shows resolved `SKILL.md` paths for the current mode)

An explicit workspace selection carries the skill's identity and the revision shown in the picker, separately from your literal arguments. Selection-only messages are valid. The host rechecks enablement, mode, canonical path and content revision when sending or consuming a queued/interjected message. A failed selection blocks the complete batch and returns it to the queue, preserving your text and selections. Automatic draining pauses until you correct it. For a changed skill, choose **Use current revision** to accept the replacement or **Remove skill selection** to keep an ordinary message. Once all selection errors are corrected, queued input resumes automatically when the session is idle. Editing queued text also clears its selection. Nothing silently switches to a newer skill or sends without the selected skill.

Successful selections show an **Activated by you** card with expandable instructions. These cards survive history restore and browser replay, but display text cannot recreate active tool authority. `PreToolUse` and `PostToolUse` hooks for `load_skill` still apply to this host operation; `UserPromptSubmit` receives a selection marker plus literal arguments, never the skill body. Skill instructions are measured before admission and retained through same-turn condensation. If they cannot fit, sending stops rather than truncating them. Several selected messages consumed together intersect their tool restrictions. If an active skill is changed, disabled or removed during a turn, retries remain blocked until a new user request or corrected selection resolves it.

Projectless Ask Agent and Desktop Quick Ask retain prompt-only skill selection. Older workspace clients without the direct-activation capability retain generated `load_skill` prompt expansion. Ordinary custom slash commands still expand their bodies as prompts.

Enabled skills omitted from the prompt's bounded list remain in the session catalog. `load_skill` remains available in restricted native profiles and checks the advertised content revision and real path. Skill file changes refresh the catalog and picker automatically. `load_skill` can also activate a `SKILL.md` the catalog has not picked up yet, or whose bytes changed, when it is in an open workspace folder or a global skill folder. That includes skills in a second workspace folder. It reads the current file and applies the usual validation, disabled settings and `allowed-tools` restrictions. A rejected path returns up to ten matching canonical candidates without loading or activating them; retry with the intended candidate's exact path. Valid advertised symlink aliases activate the same canonical identity and restrictions. If discovery excluded the exact requested `SKILL.md`, validation diagnostics recorded for that file can explain why, for example a missing required `name`. The tool does not reread or activate excluded skills, follow unadvertised aliases for diagnostics, or grant file access. Repair the metadata through normal reviewed edits and refresh the catalogue before activation.

In VS Code workspace sessions and mirrored browser workspace chat, a skill's reference files are readable with either `read_file` view without outside-workspace approval when the skill is in the current session catalogue. Global and bundled skill directories, including canonical symlink targets, are covered. This is read access only, not permission to edit skills or read unrelated outside-workspace files.

Supporting files are read separately from activation. Activation returns the skill's `skillDirectory`; the agent resolves relative references such as `references/guide.md` against it and reads them only when needed. Bundled AgentLink skills use `read_skill_resource` (skill `SKILL.md` path plus a relative resource path), which stays available in restricted profiles and under active skill tool allowlists. Other skills use `read_file`. Reading a resource never activates the skill or applies its `allowed-tools` restriction.

The optional `allowed-tools` field narrows ordinary tool access while the skill is active. Session continuity controls stay available: the agent can still load another skill, ask the user, finish the task, and use `search_session_history` or `read_session_excerpt` for the current session. A fresh-session handoff may also read only its host-linked direct predecessor with `scope: handoff_source` and the exact source session identity returned by search.

The exact, case-sensitive `Bash` name in `allowed-tools` maps to AgentLink's `execute_command` before active skill restrictions are intersected. This does not grant command approval or bypass mode, parent, or background-profile restrictions. Command-scoped expressions such as `Bash(git:*)` are not expanded into unrestricted shell access. Verified legacy active-skill policies are migrated when restoring a session; inherited empty restrictions remain empty.

The bundled `skill-writing` skill documents the authoring spec and AgentLink's frontmatter parser constraints.

## Lifecycle hooks

AgentLink supports additive `hooks.json` command hooks using a common Codex/Claude-compatible shape. It loads global sources from `~/.agents`, `~/.claude`, `~/.codex`, and `~/.agentlink`, then the same directories in the current project, then enabled Agent Plugin hooks. Hook definitions can use `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`, and `Notification` events. Matchers, command timeouts, asynchronous handlers, compact JSON stdin, exit-code blocking, and event-specific JSON output follow the compatible conventions. Recognized `mcp_tool`, `prompt`, and `agent` handlers are currently skipped with diagnostics.

Manual command hooks require explicit definition-hash trust before first execution. Changing the event, matcher, or handler invalidates that trust. Plugin commands are disclosed during install/update review and run only from the enabled immutable package generation. Hook commands execute locally outside AgentLink's command sandbox, but hook decisions never grant AgentLink tool authority: rewritten calls still pass normal validation and approvals, and `PermissionRequest` hooks may deny but do not auto-approve AgentLink actions.

### Attention notifications

The observe-only `Notification` hook fires when AgentLink needs you, so a local script can drive desktop alerts, lights, or a webhook. Its matcher tests `notification_type`:

- `permission_prompt`: an approval card is waiting (hook-trust cards excluded). Input adds `approval_kind`, such as `command` or `write`.
- `elicitation_dialog`: an `ask_user` question is waiting, including one escalated from a background agent.
- `idle_prompt`: a chat turn has truly stopped and is waiting for your next message. It does not fire while Auto Continue is continuing, while queued messages will start another turn, or after you press Stop. Input adds `task_status` (`completed`, `waiting_for_user`, `blocked`, `cancelled`, or `null` when the agent set none).

Every input also carries `session_id`, `cwd`, `model`, `title`, `message`, `session_title`, and `open_url`. Opening `open_url` (a `vscode://agentlink.agentlink/focus-session?...` link) focuses that chat and its pending approval or question. If another VS Code window owns the chat, AgentLink brings forward the window that has the chat's project folder open and focuses the chat there. The hook runs in the background with a default 5-second timeout (maximum 30), and its output never affects the session. For example, `~/.agentlink/hooks.json`:

```json
{
  "hooks": {
    "Notification": [
      {
        "matcher": "permission_prompt|elicitation_dialog|idle_prompt",
        "hooks": [{ "type": "command", "command": "~/bin/agent-notify" }]
      }
    ]
  }
}
```

The script reads the JSON input on stdin. Lifecycle hooks currently run in the VS Code extension, which also covers project chats opened from Desktop or the browser. The standalone CLI and Ask Agent do not run lifecycle hooks yet.

Tool matchers accept AgentLink's canonical names plus common command/edit aliases (`Bash`, `Shell`, `shell_command`, `apply_patch`, `Edit`, `Write`). AgentLink runs tool hooks around in-process tools, including nested calls and `todo_write`. External ACP agents execute their own tools, so AgentLink emits subagent lifecycle hooks for them without claiming pre/post interception inside the external process.

## Agent Plugins

On macOS/Linux, `/plugin` and the Agent Plugin manager install and manage canonical Agent Plugins 1.0.0 packages containing Agent Skills, lifecycle hooks, and MCP servers. Running `/plugin` without arguments opens the manager in the Chat Activity Shelf with usage help. Windows loading is disabled. `/plugins` lists the current project's global, project, and declared entries. Packages in another harness's plugin format are not automatically translated into this standard.

Supported sources are Git HTTPS/SSH/SCP remotes, HTTP(S) ZIP/TAR archives, file URLs, local directories, direct `plugin.json` paths, and local ZIP/TAR-family archives. A source may contain one plugin or a collection. Use:

- `/plugin install <source> [--ref <branch-or-tag>]` (alias: `add`)
- `/plugin install-declared <name>` for an entry already present in the current project's declaration file
- `/plugin list`
- `/plugin enable <install-id-or-name>` / `disable`
- `/plugin update <install-id-or-name>` (alias: `reinstall`)
- `/plugin uninstall <install-id-or-name>` (aliases: `remove`, `rm`)
- `/plugin purge` to request safe cleanup after all AgentLink windows close

AgentLink stages and bounds acquisition, validates the canonical schema, and shows source, digest, manifest metadata, skills, lifecycle hook commands, and MCP commands/URLs before installation or update. The explicit choices are **Install and Enable** or **Install Disabled**. Plugin metadata never grants AgentLink approvals, and dependency/setup scripts are never run automatically. Runtime uses immutable managed copies under `~/.agentlink/plugins/packages/`; source/download bytes are not executed in place. Local absolute source paths are not persisted, so replace a local-directory/archive install by running `install` again.

An install can be global or project-scoped. In the owning project, an enabled project install shadows an enabled global install with the same manifest name. Shareable project sources are written to `<workspace>/.agentlink/plugins.json` as a workspace-relative directory or pinned Git commit. This committed declaration has zero activation authority: it contains no enablement, trust, policy, credentials, absolute local path, data, or package bytes, and `install-declared` still runs the normal acquisition and review flow. Archive and outside-workspace sources stay machine-local. Projectless sessions load no plugin components.

The VS Code manager supports install, diagnostics, enable/disable, update, rollback to the validated previous generation, uninstall, data deletion, and editable MCP policy. The browser remote shows a bounded read-only inventory and directs all mutations to VS Code. Plugin data is stored separately under `~/.agentlink/plugin-data/` and survives updates and ordinary uninstall/reinstall unless explicitly deleted.

## Autonomous memory, /memory, and /remember

`agentlink.memory.mode = autonomous` enables typed low-authority memory. `/memory` opens a local manager without a model request: inspect/filter records and provenance, revisions, and audit history; forget/restore, undo, clear a confirmed scope, or import/export versioned archives. VS Code supports global and current-project scopes; projectless Browser Ask Agent supports global scope only. Both surfaces use the same helper-owned store under `~/.agentlink/`, and Browser Ask Agent does not require a connected VS Code window for memory. `/remember` is the model-assisted workflow for identifying durable candidates.

To find a forgotten memory, select the **Forgotten** status and search for words in its statement. Matching active memories won't hide it. Forgotten memories stay out of automatic recall.

In either manager, use **Add memory** to save a fact or preference directly without a model request. Select a record and choose **Edit** to change its statement or kind. Save waits for the store's response; rejected saves keep the draft visible. If another session changed the record, cancel editing and select it again to load the latest revision before applying your changes. Global memories are shared across projects and Browser Ask Agent; project memories stay in the current VS Code project.

Search accepts Enter, and **Reset filters** clears the search, kind, and status filters. The result count distinguishes loaded records from total matches (the list is bounded to 100). Expand **Sources** for the supporting evidence and **Revisions** for previous statements and statuses. Record details also show confidence, last update, and expiry when present. Scope changes, other mutations, and closing the manager are disabled while editing; save or cancel the draft first. **Clear…** forgets the entire selected scope, including records hidden by filters, with undo available in recent activity.

Autonomous memory remains evidence only and uses `manage_memory` / `recall_memory`; it cannot authorize tools or override current user, repository, instruction, skill, or command evidence. Legacy global/project `.agentlink/memory.md` files and prior per-profile retrieval stores are imported idempotently and preserved for rollback rather than injected directly into the prompt.

## Reviewed authoritative configuration

`propose_memory` is the reviewed approval flow for authoritative instructions, reusable skills, and slash commands. The bundled `cross-session-memory` skill explains when to use autonomous memory versus a reviewed configuration proposal.

Use `.agentlink/skills/<name>/SKILL.md` for machine-local or personal project workflows that should stay out of version control, and add `.agentlink/skills/` to the repository's ignore file. Use `.agents/skills/<name>/SKILL.md` for reusable team skills that should be reviewed and committed with the project. Both locations are discovered at runtime; this convention separates ownership rather than changing skill capabilities or precedence.

Project skill proposals default to `.agentlink/skills/<name>/SKILL.md`. To propose a shared repository skill, use `tier: "skill"`, `scope: "project"`, and `skill_directory: ".agents/skills"`. AgentLink always asks for explicit approval of the resolved target. The selector also accepts `.agentlink/skills`; it is not an arbitrary path and cannot be supplied for global scope, another tier, or projectless Browser Ask Agent. Add/update/remove applies only to the selected directory, never a same-named skill elsewhere. Update/remove of a missing target returns an error; if the skill exists in the other supported project directory, retry with that directory explicitly. Repository ignore rules remain authoritative, so check them before assuming either destination will be committed.

In VS Code and projectless Browser Ask Agent, global skill adds still default to `~/.agentlink/skills/<name>/SKILL.md`. Updates/removals find the unique existing physical source under `~/.agentlink/skills`, `~/.agents/skills`, or `~/.claude/skills`. Compatible symlink or hardlink aliases to one source do not make it ambiguous; genuinely distinct same-named skills must be reconciled before proposing a change. Sources resolving outside all supported roots are rejected.

Approval stays bound to the reviewed canonical source, its content, and the alias/root identities observed when the proposal was created. Drift causes an error requiring a fresh proposal, not fallback to another source. Only the reviewed canonical pathname is updated or removed; alias directory entries are not cleaned up, and hardlinks may retain old content after an atomic update. Global skill removals cannot change destination during approval; projectless Browser Ask Agent also requires a new proposal to retarget an existing-skill update. Normal explicit approval remains required.

Selecting another tier or global scope during review clears the project-only selector and requests review of the resulting destination. A team skill remains subject to the same validation, approval, and verified-save rules as a local skill. Mirrored browser workspace approvals use the host-owned workflow; projectless Browser Ask Agent remains global-only.

If a target becomes invalid during review, `reason: "proposal_target_validation_failed"` reports `save_state: "not_attempted"`, `rollback_state: "not_attempted"`, and `buffer_state: "retained"` when the review had opened. AgentLink does not save or roll back through a failed target check, including when the user rejects the proposal. Inspect the retained review in VS Code and reconcile the target before retrying; do not blindly save that buffer. A check which fails before review opens reports `buffer_state: "unknown"` instead.

If VS Code cannot open the proposal review, the error reports `reason: "review_open_failed"`, `failure_stage: "review_open"`, `save_state: "not_attempted"`, observed `disk_state` (`unchanged`, `changed`, `missing`, or `unreadable`), and `buffer_state: "unknown"`. `approval_state` is `not_requested` for the initial review, or `retarget_accepted_review_not_requested` when a prior approval chose another destination but its content review has not opened. This is not a user rejection or a successful save. Setup may have changed a buffer or created an empty target, so recovery requires inspecting the retained editor and re-reading the file before composing a new reviewed proposal. AgentLink does not blindly retry, save, or overwrite an uncertain buffer.
