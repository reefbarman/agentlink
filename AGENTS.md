# Agent Instructions

## Building & Installing

- **Build**: `npm run build`
- **Local build & install**: `npm run release -- --install` builds and installs a VSIX with a unique `+dev.<build-id>` suffix. The installed version identifies the build in VS Code without changing the tracked release version. Use `--patch`, `--minor`, or `--major` only to set an intentional numeric release version; see [.release/README.md](.release/README.md#local-vs-code-builds-npm-run-release).

> ⚠️ **Packaging allowlist gotcha:** [.vscodeignore](.vscodeignore) ignores everything then re-includes specific files with `!`. **Any new bundle output in [esbuild.mjs](esbuild.mjs) (webview entry, worker, css/asset) must get a matching `!dist/<file>` line in `.vscodeignore`**, or it builds fine locally but is silently dropped from the published `.vsix` and 404s for installed users. This is easy to miss because the dev workspace `dist/` still has the file. (It bit us once already: the Monaco diff workers were omitted, so the browser Review pane diff editor rendered both sides but never computed the diff → no red/green highlighting.) After packaging, sanity-check with `npx @vscode/vsce ls`.

## Branding

- **Brand color**: `#4EC9B0` (teal) — used in `media/agentlink-terminal.svg` and throughout the chat webview UI (file picker indicator, active states)
- **Icon**: `media/agentlink.svg` uses `currentColor` (themed by VS Code); `media/agentlink-terminal.svg` uses the hardcoded brand color

## Public Documentation

Public documentation is a product surface. Keep it as current and deliberate as the code. This `AGENTS.md` is the single project instructions file for every agent, including Claude Code (v2.1.277+), which reads it when no `CLAUDE.md` exists. Do not add a root `CLAUDE.md`: Claude Code would then read that instead of this file.

| Artifact                                                                                      | Owns                                                                                    | Do not use it for                                                              |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [README.md](README.md)                                                                        | Product pitch, first impression, install path, broad feature overview, and links        | Tool schemas, release-note detail, internal storage, or recovery-code catalogs |
| [why-agentlink.md](why-agentlink.md)                                                          | The concise durable argument for why AgentLink is worth using                           | Setup instructions, a feature matrix, tool contracts, or changelog dumping     |
| [documentation index](resources/builtin-skills/documentation/README.md)                       | Task-oriented navigation for users and the bundled documentation skill                  | Product sales copy or duplicated detailed reference prose                      |
| Focused bundled references                                                                    | Getting started, capabilities, tools, settings, MCP, customization, and troubleshooting | Details owned by another focused guide                                         |
| [complete reference](resources/builtin-skills/documentation/references/complete-reference.md) | Compatibility coverage while focused guides are split out                               | The preferred entry point when an owning focused guide exists                  |
| [Release change files](.release/changes/README.md)                                            | Pending release deltas: per-product bump and user-facing note, one file per change      | Evergreen product explanation                                                  |
| Product changelogs (`CHANGELOG.md`, `apps/*/CHANGELOG.md`, `packages/core/CHANGELOG.md`)      | Published release deltas, written by the release coordinator from change files          | Hand-written entries for new changes (add a change file instead)               |
| Generated references                                                                          | Exact package metadata and release notes                                                | Manual edits                                                                   |

### README and positioning rules

- Keep `README.md` conversion-focused: a clear category statement, user outcome, visual proof when available, a short install/first-run path, and an outcome-led feature overview. Link to focused documentation instead of inlining operational detail.
- AgentLink is published on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=agentlink.agentlink) as `agentlink.agentlink` by `.github/workflows/release.yml`. Lead installation instructions with the Marketplace, and keep the GitHub install script and manual VSIX download documented as alternatives.
- [why-agentlink.md](why-agentlink.md) remains a first-class public article. Keep it concise, argument-led, and current; update its date when a material differentiator, non-goal, or maturity statement changes.
- Preserve the emphasis order in the article: (1) deep editor integration, (2) steerable/visible autonomy, (3) cross-provider review, (4) context efficiency, (5) MCP and ecosystem integration. Compare with the field generally, never through named competitor attacks.
- Keep claims honest. Label rough edges and maturing work rather than promoting them to complete.

### Bundled documentation rules

[resources/builtin-skills/documentation/](resources/builtin-skills/documentation/) is the self-contained product documentation used by the built-in documentation skill. At runtime the skill must answer only from this directory and must not inspect the extension root, source code, local settings, or build output to fill a documentation gap.

- Update the owning focused reference **in the same piece of work** whenever user-facing behavior changes. Update the README or positioning article only when the change materially affects product story, onboarding, or a stated differentiator.
- `references/package-contract.md` is generated from `package.json`, and `references/release-notes.md` is generated from `CHANGELOG.md`. Do not edit either manually: run `npm run docs:generate`; `npm run build` and `npm run watch` regenerate them, and `npm run docs:check` detects drift during lint. The same commands generate `resources/schemas/terminal-tasks.schema.json` (editor help for `.agentlink/tasks.json`) from `scripts/terminal-tasks-schema.mjs` and the installed codicons, so rerun them after a codicons upgrade.
- Keep frontmatter single-line (AgentLink's simple `key: value` parser) and descriptions trigger-rich, per the bundled `skill-writing` skill.
- A focused page must be self-contained for its topic. Do not make it depend on the repository README for runtime answers. A complete-reference section may become a link-only stub only when its owning page lands in the same change.
- Bundled skills under `resources/builtin-skills/` are auto-discovered by `src/agent/skillLoader.ts` and shipped via the `!resources/**` line in `.vscodeignore`. Update `scripts/verify-retrieval-package.mjs` and its test whenever a new bundled owner page must ship.

### Update and validation checklist

- User-visible behavior → update the owning focused guide.
- Exact command, setting, view, default, scope, or allowed value → update the source manifest and regenerate the package contract.
- Installation or release behavior → update getting started and the README only if the top-level path changes.
- Release delta → add a change file (see [Release change files](#release-change-files)). Do not edit `CHANGELOG.md` directly.
- Tool changes → update `references/tools.md`, the owning workflow guide, tests, and the README only if the tool changes the public product story. Do **not** add a full parameter table to the root README.
- Refresh screenshots when UI changes make them materially misleading. Commit only optimized publication assets; keep raw captures out of the VSIX and measure package-size impact when README media changes.
- For docs-only work, run appropriate lightweight checks: generated-doc drift, Markdown links/anchors, and VSIX inventory when bundled docs or media change. Keep smoke-test notes concise and checklist-based.

## Release change files

Versions and changelogs come from change files, not from an AI reading commits. Every change that ships adds `.release/changes/<short-name>.md` **in the same commit**:

```markdown
---
vscode: minor
desktop: minor
---

User-facing note: what changed and, for a fix, what happened before.
```

- List each product the change ships in (`vscode`, `desktop`, `cli`, `sdk`, `assistant`) with `patch` (fix or noticeable internal change), `minor` (new capability) or `major` (existing users must change something). Check which products ship a path with `unitsForPath` in `scripts/release-plan.mjs`.
- The body becomes a bullet in each listed product's changelog. Write for that product's users, in the style of the existing `CHANGELOG.md` entries. Use separate files when products need different wording.
- `feat:` and `fix:` commits that touch shipped code fail `npm run lint` and `npm run preflight` without a change file. If users have nothing to read about the change, add a `Release-note: none` trailer to the commit message instead.
- `docs:`, `chore:`, `ci:`, `test:` and `style:` commits release nothing unless a change file says so.
- Details: [.release/changes/README.md](.release/changes/README.md) and [.release/README.md](.release/README.md).

## Formatting

- **Format**: `npm run fmt` — formats supported project files with Oxfmt using `.oxfmtrc.json`.
- **Check formatting**: `npm run fmt:check` — verifies formatting without writing files.
- Format touched supported files before validation. `npm run lint` also runs `oxfmt --check`, so formatting drift fails the main verification gate.
- For VS Code format-on-save, install the official Oxc extension (`oxc.oxc-vscode`) and configure it to use the repository's `.oxfmtrc.json`.

## Verification

Choose verification based on the type of change:

### Main code changes (production code, shared libraries, extension runtime, tests, build config, tool definitions)

Run full verification before considering the task complete:

1. `npm run lint` — checks Oxfmt formatting, type-checks all tsconfigs (`tsc --noEmit`), and runs oxlint. Fix **all** errors and warnings.
2. `npm test` — runs the vitest suite. Fix any failures.
3. `npm run test:storage` — **only** when you changed `src/storage/retrieval`, `src/indexer`, `src/core/retrieval`, `src/core/memory`, the shared contract tests in `src/test`, or the LanceDB dependency. These tests use real LanceDB stores and forked indexer workers, so a local `npm test` leaves them out. `npm test -- --all` runs everything in one go, as CI does.

All must pass cleanly (zero exit code, no warnings).

### Before pushing: `npm run preflight`

Changes go straight to `main`, so CI is the first place a bad push is caught, and every red `main` blocks releases. Focused tests and a passing working tree are **not** enough: most CI failures came from full-suite tests nobody ran (hardcoded feature lists and model counts), CI-only gates (`cli:bundle`, `test:core-sdk-consumer`, a clean `npm ci`), or a commit that differed from the validated working tree.

Run it when the commit could plausibly fail CI: code, tests, build or test config, dependencies, workflows, tool/model/package catalogues, or generated docs inputs. Skip it for commits that only touch Markdown docs, `.release/changes/` files, or other text no gate reads; run `npm run fmt:check` (and `npm run docs:check` for bundled docs) instead, and say you skipped preflight.

1. Commit the change, then run `npm run preflight` (about 3 to 4 minutes on an idle machine). It checks out the exact `HEAD` commit in a temporary worktree, so uncommitted files and other agents' work in this checkout are excluded, then runs `npm ci`, `lint`, `build` and `npm test`, plus `test:core-sdk-consumer` when SDK packages or dependencies changed, `cli:bundle` with the packaged CLI smoke test when CLI, package, or dependency files changed, and `actionlint` when workflows changed. Its `npm test` includes the storage tests only when the paths listed above (or the test runner) changed.
2. On failure it prints the failing tests or errors and the full log path. Fix, commit, and rerun. A pass is recorded against the commit's tree, so rerunning an unchanged tree returns immediately.
3. Add `--linux` when touching platform-specific code (terminals, shells, sandbox, keychain, paths): it reruns lint, build and test in a `node:<.nvmrc major>` container through Docker/Colima, which catches Linux-only failures.
4. If someone else pushed first, rebase and rerun preflight. When the rebase applied cleanly and no upstream commit touched the same files, it recognises the same change and reuses the earlier pass in seconds. It runs in full when you resolved a conflict, upstream edited one of your files, or you pass `--force`. Do not use `--force` just because you rebased.

The opt-in `.githooks/pre-push` hook refuses a push whose branch tip has no passing preflight. Enable it with `git config core.hooksPath .githooks`; skip once with `git push --no-verify`.

When changing a shared catalogue (browser gateway data-plane features, model catalogues, the tool registry, package contributions), search for tests across `src/`, `packages/` and `apps/` that pin it, and prefer asserting against the exported source of truth over a second hardcoded copy.

### Spikes / experiments / one-off scripts / docs-only changes

Full-project lint + test is **not required** by default.

Use lightweight verification appropriate to the task (for example: run only the script, run a focused test, or do no execution for docs-only edits).

When full verification is skipped, explicitly state:

- what was skipped,
- why it was skipped,
- and what validation was run instead (if any).

### Testing gotchas

Recurring causes of slow or flaky tests in this repo:

- **Never run real git or recursive file work on the shared `/tmp`.** Its size depends on the machine, so tests that do will time out unpredictably. Use `fs.mkdtempSync(path.join(os.tmpdir(), "..."))` and clean up. `AgentSessionManager.test.ts` stubs checkpoints by default; call `useRealCheckpoints()` with a temp workspace only when a test verifies real checkpoints.
- **Tests never see the real home directory.** [src/testing/isolatedHome.ts](src/testing/isolatedHome.ts) is a setup file in every vitest config: it points `HOME` at an empty temp folder per test file, so nothing reads or writes the developer's `~/.agentlink`. A test that needs home-directory content must create it there. It also puts the running Node first on `PATH`, because version-manager shims fail without their home state.
- **Tests do not flush to disk.** [src/testing/skipFsync.ts](src/testing/skipFsync.ts), also a setup file in every vitest config, makes `fsync` a no-op in the test process. On macOS a real `fsync` waits for the drive and queues behind every other flush on the machine, which made state-saving tests several times slower and made parallel files slow each other down. Child processes that tests start still flush for real. Set `AGENTLINK_TEST_REAL_FSYNC=1` to restore the real calls.
- **Wait for the work, not the clock.** Await the promise or event that signals completion instead of polling with wall-clock deadlines or short sleeps. When you do poll, use `vi.waitFor` or Testing Library's `waitFor` without a `timeout`: [src/testing/patientWaits.ts](src/testing/patientWaits.ts) raises their 1-second default to 10 seconds in every vitest config, because CI runners often stall for longer than a second. Tests and hooks get 30 seconds.
- **Do not reserve a port with `listen(0)` and release it.** The system can hand it to another test at once. Let the server under test bind port 0 itself, or use `freePort()` in `apps/server/src/testSupport.ts`.
- **Heavy tests (LanceDB, real subprocesses, git) need a timeout that holds under full-suite load**, not one tuned on an idle run.
- **A stage can never finish sooner than its slowest file.** Vitest runs files in parallel but the tests inside one file in order. Keep files under about 10 seconds: split them, or run one as several parallel parts with `partitionTests` from [src/testing/testParts.ts](src/testing/testParts.ts) (see `BrowserGatewayApp.part2.test.ts`). Tests in different parts overlap, so they must not share fixed ports or paths. Splitting only helps a stage with idle cores (it took `packages/workspace-host` from 15s to 10s). The root suite keeps every core busy and `apps/server` is limited by the child processes its tests launch, so those only get faster by doing less work: measure before and after.
- **`npm test` skips the storage tests locally.** `STORAGE_TESTS` in `scripts/run-tests.mjs` lists them (`src/storage/retrieval/**`, `src/indexer/workerFixture*`). CI runs them because `CI` is set; `AGENTLINK_STORAGE_TESTS=1` or `0` overrides. Running a file directly with `npx vitest run <path>` is unaffected.
- **Root `npm test` runs every stage and lists all failures.** `scripts/run-tests.mjs` builds the workspaces, then runs root vitest, each `packages/*` and `apps/*` test script, and the `scripts/*.test.mjs` suites (`npm run test:scripts`), continuing past failures and printing per-stage timings at the end. Root vitest runs alone because it keeps most cores busy; `apps/server` then runs beside the small stages, whose output appears as a block when each finishes. `npm test -- --serial` runs one stage at a time when you suspect the overlap. For a quick check of one app, run `npx vitest run` in its `apps/<name>` folder.
- **Before blaming your change for a failure, check it on clean `main`** (rebuild `packages/core` first, since tests import its build output).

## Adding or Changing Tools

For tool, prompt, or provider changes affecting Claude through Meridian, consult
[meridian-integration](.agents/skills/meridian-integration/SKILL.md). The companion
plugin consumes the current tool catalog directly; check its identity, session,
handoff and explicit-deferral contracts rather than maintaining a second name list.

When adding a new tool or changing tool parameters:

1. Add or update its metadata in `src/shared/toolRegistry.ts`
2. Add or update its input schema in `src/shared/toolSchemas.ts`
3. Wire the tool definition and dispatch path in `src/agent/toolAdapter.ts`, following the cross-layer forwarding guidance below
4. Add or update handler/unit tests for definitions, dispatch, and result behavior. When new callback or request data crosses layers, include a production composition-boundary test that proves the terminal consumer receives it.
5. Keep the VS Code and browser surfaces in parity when the tool affects shared session state or user-visible events
6. Update `references/tools.md` plus the owning workflow guide; update `README.md` only when the tool materially changes the public product story
7. If the change alters what the built-in documentation skill distills (new user-facing capability area, mode, or setting — see [Public Documentation](#public-documentation)), update that skill too
8. Run `npm run release -- --install` to rebuild and reinstall the extension. (Not when developing the agent, though)

## Cross-Layer Callback and Request Plumbing

- TypeScript intentionally permits a callback to omit trailing parameters, even with `strict` and `strictFunctionTypes`. When adding or changing callback/request data, search every wrapper, adapter, copied context, and composition root; do not rely on type-checking to detect a dropped optional or trailing value.
- For pass-through callbacks, use a handler typed from the canonical contract and forward the complete argument tuple (for example, `(...args) => target(...args)`), or pass an already-bound handler directly. Do not manually enumerate positional arguments unless the adapter is deliberately transforming them.
- Prefer a single request object for internal callback contracts expected to evolve. Forward the whole request object; when constructors should be forced to acknowledge new fields, use required keys whose values may include `undefined` rather than optional keys.
- Add a composition-boundary regression test that sends distinctive data through the production wiring and asserts that the terminal consumer receives it. Producer and consumer unit tests alone do not verify the seam between them.

## Tool Usage and Feedback Review

- Run `npm run telemetry:tools -- --top 60` to inspect the local aggregate tool-usage report before changing an existing tool because of anecdotal friction, apparent underuse, or a suspected failure pattern.
- Run `npm run telemetry:context` to inspect local context-window telemetry: large usage jumps between API requests (with per-source attribution, e.g. `tool:read_file`), post-condense estimate gaps, estimated static request floor, retrieved-context omission, and envelope overflow. Use it before tuning prompts, tool disclosure, condense thresholds, the post-condense token estimate, or investigating "context suddenly full" reports.
- Run `npm run telemetry:sessions` to inspect goal-level session outcomes: per-turn wall-clock decomposition, provider-reported cache coverage/share, resource use per self-reported completion, background agent cost/benefit, and named sanity indicators. Use it before and after changing prompts, context/tool disclosure, delegation/review behavior, or approval mechanics; do not treat self-reported completion as verifier-passed success.
- Run `npm run telemetry:mcp-auth` to inspect local MCP OAuth connection attempts, browser-open bursts, cross-window lease contention, blocked reasons, refresh fallbacks, and trigger attribution. The event stream records bounded categories and locally salted server identities; it never records tokens, headers, authorization URLs, callback parameters, or raw SDK errors.
- Run `npm run eval:routing` before and after changing prompts, tool descriptions, or tool disclosure. It sends the golden tasks in `src/evals/goldenTasks.ts` to a live model with AgentLink's real system prompt and tool catalog, and grades which tools the first response uses (tools are never executed). Set `AGENTLINK_EVAL_BASE_URL` (OpenAI-compatible, e.g. local Meridian `http://127.0.0.1:3456/v1`) and `AGENTLINK_EVAL_MODEL`; optional `AGENTLINK_EVAL_RUNS` (default 2), `AGENTLINK_EVAL_TASKS`, `AGENTLINK_EVAL_API_KEY`, and `AGENTLINK_EVAL_PROMPT_PROFILE` (`compatibility` or `reasoning`; default is AgentLink's own choice, compatibility for non-Codex providers). Prompt edits should pass on both profiles. Reports go to the ignored `telemetry-reports/evals/`. It measures routing, not task completion.
- Use `npm run telemetry:tools -- --compare <versionsA>..<versionsB>` to compare tool usage between extension version sets (e.g. before/after a prompt change); the key-signals table covers spawn rate, background blocking time, and `execute_command` approval paths.
- Use `npm run telemetry:tools:csv` when a sortable export is useful. Generated files under `telemetry-reports/` are ignored and must not be committed.
- In dev builds, inspect relevant entries with `get_feedback` before changing tool behavior. Do not delete feedback until the issue has been addressed or deliberately declined; delete only reviewed stable IDs, not filtered-list positions.
- Treat raw call counts as directional, not as an availability-normalized adoption rate. The current telemetry does not yet say how often a tool was advertised, and legacy outcome aggregates may classify structured rejections as successful calls. See [plans/tool-usage-observability-and-adoption-plan.md](plans/tool-usage-observability-and-adoption-plan.md).
- After adding or materially changing a tool, dogfood it and rerun the report to check that it appears under the expected name/mode, records the intended outcome, does not introduce unknown parameters, and has corresponding feedback reviewed.

## Project Structure Boundaries

- `src/core/**` is for portable, surface-neutral runtime contracts and logic only. Do not put VS Code, browser gateway, webview, CLI, or product-surface-specific names/behavior there.
- Surface-specific composition belongs in the owning surface package: VS Code in `src/agent`/`src/integrations`/extension composition, browser gateway in `src/browser-gateway`, webview UI in the relevant `webview` package.
- If a concept may later be packaged as reusable core, name it generically (`sessionProtocol`, `modelAuth`, `capabilityPolicy`) and keep host-specific labels such as “Ask Agent tab” or browser routing in the surface layer.

## Surface Parity

- VS Code is the reference agent surface. The CLI, Assistant, Ask Agent (in Desktop and the browser gateway) and SDK-based agents should get its capabilities by porting shared code into the SDK packages as opt-in pieces, not by building new versions.
- Match VS Code's tool names, schemas and results, record differences as gaps, never regress VS Code, and keep each surface's own role (Assistant persona and jobs, Ask Agent's projectless default, CLI terminal UX).
- Load [surface-parity](.agents/skills/surface-parity/SKILL.md) before changing tools or agent behavior on any non-VS Code surface or in `packages/`.

## Pull Requests from `agentlink-assistant[bot]`

The software factory (AgentLink Assistant) opens these PRs from `agentlink/*` branches and owns them until they are merged or closed. It watches them for review comments and failed CI, and pushes its own fixes.

- **Review only.** Do not fix issues, push commits, or rebase these branches, and do not offer to, unless the user explicitly asks you to take one over. An unexpected push also disrupts the factory's watcher, which expects the head it published.
- **Put anything that needs fixing in an inline comment**, with the problem and the outcome you want. The body of an approving review is treated as a notice, not feedback, so a request written only there is not picked up.
- When follow-up changes land, review the new commits before recommending a merge. The user merges.

## File Naming Conventions

- Match existing local conventions before creating new files.
- Use `PascalCase.ts` / `PascalCase.tsx` for modules whose primary export is a class, React component, provider, manager, or named UI/type object.
  - Examples: `AgentSession.ts`, `BrowserGatewayService.ts`, `Composer.tsx`.
- Use `camelCase.ts` for utility modules, functions, registries, policies, feature logic, and non-component shared code.
  - Examples: `randomId.ts`, `applyDiff.ts`, `questionDetection.ts`.
- Test files should mirror the subject file exactly and append `.test`, e.g. `AgentSession.test.ts`, `randomId.test.ts`.
- Use lowercase/kebab-case for docs, plans, scripts, CSS/assets, generated/conventional files, and externally named directories.
- Avoid case-only renames. On macOS/default Git settings, perform renames through an intermediate filename if casing must change.
- Import paths must match the on-disk casing exactly.

## Browser Remote Gateway

AgentLink ships a browser-based remote control surface for the built-in agent. A shared helper process serves the browser UI on a stable port (`agentlink.browserGatewayPort`) and routes to per-VS-Code-window API/SSE bridge servers by instance ID, so one URL can switch between all open windows. Full architecture snapshot: [plans/browser-remote-session-status-handoff.md](plans/browser-remote-session-status-handoff.md).

### Chat Activity Shelf

The **Chat Activity Shelf** is the resizable region between the chat transcript and the composer. It is the shared home for session activity and controls that should remain visible near the input without becoming transcript messages: context/progress indicators, queued messages, TODOs, questions and approval cards, MCP/provider status, interrupted/running state, and Agent Fleet. The composer is not part of the Chat Activity Shelf. New components in this region must preserve its bounded, internally scrollable layout and remain in parity between the VS Code and browser chat surfaces.

**Any change to chat state, session state, agent events, or UI surfaces must be considered against the browser remote view** — it is a first-class surface, not a debug page, and regressions there are easy to miss because the VS Code webview keeps working.

When touching these areas, keep the browser in sync:

- **Session/chat state** — the browser mirrors foreground session state through [src/browser-gateway/BrowserGatewayService.ts](src/browser-gateway/BrowserGatewayService.ts) (`BrowserGatewayWireSessionState`, `getSessionState()`). New fields on `ChatState` / `AppState` / foreground projection (mode, model, tokens, context budget, todos, debug info, queue, detected-question, restoring-session, etc.) typically need to flow through here too, or the browser will silently lag VS Code.
- **Agent UI events** — approval/question/idle/progress events are published via [src/agent/AgentUiPublisher.ts](src/agent/AgentUiPublisher.ts) and consumed in `BrowserGatewayService.applyEvent`. A new event kind that the VS Code webview reacts to should be handled here and, if user-visible, surfaced in the browser app.
- **Gateway endpoints** — browser-initiated actions (send, attach, `@`-mentions, thinking toggle, mode/model/write-approval changes, approval/question submit, `/mcp` open, debug refresh, media paste/drop) round-trip through [src/browser-gateway/BrowserGatewayServer.ts](src/browser-gateway/BrowserGatewayServer.ts) and extension runtime state on [src/agent/ChatViewProvider.ts](src/agent/ChatViewProvider.ts). New user-triggered actions that affect session state usually need a matching gateway endpoint rather than browser-local state.
- **Shared rendering** — prefer the shared primitives used by both surfaces: [TranscriptMessageList.tsx](src/agent/webview/components/TranscriptMessageList.tsx), [src/shared/ui/](src/shared/ui/) (`Panes`, `Meta`, `Composer`, `ComposerBox`, `ToolbarSelector`), [src/shared/composerBehavior.ts](src/shared/composerBehavior.ts), [src/shared/chatProjection.ts](src/shared/chatProjection.ts). Most historical parity regressions came from browser-only rendering diverging from VS Code.
- **Read-only constraints** — the browser is intentionally read-only for diffs and has no remote shell surface. Do not add write/exec paths to the browser surface. The one exception is Ask Agent's per-chat scratch folder (`src/browser-gateway/helper/askAgentSandboxWorkspace.ts`): commands run only inside the macOS sandbox, confined to that chat's folder with no network, and never reach the user's projects or a VS Code terminal.
- **Multi-window** — browser gateway instance IDs are persisted in `workspaceState` (not `globalState`) so multiple VS Code windows register distinctly in the helper registry. Preserve this when touching [src/extension.ts](src/extension.ts) activation/lifecycle.

The browser webview (`src/browser-gateway/webview/`) has its own tsconfig and is **excluded from the root `tsc` program** — lint type-checks each webview tsconfig separately. Don't re-add it to root `tsconfig.json`.

If a new feature genuinely cannot work over the browser gateway (e.g. requires a VS Code-only API with no snapshot equivalent), gate it explicitly rather than silently regressing the browser surface.

## Browser/Webview ID Generation

Browser gateway pages may run over LAN HTTP, where `crypto.randomUUID()` is unavailable because the page is an insecure browser context. In browser/webview code, use `randomId()` from `src/shared/randomId.ts` instead of calling `crypto.randomUUID()` directly. This matters for Ask Agent/browser gateway flows because failures can happen before request/logging paths and look like the UI silently does nothing.

## Local planning files

- Files under `plans/` are local-only working documents and are intentionally Git-ignored.
- Do not force-add, stage, or commit any `plans/` path.
- Before committing all changes, verify that no `plans/` path is staged or tracked.
