# @agentlink/node-host

`@agentlink/node-host` is a private Node.js composition package for the AgentLink core SDK.

## C0 scope

The current `0.1.0` surface provides `createNodeHostAgent(...)` and `createNodeHostTools(...)`. They compose an explicit Node host around `@agentlink/core`:

- host-owned model runtime and credentials;
- host-owned session repository and distributed turn lease provider;
- optional durable interactions and signed approval policy;
- static or per-turn dynamic host tools;
- host-owned instructions, limits, and cancellation.

It intentionally provides **no default shell, network, MCP, or persistence implementation**. C1 adds only explicit local read/list/search grants, and C2 adds an explicit artifact catalog for instructions, skills, and prompt commands; later Phase C slices add other capabilities separately. Applications must not infer authority from creating these factories.

## Composition

```ts
import { createNodeHostAgent } from "@agentlink/node-host";

const agent = createNodeHostAgent({
  ownerId: "my-node-host",
  models,
  persistence: { sessions, turnLeases },
  instructions: ({ principal }) => `Serve ${principal.subjectId}.`,
  tools: { resolveTools: resolveToolsForCurrentTurn },
  interactions: {
    interactions,
    interactionTokens,
    authorizeToolCall,
  },
  defaultModel: { providerId: "provider", modelId: "model" },
  transcriptPolicy: { mode: "ephemeral", store: processLocalTranscripts },
});
```

Pass either `tools` or `resolveTools`, not both. Every tool must be defined with `defineTool(...)` from `@agentlink/core`; only `displayInput` and `displayContent` explicitly supplied by the host are emitted publicly.

Production storage and leases must satisfy the core host-adapter contracts. The session/lease in-memory adapters are tests only. `InMemoryAgentTranscriptStore` may be used deliberately for process-local chat history through `transcriptPolicy: { mode: "ephemeral", store }`; durable session records then contain no ordinary transcript. Pending approvals still durably retain the exact continuation needed for safe resume until consumed, after which the repository discards that private continuation and keeps only replay-rejection metadata. See `@agentlink/core/host-adapter-contracts` and `packages/core/README.md` for CAS, principal isolation, durable interaction, fencing, rollback, and data-egress requirements.

## C1 read/list/search grants

`createNodeHostReadTools(...)` returns a dynamic resolver for three read-only host tools: `read_file`, `list_files`, and `search_files`. Supply it through `createNodeHostAgent({ tools: { resolveTools } })` or compose it into a host resolver yourself.

```ts
import { createNodeHostReadTools } from "@agentlink/node-host";

const resolveTools = createNodeHostReadTools({
  resolveGrants: ({ principal, sessionId, turnId }) =>
    readGrantsFor(principal, sessionId, turnId),
});
```

A grant is an absolute file or directory root. The provider canonicalizes both the grant and requested path with `realpath`, so a symlink that escapes a granted directory is rejected. File grants are exact: they do not permit a sibling file or parent-directory listing. Directory grants permit only descendants. Requests require absolute paths; there is no implicit working directory.

Results are bounded: text files are capped at 1 MB, reads at 200 lines, listing at 200 entries and five directory levels, and individual displayed lines at 500 characters. `search_files` follows VS Code's regex contract from `@agentlink/core/search-files` (`output_mode` content/files_with_matches/count, `file_pattern`, `context`/`context_before`/`context_after`, `case_insensitive`, `multiline`, `offset`, and `max_results` up to 300 or `maxSearchResults`) and returns VS Code's result payloads. It walks the grant with Node filesystem APIs instead of ripgrep: JavaScript regular expressions after VS Code's escaping fix-ups, hidden entries, `.git`, `node_modules`, and symlinks skipped, at most 20,000 files and 32 directory levels (an incomplete walk adds a `warning`), and no `.gitignore` handling. Matched paths are absolute unless `formatSearchPath` maps them. High-confidence JSON/JSONC settings paths use VS Code's narrow eligibility rules and line-preserving secret redaction; malformed eligible settings are withheld without exposing their original values. Known credential TOML paths and unsupported settings/config formats remain withheld until a portable scanner can redact them safely. Source config modules and ordinary JSON files remain exact text. Search uses Node filesystem APIs only, with no shell/ripgrep process or semantic index. Binary, ungranted, oversized, and invalid-regex requests fail closed as tool errors.

The package also exports the media helpers behind VS Code's `read_file` content view, for hosts that build that view themselves: `convertBmpToPng(...)` and `convertPpmToPng(...)` turn BMP and PPM bytes into PNG (decoded size is bounded), and `extractPdfText(...)` returns a PDF's merged page text through a lazily loaded `unpdf`. The line windowing and anchor logic lives in `@agentlink/core/read-file-content`.

These tools do not create grants or an approval UI. The embedding host authenticates the principal, obtains/records user consent, and resolves grants per turn.

## VS Code instructions, rules, and skills

`createNodeHostAgentInstructions(...)` is the VS Code agent's own discovery, moved here so other agents get the same behaviour: `~/.agentlink/AGENTS.md` (or legacy `~/.agentlink/CLAUDE.md`) and `~/.claude/CLAUDE.md`, the project root's `AGENTS.md` / `AGENT.md` / `CLAUDE.md` (VS Code also reads nested ones for the active editor file; this factory has no active file yet), `AGENTS.local.md`, `.agentlink/AGENTS.md`, global and project `rules/` (deferred rules go in a rule catalog), and the global, project and built-in skill folders. VS Code imports these modules directly, so the two cannot drift.

```ts
import { createNodeHostAgentInstructions } from "@agentlink/node-host";

const agentInstructions = createNodeHostAgentInstructions({
  projectRoot, // omit for a projectless agent
  homeDir: null, // skip global sources; defaults to os.homedir()
  builtinSkillDirs: [bundledSkillsDir],
});
// Per turn: prompt sections plus load_skill / read_skill_resource / load_rule.
const instructions = agentInstructions.resolveInstructions;
const tools = agentInstructions.resolveTools;
```

`snapshot(turn)` discovers once per session turn, so the prompt and the tools agree on one catalog. The cache is in memory: a turn resumed after a restart, or evicted after 16 newer turns, rediscovers from the same roots. The skill tools are offered only when a skill was advertised, and `load_rule` only when a rule was deferred. Both load only what that catalog advertised. A loaded skill's `allowed-tools` is not enforced by this package: unless the host passes `enforcesSkillToolRestrictions: true`, the prompt asks the model to keep to those tools itself. `@agentlink/workspace-host` composes this through its `agentInstructions` option, which cannot be combined with `artifacts`.

## C2 instruction, skill, and command artifacts

`createNodeHostArtifactCatalog(...)` discovers conventional `AGENTS.md` / `AGENT.md` / `CLAUDE.md`, `rules/*.md`, `skills/<name>/SKILL.md`, and `commands/**/*.md` files **only** below the absolute roots the embedding host supplies. Roots are ordered low-to-high precedence: all instruction/rule blocks compose in order, while a later command with the same name replaces an earlier one. Skill names must match their directory and use lowercase hyphenated names.

```ts
import {
  createNodeHostArtifactCatalog,
  createNodeHostInstructionResolver,
} from "@agentlink/node-host";

const catalog = createNodeHostArtifactCatalog({
  roots: [
    { id: "global", scope: "global", rootPath: globalAgentConfigPath },
    { id: "project", scope: "project", rootPath: approvedProjectConfigPath },
  ],
});
const instructions = createNodeHostInstructionResolver({
  resolveCatalog: () => catalog,
});
```

The catalog does not infer `HOME`, a current project directory, or command authority. The host authenticates the principal and selects roots per request; it may use a projectless catalog by supplying only packaged/global roots. Catalog entries carry a SHA-256 revision. `read(...)` accepts only an ID and revision from the same advertised catalog revision, revalidates both catalog and file content, and rejects mutation as `stale_advertised_artifact`. It does not expose arbitrary paths, execute slash-command bodies, or activate skill-declared tools. Symlink escapes, malformed frontmatter, invalid skills, invalid command names, and unavailable roots are diagnosed or excluded fail-closed.

## C4 file-backed state

`FileAgentStateRepository` implements both `AgentSessionRepository` and `DurableToolInteractionRepository` from `@agentlink/core`. It stores one shared snapshot whose keys isolate each principal under an explicit absolute directory, commits mutations under an exclusive private (`0600`) local lock file, checks revisions and fencing tokens inside that lock, and writes a private (`0700` directory, `0600` state file) fsynced temporary file followed by an atomic rename and best-effort directory fsync. This makes session creation/save/delete and approval interaction create/consume durable, clone-safe, and atomic together. Persisted session and interaction values must be JSON-serializable; unsupported values fail the save rather than silently becoming a different durable record.

Set `perSession: true` to store each principal/session pair in a separate snapshot under the same writer lock. Each snapshot includes its own approvals, replay records, lease and fencing counter. Limits apply to each snapshot, not the directory. `stateUsage()` reports the largest snapshot and available filesystem bytes. Listing rebuilds an in-memory summary index on first use and refreshes changed files. Back up the whole directory before switching: first access replaces the shared snapshot with a format marker after publishing the individual snapshots. Do not mix storage modes or downgrade without restoring the backup.

The production envelope defaults to a 16 MiB ordinary snapshot, a 64 MiB hard recovery-read ceiling, 1,000 sessions, 4,000 interactions, and 24-hour replay-tombstone retention. Override these with `maxStateBytes`, `maxRecoveryStateBytes`, `maxSessions`, `maxInteractions`, and `consumedInteractionRetentionMs` (zero prunes consumed tombstones immediately). Capacity failures throw `FileAgentStateCapacityError` with a stable `state_too_large`, `session_limit`, or `interaction_limit` code without replacing the last committed snapshot. If existing state exceeds an ordinary limit, reads and strictly capacity-reducing mutations remain available up to the recovery ceiling so a host can delete/prune it back into bounds; growth is rejected. A consumed interaction becomes a small replay tombstone without its request/private continuation; pending interactions and sessions are never automatically evicted. Reads intentionally parse the whole bounded snapshot. Malformed, recovery-oversized, and future-schema snapshots fail closed.

```ts
import {
  createFileNodeHostPersistence,
  FileAgentStateRepository,
} from "@agentlink/node-host";

const state = new FileAgentStateRepository({ directory: stateDirectory });
const persistence = createFileNodeHostPersistence({
  state: { directory: stateDirectory },
});
// Multi-machine deployments override with a database/Redis lease provider:
const distributed = createFileNodeHostPersistence({
  state: { directory: stateDirectory },
  turnLeases: distributedTurnLeases,
});
```

The adapter is for a local shared filesystem only. It atomically publishes a fully initialized lock owner and recovers a stranded commit lock only when its recorded host identity matches and its local PID is definitely dead. Supply a stable `lockHostId` when the OS hostname is not stable. Ambiguous, foreign-host, and live-owner locks fail closed; a stranded recovery guard requires operator removal. After taking ownership the adapter removes orphaned temporary snapshots. Atomic rename durability still depends on normal local-filesystem guarantees.

The same repository now implements a restart-stable local `AgentTurnLeaseProvider`: active ownership and each principal/session fencing counter are committed in the atomic snapshot, and acquisition advances from both the durable counter and the session's persisted fence. `createFileNodeHostPersistence(...)` uses it by default, so a restarted single-node host cannot regress from persisted fence `2` to `1`.

The commit lock and local lease remain single-machine primitives. Supply a shared database/Redis or other conforming lease provider through `turnLeases` whenever multiple machines—or multiple processes without reliable shared local locking—can serve the same session. Do not use this adapter over a network filesystem as a distributed lease.

## Shared native credential storage

`createKeychainSecretStorage(...)` exposes one explicitly named OS credential entry through the storage contract used by host-owned authentication. Reads, writes, and deletion remain in the native host process; renderers and browser clients receive only display-safe account metadata or short-lived capabilities chosen by the host. Mutations use the adapter's same-machine directory lock so several AgentLink processes re-read and update one credential state without ordinary stale overwrites. Successful reads are cached within each host process and invalidated through a non-secret local revision marker when another host changes the entry, avoiding repeated OS-store access for unchanged state without placing account data or tokens outside Keychain.

OpenAI-compatible API keys use one Keychain item per configured auth key. New builds read their non-secret `managed`/`deleted` migration marker from `~/.agentlink/credential-state/openai-compatible`, avoiding an additional macOS password prompt while still preventing deleted legacy keys from being re-imported. The older Keychain marker remains a write-only compatibility mirror for mixed-version VS Code and Desktop processes and is consulted only when the current API key and local marker are both absent.

The adapter lazily loads `@napi-rs/keyring` and never falls back to plaintext when the OS store is locked, inaccessible, or unsupported. On Linux it requires Secret Service (`DEFAULT_KEYCHAIN_LINUX_STORE`) rather than the native default, which silently falls back to the in-memory kernel keyring and loses credentials on reboot. Without a D-Bus session (common on headless machines and plain SSH logins) or a running, unlocked keyring such as GNOME Keyring or KWallet, operations fail with `LinuxCredentialStoreUnavailableError` (`reason: "no_session_bus"` or `"secret_service_unavailable"`) so the embedding surface can show the user what to fix. Pass `linuxStore: "keyutils"` to opt into the kernel keyring explicitly. `createCodexOAuthRuntime({ keychain })` forwards the same option. `createKeychainMcpCredentialRepository(...)` builds on it to implement the portable MCP credential and pending-authorization repositories as one versioned Keychain document. It preserves principal/server scoping, compare-and-swap revisions, and single-use state-bound callback transactions across local processes. The embedding product owns OAuth policy, target-specific native packaging, and which platforms opt into shared storage. A Keychain entry is not authorization for a model call by itself.

`createStandaloneMcpCredentialRepository({ surface })` composes one physical MCP OAuth vault for the CLI and Desktop Ask Agent while retaining their distinct tenant, server, client-registration, and callback records. It lazily imports the calling surface's older Keychain item and keeps that item as a compatibility replica while older preview builds remain supported. A non-secret replica snapshot inside the shared document lets an old build's updates and deletions be reconciled without replacing the other surface's records. VS Code keeps its mature Memento-backed MCP OAuth implementation; this standalone composition does not change it.

## C6 bounded non-PTY commands

`createNodeHostCommandTools(...)` turns a host-resolved catalog of **exact** commands into authorization-required core tools. Each command specifies an absolute executable, complete argument array, absolute working directory, and complete child environment; every discovery and launch requires a fresh host `authorizeLaunch(...)` decision.

```ts
import { createNodeHostCommandTools } from "@agentlink/node-host";

const resolveTools = createNodeHostCommandTools({
  resolveCommands: ({ principal, sessionId, turnId }) =>
    commandsFor(principal, sessionId, turnId),
  authorizeLaunch: ({ command }) => allowExactCommand(command),
});
```

The provider invokes the executable with `shell: false`, never reads ambient MCP configuration or `process.env`, captures bounded stdout/stderr, applies a fixed timeout, forwards cancellation, and escalates an unresponsive child from `SIGTERM` to `SIGKILL`. It has no terminal persistence, shell parsing, model-provided arguments, PTY/interactive input, sandbox capability, workspace inference, or network policy authority. The embedding host decides whether an exact command is safe, supplies all access policy, and uses the core tool authorization hook for user approval.

## C5 direct file writes

`createNodeHostWriteTools(...)` is the narrow first write-provider closure. It exposes only an authorization-required `write_file` tool; use it through the engine’s normal durable tool-authorization policy. The host resolves an absolute file or directory grant separately for every principal/session/turn. Existing files need the SHA-256 hash of their current content, while creation needs `expectedAbsent: true`. The provider locks the target, rechecks that precondition, writes a private temporary file, fsyncs it, and atomically replaces the target.

```ts
import { createNodeHostWriteTools } from "@agentlink/node-host";

const resolveTools = createNodeHostWriteTools({
  resolveGrants: ({ principal, sessionId, turnId }) =>
    writeGrantsFor(principal, sessionId, turnId),
});
```

Only absolute paths under a host grant are accepted. File grants are exact; directory grants allow descendants and deliberate new files only when their existing parent is contained by the canonical grant. Relative paths, symlink targets, missing parents, stale or missing hashes, absent-file mismatches, oversized content, and an invocation from a different principal/session/turn fail closed. This is a direct replacement primitive, not an interactive diff/review surface: it does not infer a workspace, read MCP config, perform formatting, load write-trust rules, or expose multi-file find/replace/rename. The embedding host owns consent, user review, and approval-token resume policy.

The same resolver also exposes `createNodeHostApplyDiffTools(...)`: an authorization-required `apply_diff` tool over the same explicit grants and SHA-256 current-content precondition. It runs VS Code's engine from `@agentlink/core/apply-diff`: SEARCH/DIVIDER/REPLACE blocks or unified hunks, whitespace/escape-tolerant matching, `block_options` occurrence/`replace_all`, `atomic`, partial results, marker-leak refusal, and VS Code's result and failure payloads. The plan is recomputed under the write lock against the pinned baseline, so the written content is exactly what that baseline produces. Pass `contentHashInput: "host_prepared"` when the host's authorizer injects the reviewed baseline hash through `preparedInput`; the schema then marks `expectedContentHash` optional, but execution still requires it. It uses the same locked, fsynced atomic replacement as `write_file`.

`createNodeHostMultiFileWriteTools(...)` exposes the authorization-required `apply_multi_file` tool only when the embedding host supplies `MultiFileWriteTransactionProvider` from `@agentlink/core/multi-file-transactions`. Every replacement has an explicit grant and SHA-256 baseline hash. Node-host validates all paths and content bounds before calling the host’s durable `prepare(...)`, then `commit(...)`; an incomplete commit returns the host recovery ID rather than pretending the set succeeded. The host owns transaction persistence, cross-file atomicity, recovery, and user review. Node-host does not emulate a transaction by applying files sequentially.

## C3 remote MCP tools

`createNodeHostMcpRemoteTools(...)` returns a dynamic core tool resolver for host-resolved remote MCP servers. Each principal/session/turn gets an independent server resolution and MCP client lifecycle; no server, credential, connection, or config is ambient or shared across tenants.

```ts
import { createNodeHostMcpRemoteTools } from "@agentlink/node-host";

const resolveTools = createNodeHostMcpRemoteTools({
  resolveServers: ({ principal, sessionId }) =>
    resolveRemoteServersFor(principal, sessionId),
  authorizeNetwork: ({ principal, serverId, url }) =>
    allowMcpDestination(principal, serverId, url),
  fetch: hostMediatedFetch,
});
```

Only `https:` Streamable HTTP and SSE endpoints are accepted. The host must explicitly authorize every destination request; injected `fetch` remains wrapped by that policy, receives `redirect: "error"`, and any returned redirect response is rejected. Tool schemas are bounded, returned tools always require core authorization, and tool output is bounded before model replay. A resolved tool is bound to the tenant/subject/session/turn that discovered it; hosts with additional identity fields such as data realm must supply `principalEquals` to bind those fields too. Invoking a resolved tool with a different context fails before another connection or network authorization. The provider does **not** read AgentLink MCP configuration, launch stdio processes, handle plugin transports, or cache connections. Without host-resolved servers and an allow decision, it exposes no tools.

`NodeHostMcpConnectionCache` is the separate in-process lifecycle primitive for a later long-lived remote transport: its opaque key partitions by tenant, subject, server ID, transport, URL, and every effective header value. It shares only identical concurrent connections, retires a connection after its leases drain, and never grants network access itself. It is intentionally not wired into `createNodeHostMcpRemoteTools(...)` yet: a cached client must still evaluate destination authorization for the active turn, not reuse a prior turn's authorization context.

`createNodeHostMcpOAuthCallbackHandler(...)` is the host callback handoff for the portable `McpPendingAuthorizationRepository` contract. The authenticated host supplies principal, server ID, transaction ID, callback URL, and receive time; the handler validates the registered redirect base plus OAuth state and atomically consumes the transaction.

`createNodeHostMcpOAuthProvider(...)` composes that callback validation with the SDK OAuth protocol and a host-owned credential repository. The embedding host supplies the reviewed redirect URL and an authorization callback that opens the browser and returns the received callback URL; Node-host handles PKCE, dynamic client registration, token exchange, persistence, and refresh. `resolveOAuthProvider` threads that provider through remote tool/resource/prompt connections, while `authorizeOAuthNetwork` separately gates OAuth discovery/token destinations. Every mediated fetch rejects redirects. The remote adapter retries a connection at most once after authorization completes.

`createNodeHostMcpStdioTools(...)` is the separate, opt-in local-process resolver. Every discovery and invocation spawn needs both a per-principal/session/turn server record and a fresh host `authorizeLaunch(...)` allow decision. A record must provide an absolute executable path, explicit argument array, absolute working directory, and complete child environment. The adapter rejects PATH lookup, relative paths, absent launch fields, malformed environment entries, ambient MCP configuration, and plugin-root/data inference. It clears the MCP SDK’s default inherited environment before adding the host record, so hosts must intentionally supply any `PATH`, `HOME`, or credentials the process needs. Child transports are always closed after discovery or invocation, including cancellation/failure. The adapter never decides that a local binary is safe, grants filesystem access, or reuses the extension’s plugin launcher.

`createNodeHostMcpRemoteResourcePrompts(...)` and `createNodeHostMcpStdioResourcePrompts(...)` expose the same host-resolved servers as a turn-bound resource/prompt provider. Catalogs are paginated and bounded; unavailable servers are isolated. Reads and prompt expansion open a fresh connection, re-run the remote destination or local launch authorization, enforce the discovery principal/session/turn, forward cancellation with a fixed timeout, bound model-visible output, and close the client afterward. The provider does not authorize resources or prompts from a server omitted by the host, add persistent connections, discover config, or decide UI policy.

Remote and stdio options may supply `onElicitation` for host-owned form interaction. Node-host advertises form elicitation only when that callback exists, normalizes and bounds the server schema, validates/coerces accepted values, binds the request to the current principal/session/turn, and cancels promptly with the turn. URL-mode elicitation is always declined in this adapter; it is distinct from the explicit OAuth provider/browser callback flow.

## Web image discovery and presentation

`createNodeHostWebImageTools(...)` returns `{ resolveTools, getImage, resolveImageSource, clearSession, dispose }` for two tools: `inspect_page_images` (list a public page's main images and their URLs) and `present_images` (retrieve image `urls` or `candidate_ids`, send them to the model with source attribution, retain them as `web_image_N`, and emit `displayContent` of kind `agentlink.presented_images` so the host shows them with their source). It does not search the web.

Agents show images with Markdown `![alt](src)`. `resolveImageSource(sessionId, src, { userConfirmed?, signal? })` resolves `src` (a `web_image_N` ID, a `data:image/...` URL, or a public http(s) URL) to base64 bytes and attribution, so the host UI never loads remote URLs. A web URL resolves automatically only when it already appeared in the session through user input, `inspect_page_images` or `present_images`; otherwise the result is `needs_confirmation` until the caller passes `userConfirmed: true`. Results are cached in process.

Retrieval uses a dedicated undici pool with a public-only connection-time DNS lookup. Private, loopback, link-local, and other local addresses, IP-literal and local hostnames, credentials in URLs, non-default ports, and HTTPS-to-HTTP redirects are refused, and every redirect hop is re-authorized. Configured proxies fail closed. Pages are read up to 4 MiB, images must be static PNG/JPEG/WebP (verified from bytes) up to 4 MiB and 16 megapixels for the model, or 20 MiB and 64 megapixels for display through `resolveImageSource`, and per-turn budgets cap inspections, fetches, and imported bytes. Displayed and stored URLs drop query strings and token-like path segments.

`resolvePolicy` runs per turn and may return `mode` (`enabled` default, `prompt`, `disabled`) plus `allowedDomains`/`blockedDomains`; `resolveImageSource` applies the latest policy resolved for the session, and `prompt` mode always needs `userConfirmed`. `prompt` requires `requestApproval` for tool retrieval. Images are kept in process memory (16 per session, 64 sessions); `getImage` and `resolveImageSource` do not check principals, so authorize session access first.

## Workspace session recall

`createNodeHostWorkspaceSessionRecallTools({ source })` returns `{ resolveTools }` for two read-only tools: `search_workspace_sessions` and `read_workspace_session_excerpt`. Pass the resolver as `createNodeHostAgent({ tools: { resolveTools } })` or compose it with other host tools.

```ts
import type { WorkspaceSessionHistorySource } from "@agentlink/core/workspace-session-history";
import { createNodeHostWorkspaceSessionRecallTools } from "@agentlink/node-host";

const source: WorkspaceSessionHistorySource = {
  listSessions: () => listEligibleProjectChats(),
  readSession: (sessionId) => readEligibleProjectChat(sessionId),
};
const { resolveTools } = createNodeHostWorkspaceSessionRecallTools({ source });
```

Create one resolver per authorized scope and reuse it within that scope. The host authenticates callers and enforces the same scope in both source methods. `readSession` must return `undefined` when a session was deleted or is no longer eligible, and the catalog revision must change when the searchable transcript or metadata changes. This factory does not discover projects or enforce principal or workspace membership itself. The tools exclude the executing session; other Git worktrees are unsupported.

Search ranks matches by lexical relevance in titles and transcript chunks, most recently active first for ties, then by session ID. Get up to five sessions per page. While `truncated` is true, repeat the same query with `after_session_id` set to the last session ID actually returned, even if the size cap returned fewer than five. The cursor has no server-side state or frozen snapshot. Restart without it if the cursor is rejected or the index is incomplete, and retry if the source changed while paging. The resolver keeps its lexical index in memory only; memory usage grows with the authorized catalog and core bounds the indexed chunks per session. Results reuse core's bounded historical-evidence envelope. For exact excerpts, use the returned session ID, message indices and snapshot identity; a deleted session or rewritten transcript fails revalidation.

## Validation

```sh
npm run lint --workspace packages/node-host
npm test --workspace packages/node-host
npm run test:core-sdk-consumer
```

The packed-consumer gate installs `@agentlink/protocol`, `@agentlink/core`, and `@agentlink/node-host` outside repository ancestry, type-checks the public Node-host composition, and runs an authorized mock remote-MCP tool through the core turn loop while proving request-level network policy and cross-principal invocation rejection. The C0 composition test proves a distinctive host-provided tool is resolved for the principal, invoked by the core turn loop, and projected through safe public tool events. It also proves this package creates no implicit tool resolver. C1 tests cover exact file grants, directory grants, secret redaction in direct reads and search, symlink escapes, invalid regex, and bounded list/search results. C2 tests cover explicit-root-only discovery, precedence, symlink escapes, malformed skills, and stale or unadvertised artifact reads. C3 tests cover principal-scoped server resolution, HTTPS-only transport admission, network-policy enforcement at discovery and invocation, required core authorization metadata, bounded resource/prompt catalogs and output, normalized and cancellation-bound form elicitation with URL-mode decline, tenant/config-partitioned connection cache lifecycle, and state/redirect/expiry/single-use OAuth callback validation. The stdio adapter tests cover explicit launch authorization, absolute command/cwd plus mandatory args/environment, no SDK ambient environment inheritance, principal/turn isolation, required core authorization metadata, catalog/result bounds, cancellation forwarding, a fixed non-extendable timeout, and child lifecycle cleanup. The C0–C4 headless fixture then composes catalog-backed instructions/skills, scratch-directory read/search grants, immediate core approval hooks, and independently authorized remote plus stdio MCP calls in one turn. C5 tests cover authorization-required metadata, exact/directory grants, stale/absent hash preconditions, symlink escapes, atomic replacements, principal/turn isolation, strict all-or-nothing canonical `apply_diff` blocks, and transaction-backed multi-file prepare/commit/recovery forwarding. C6 tests cover exact command discovery, launch authorization, no ambient environment inheritance, absolute command/cwd validation, bounded output, nonzero exits, fixed timeouts, cancellation, and child cleanup. C4 runs the reusable core session-repository contract plus cross-instance durable CAS, bounded-byte/count rejection, v1-to-v2 migration, consumed-tombstone pruning, private continuation removal, private file modes, definitely-dead lock recovery, ambiguous-lock refusal, orphan cleanup, and explicit lease-composition coverage.
