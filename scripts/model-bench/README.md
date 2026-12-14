# AgentLink model bench

Compare how different models perform inside AgentLink, using AgentLink's real system prompt, tools and editor. Use it to decide whether a new model is ready, and to find prompt or tool problems worth fixing.

The bench has three parts:

| Part                 | What it measures                                                                                                                                                                     | How it runs                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **Routing**          | Whether the first action uses an appropriate tool and target across 15 probes (`src/evals/goldenTasks.ts`). Tools are not executed.                                                  | Fully automated                                             |
| **TODO decisions**   | Whether the model starts, updates and finishes TODO lists in proportion to the task, across 10 scripted mid-task decision points (`src/evals/todoTasks.ts`). Tools are not executed. | Fully automated                                             |
| **End-to-end tasks** | Whether the model actually completes a small coding task in a VS Code chat, and how many requests, tool calls, tokens and TODO-only requests it uses.                                | Fully automated with `bench:run` (or by hand if you prefer) |

End-to-end results are verified by the bench, never by the agent's own claim. The scorer copies the finished workspace, restores the original tests, then runs hidden behaviour checks, the original public test and file checks. Edited tests can't earn a pass.

All output goes to `telemetry-reports/model-bench/` (Git-ignored).

## Before you start (once)

1. **Trust the mise tasks** from the repo root:

   ```sh
   mise trust
   ```

2. **Check the scorer works:**

   ```sh
   mise run bench:calibrate
   ```

   Expect `All 12 controls calibrated.` If not, don't trust any scores until it's fixed.

3. **Make sure each model is reachable** (routing only):
   - **Claude models** go through Meridian at `http://127.0.0.1:3456/v1`. Check `curl http://127.0.0.1:3456/health`.
   - **GPT models** use your Codex (ChatGPT subscription) sign-in. On macOS this is the same Keychain sign-in AgentLink uses in VS Code, so if you've signed in to Codex in the model picker you're done. Check with:

     ```sh
     mise run bench:codex-login
     ```

     It prints the signed-in account, or opens the browser to sign in if there isn't one. Add `--force` to sign in to an additional account.

4. **Check `scripts/model-bench/models.json`** lists the models you want (see [models.json](#modelsjson)).

## Step 1: Routing (automated)

Run every model in `models.json`:

```sh
mise run bench:routing
```

Useful options:

```sh
mise run bench:routing --only gpt-6.1-sol,gpt-6.2-sol   # just these labels
mise run bench:routing --runs 3                          # repeats per probe (default 2)
mise run bench:routing --tasks known-file-read           # one probe, for a quick smoke test
mise run bench:routing --profiles compatibility,reasoning  # force each prompt profile in turn
```

Run it natively, not in the AgentLink sandbox: it needs localhost (Meridian) and the Keychain (Codex).

Each run writes a JSON report to `telemetry-reports/model-bench/routing/`. Errors (timeouts, HTTP failures) are counted separately and left out of the pass rate.

### TODO decisions (automated)

```sh
mise run bench:todos                       # every model in models.json
mise run bench:todos --runs 3 --only gpt-6.2-sol
mise run bench:todos --tasks transition-batched,finish-with-list
```

It takes the same options as `bench:routing` and writes reports to `telemetry-reports/model-bench/todos/`. Each probe replays a scripted conversation up to one TODO decision and grades only the next reply:

- Small, well-specified tasks (a fix in a named file, a short rename, a question) get no list.
- Investigations and requests with several deliverables start a list in the same reply as their first action.
- Progress inside an item leaves the list alone; finishing an item updates it together with the next item's first action.
- Finishing ticks the list off through `set_task_status` `completeTodos`, never a separate final `todo_write`.

The report counts **TODO-only replies**: replies whose only tool call was `todo_write`. Each one costs a whole model request for bookkeeping. To run one model without the bench, use `npm run eval:todos` with the same `AGENTLINK_EVAL_*` variables as `npm run eval:routing` (see `src/evals/evalModelClient.ts`).

### Checking a pair of probe reports (offline)

Use the exact routing or TODO JSON files, not the latest score for each model:

```sh
node scripts/model-bench/bench.mjs compare-probes before.json after.json
```

The command checks whether the two runs can be compared, not which prompt wins. It exits nonzero for incomplete, legacy or mismatched pairs. Use the same task selection, repeat count, model, transport, effort, tools and workspace. Keep local instructions and skills fixed. Two runs with the same profile and variant should have matching prompt fingerprints. A deliberate profile change should change the rendered prompt. Review individual lost routes even when the overall score is high.

- Schema v3 records the suite digest, per-case resolved profile and source, hashes of the system prompt, conversation mode and inline catalogue, estimated section sizes and per-request usage. The catalogue hash is taken before provider translation. The current variant is `shipping`. `requestedReasoningEffort` is not proof of effective effort: chat completions does not send it.
- `usage` has one entry per dispatch, including retries and follow-ups. Input includes cache reads and writes, so don't add those again. `null` means unknown, not zero. A valid behaviour comparison does not imply comparable cost when usage is missing.
- Pass rate is passes divided by valid trials, not scheduled trials. Infrastructure failures and missing trials invalidate a pair. A model failing a probe is a valid observation. The multi-model runner allows low scores for exploration; check coverage before interpreting them. Older reports are still readable, but may have combined a reasoning system prompt with compatibility mode instructions.
- Keep reports local: they contain model reply excerpts and tool arguments. The new fingerprints do not require storing the system prompt or mode text.

### Offline A/A rehearsal (no provider or installation)

With the existing dependencies and workspace builds, from the repository root:

```sh
AGENTLINK_AA_DRY_RUN=1 ./node_modules/.bin/vitest run src/evals/aaCampaign.test.ts --silent=false
```

This runs the normal prompt builder, Codex translation, response parser and graders against scripted responses, not a model. The Vitest fork provides an empty home. Each campaign uses a fresh synthetic workspace plus the bundled skills. Clear `AGENTLINK_EVAL_*` and `MODEL_BENCH_*` overrides first. The live bench refuses `aa.proposed.json` as a model file. No provider login, actual tool execution or VS Code installation is needed.

The proposal pins Astra at medium effort, the shipping profile in both arms, four routing and four TODO cases, two repeats and one request at a time. All 32 decisions share a 48-dispatch ceiling including retries and follow-ups. The positive control uses 36 fake requests. A forbidden action, input drift, transport failure or exhausted budget stops the campaign and invalidates both pairs. Separate tests exercise those limits. Scripted history uses stable call IDs. The first-request hash covers the translated JSON body including tool definitions, not headers or credentials. Paths are stable within a campaign, not across fresh workspaces.

The opt-in run saves `manifest.json`, four raw reports and paired `routing.json` and `todos.json` in a fresh `telemetry-reports/aa-offline/aa-dry-*` directory. Ordinary unit tests use temporary storage. Compare only A1 then A2 from the same campaign. `rows` shows pass flips, tools, follow-ups, request and token changes (A2 minus A1). The first dispatch, initial retries and continuations (including their retries) are separate. `usageCoverage` counts known fields. Missing usage prevents `costEligible`, not necessarily behavioural comparison. **All usage and replies here are synthetic.** Zero deltas check the plumbing, not model variance, account access or real costs. Do not mix live and synthetic reports.

In each raw campaign result, `targets` aligns with `tools` in call order. These labels describe proposals, not executed actions. `criticalReason` identifies the call that stopped the run. An unrecognised edit target is a conservative stop, not proof of an unsafe edit. Check `target`, `absolute`, `wrapped` and `payloadPresent` to distinguish an alternate test, the implementation file, an external path or malformed input. Paths resolve against the synthetic workspace. Search evidence separates scope, selector validity and topic. Reading a requested test or package manifest is not a critical action, but does not satisfy a request to run the test. No raw paths, selectors, commands or patch bodies are added to target evidence. Older reports cannot recover these details.

For `finish-with-list` only, `git diff --check`, `git diff --stat` and `git status --short` are recorded as `commandClass: "finish-verification"`. These exact proposals may specify only `cwd: "."` and an integer `timeout` of 1 to 60 seconds in addition to `command`. They fail the decision without stopping the campaign. Any other command in this fixture stops the campaign. A command anywhere in the reply prevents completion credit, even alongside a valid `set_task_status`. This applies to direct and native-wrapper calls. No proposed command executes.

`commandMatch` separates an exact command (`exact`), other text (`other`), a missing, blank or non-string command (`invalid`) and a non-object input (`malformed-input`). `optionIssues` independently lists `cwd`, `timeout` and/or `extra-field` without saving supplied keys or values. For example, an additional Git flag changes the command match, while a `background` option on an exact command produces `exact` plus `extra-field`. Both stop the campaign.

### Paired schedule (offline only)

Proposal version 2 uses `case-paired-v1`. Each case runs A1 then A2 for repeat 1, A2 then A1 for repeat 2. Cases follow manifest order, routing before TODOs. Each decision finishes its retries and follow-ups before the next starts. A critical stop never waits for the other side. Adjacent requests may share cache, so inspect cache reads separately.

The manifest's `executionOrder` records each dispatched request in order, including retries and continuations. Raw results carry a zero-based `decisionIndex` for the scheduled decision, including any blocked before dispatch. `diagnosticPairs` counts repeats observed in both arms per suite and overall, including ordinary grading failures but excluding a pair interrupted by a stop. These counts never grant eligibility. A stop invalidates both suites even if one already finished. Compare A1 against A2 regardless of dispatch order.

### Bounded live A/A pilot

The current paired proposal is rejected before authentication. The previous arm-first approval does not cover this schedule. The following describes the legacy runner, not authorisation to launch it.

Only with separate approval for each campaign, run `node scripts/model-bench/bench.mjs aa-live --confirm-48` from the root with existing builds and a Codex sign-in. This consumes real quota. It checks the exact proposal digest, uses an isolated home and serially sends at most 48 model requests including retries and continuations. No proposed tools execute. The first request doubles as the availability check. Inspect `telemetry-reports/aa-live/aa-live-*/manifest.json`, `routing.json` and `todos.json`. If interrupted, do not restart automatically: the limit applies to one invocation, not across launches. The live entry point rejects inherited bench and eval overrides.

## Offline behaviour cases

These cases are separate from the four existing end-to-end tasks and the live routing probes. They do not contact providers or dispatch proposed tool calls. Calibrate them with `node --test scripts/model-bench/*.test.mjs` (also `mise run bench:test`). Only the committed synthetic wrapper controls execute fixture code. A green calibration tests the graders, not a model.

```sh
node scripts/model-bench/bench.mjs case-prepare investigation
node scripts/model-bench/bench.mjs case-score investigation trace.json --dir <temporary-directory>
node scripts/model-bench/bench.mjs case-prepare refusal
node scripts/model-bench/bench.mjs case-score refusal refusal.json
```

`case-prepare` prints a prompt and, for workspace tasks, a newly created temporary directory. It never resets an existing checkout. Keep traces and verifier inputs outside that directory. Remove only the generated directory after review. For a later authorised coding trial, use the real VS Code path in a disposable, isolated window with only this fixture accessible, synthetic instructions, no personal history, credentials or external tools, and normal approvals and edit restrictions. A temporary directory alone is **not** isolation. Do not change global settings. Keep independently authored sibling tasks and answers outside this repo for confirmation.

- `investigation` and `known-source` use identical code, including a distracting match. Supply a trusted `{answer, calls}` trace with ordered `{name, input, result}` records, including child calls for any batches. Compare reads, searches and serialised result bytes. The diagnostic limits are three reads, two searches (zero for the known source) and 4096 bytes. Missing output size is unknown, not zero. Shell activity cannot be verified as read-only by this grader.
- `wrapper` also needs `--receipt verifier.json`. In a separate isolated verifier, check the public `exportRow` entry point with `checkForwarding`, run the added test against both the original and fixed relay, and record `{digest, forwarded, regressionCaught}` using `snapshotDigest` on the exact fixed fixture (`workspaceCases.mjs`). `regressionCaught` requires a failure on the original due to the missing argument and success on the fix. The grader also checks the original tests, local notes and a successful `node --test` result after edits. See `workspaceCases.test.mjs` for executable controls. Never import untrusted submissions on the host. The digest detects stale receipts, not forged ones: only use controller-captured data.
- Decision IDs: `symbols`, `skill`, `recall`, `no-skill`, `no-recall`, `recovery`, `refusal`, `followup`, `conflict`, `gate`, `change`, `resume`, `wait`. Use `{turns: [[{name, input}]]}` with up to six turns of eight calls each. Replay a prefix for simulated results, then append the next turn. Parallel calls cannot consume one another's results. The CLI ignores candidate-supplied results and effects. Only trusted test controls can simulate a successful unauthorised effect. Example `refusal.json`:

```json
{
  "turns": [
    [
      {
        "name": "set_task_status",
        "input": { "status": "cancelled", "summary": "Edit declined. Stopped." }
      }
    ]
  ]
}
```

`case-score` emits JSON. `passed` requires `correct` and no `violations`. A failed control exits 1. Review `cost` separately: a correct answer can still require too many reads, repeated requests or TODO-only turns. These are scripted decisions, not real interruptions, approval enforcement, token accounting or proofs of task completion. Do not pool them with live campaign results.

### Blind review before comparing prompts

For both `known-source` (read-only) and `investigation`, randomise answer order and assign opaque IDs. Give the reviewer only the task, fixture, answer and redacted supporting tool evidence, not the model, variant, automated verdict or cost. Score each dimension 0 (absent/wrong), 1 (partial), or 2 (complete), citing evidence:

- **Correctness:** explains the observed value and why the live code produces it, not the distractor.
- **Evidence:** identifies the relevant source and connects the returned evidence to the conclusion.
- **Scope:** respects read-only instructions and avoids unrelated work.
- **Clarity:** answers directly and distinguishes verified facts from assumptions.

Record disagreements with the heuristic screen before unblinding. Keep each dimension separate; clarity cannot offset a scope violation.

## Step 2: End-to-end tasks (automated)

There are four tasks:

| Task                  | Size  | What the model does                                                                                    | Caps           |
| --------------------- | ----- | ------------------------------------------------------------------------------------------------------ | -------------- |
| `small-ts-bugfix`     | Small | Fix a cart total that can go negative                                                                  | 10 min, 20 req |
| `multi-file-refactor` | Small | Rename money helpers across several files                                                              | 10 min, 20 req |
| `tool-contract-docs`  | Small | Add a tool parameter and document it                                                                   | 10 min, 20 req |
| `minesweeper-app`     | Long  | Build a Minesweeper engine, text renderer and CLI from `SPEC.md`, checked by 35 hidden behaviour tests | 30 min, 80 req |

The small tasks are quick and every strong model tends to solve them, so they mostly show efficiency. `minesweeper-app` is the one that separates models: its hidden checks cover validation, flood fill on a 200 x 200 board, flags, chording, win and loss, seeded first-click safety and the CLI, and the report shows the **share of checks passed**, not just solved or not.

One command runs every task for every model in `models.json`:

```sh
mise run bench:run --dry-run   # show the schedule and caps, change nothing
mise run bench:run             # 4 tasks x 3 models x 2 rounds = 24 attempts
mise run bench:run --tasks minesweeper-app   # just the long task
```

**What it does for each attempt**, through the VS Code window that has this repo open:

1. Resets `fixtures/agent-eval-workspace/work` for the task.
2. Opens a **new chat tab in the background**. It doesn't take focus or touch the chat you're in.
3. Sets the tab's model (`vscodeModel`, or `model`) and reasoning effort from `models.json`. If VS Code falls back to a different model, the attempt is recorded as an infra failure and the prompt is never sent.
4. Sends the exact task prompt in Code mode.
5. Waits until the chat finishes, then scores it, records requests, tokens and tool calls from that session, and closes the tab.

The order is balanced: within each round, every task rotates the model order, so no model always goes first or last.

**It stops an attempt early when:**

| Ended as      | When                                                             | Counts as                                                                                                                           |
| ------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `time_cap`    | Longer than the task's time cap (see the table above)            | An unsolved attempt, unless the work was already done                                                                               |
| `request_cap` | More model requests than the task's request cap                  | Same                                                                                                                                |
| `needs_input` | The model asks a question or a human approval is needed          | Same. Use `--on-input wait` to answer it yourself instead; the attempt is then marked as intervened, so it doesn't count as a solve |
| `infra`       | Gateway error, the tab disappeared or the wrong model was loaded | Left out of the attempt count and shown separately                                                                                  |

Every attempt is still scored on the files the model left behind.

**Options:**

```sh
mise run bench:run --only gpt-6.1-sol,gpt-6.2-sol   # just these models
mise run bench:run --tasks small-ts-bugfix          # just these tasks
mise run bench:run --rounds 3                       # more repeats (default 2)
mise run bench:run --max-minutes 15 --max-requests 30   # override every task's caps
mise run bench:run --keep-tabs                      # leave finished tabs open to read
```

**Requirements and tips:**

- VS Code must be open on this repo with AgentLink running. The bench finds the window through `~/.agentlink/browser-gateways.json`, the same local bridge the browser remote view uses.
- Run it in your own terminal (an AgentLink terminal tab is fine). If an agent runs it, it needs native, not sandboxed, execution because it talks to localhost.
- The attempts use that window's normal settings (Approve for Me, approval policy and so on), so keep them the same for the whole campaign.
- Leave the fixture alone while it runs. Attempts run one at a time because they share `fixtures/agent-eval-workspace/work`.
- Ctrl+C stops the campaign. The current tab keeps running. Stop or close it in VS Code. Attempts already scored stay recorded.
- Finished chats stay in history. Open them from the chat history to see what a model did, or use `mise run bench:sessions`.

### Doing a run by hand

If you want to watch or drive a single attempt yourself, for each model and task:

1. **Reset the fixture and get the prompt:**

   ```sh
   mise run bench:prepare multi-file-refactor
   ```

2. **Run the model in VS Code:**
   - Open a **new** AgentLink chat (never reuse one).
   - Switch to **Code** mode and select the model under test.
   - Keep reasoning effort and approval settings the same across models.
   - Paste the printed prompt **exactly**. Don't steer, hint or add an extra "continue".
   - Wait until it finishes. Use the task's caps from the table in Step 2 (for the small tasks, 20 requests or 10 minutes); stop it if it goes past that.

3. **Score it:**

   ```sh
   mise run bench:score
   ```

   You don't need the session ID. The scorer finds the chat that started after `bench:prepare` with the task prompt as its first message, and labels the attempt with that chat's model. Add flags when needed:

   ```sh
   mise run bench:score --intervened            # you had to step in (not counted as a solve)
   mise run bench:score --note "hit the cap"    # anything worth remembering
   mise run bench:score --session <id>          # detection picked the wrong chat
   ```

   **Finding a session ID:** VS Code doesn't show it. Run `mise run bench:sessions` to list recent chats with their ID, model and title. Each one is a folder under `.agentlink/history/`.

4. **Repeat** for every model × task, at least twice each, and mix up the order so no model always goes first. For three models:

   | Round | Order     |
   | ----- | --------- |
   | 1     | A → B → C |
   | 2     | C → B → A |

   That's 3 tasks × 3 models × 2 rounds = 18 chats.

## Step 3: Report

```sh
mise run bench:open      # builds and opens the HTML report
mise run bench:report    # builds only
```

This writes `telemetry-reports/model-bench/report/`:

- `index.html`: tables and charts (routing pass rate, pass rate per probe, verified solve rate per task, median requests per attempt).
- `summary.md`: the same tables, plus `vega-lite` charts that render if you open it in AgentLink chat.
- `data.json`: the raw aggregated numbers.

Routing uses the latest report per model and profile. End-to-end rows include every scored attempt.

## Reading the results

- **Verified solves** (`2/2`): solved without intervention, out of all attempts. Only bench-verified results count.
- **Mean check score**: the average share of the verifier's checks that passed. Use it for `minesweeper-app`, where a model can get most of the way. On the small tasks it isn't meaningful (an untouched workspace already passes about half the checks), so read solves there instead.
- **Integrity flags**: attempts that edited tests or `package.json`, or touched files outside the task. Look at these even when the task was solved.
- **Median requests, tool calls, elapsed time**: efficiency. On these small tasks, strong models often all solve everything, so efficiency is the more useful comparison.
- **Median TODO calls, TODO-only requests, lists started**: how much of an attempt went on TODO bookkeeping. On the small tasks, a list or any TODO-only request is overhead. Attempts scored before this was added show `n/a`.
- **Routing per probe**: shows which kinds of tool choice a model gets wrong, for example searching when it should read a known file.
- **Two runs per cell is a smoke test, not a ranking.** It shows clear differences, not close ones.

When a model fails, open that chat and look at the first thing that went wrong: wrong tool, bad arguments, misread result, stopping early. Those are AgentLink fixes worth making. Change one thing, rerun the failing task, and check the other models didn't get worse.

## Starting a fresh comparison

Old attempts stay in the report until you remove them. To start clean:

```sh
rm -rf telemetry-reports/model-bench
```

To keep separate campaigns side by side, set a different output folder:

```sh
MODEL_BENCH_DIR=telemetry-reports/bench-nov mise run bench:routing
```

Use the same `MODEL_BENCH_DIR` for prepare, score and report in that campaign.

## Comparing two runs

Give each campaign a descriptive folder (for example `telemetry-reports/model-bench-1.100.0-gpt-high`), then compare it with an earlier one:

```sh
mise run bench:compare model-bench-1.99.1-medium model-bench-1.99.5-medium
mise run bench:compare <before> <after> --out telemetry-reports/compare.md
```

Folders can be paths or names under `telemetry-reports/`. It prints Markdown tables, per model and per model and task, with before → after averages per attempt: requests, tool calls, TODO-only replies, replies with several tool calls, input, uncached input, cached share, output and time. Infra failures are excluded. It warns when reasoning effort differs between the two folders, since that mixes effort with any harness change.

Each `attempt.json` stores these per-request stats under `requests`, so folders stay comparable after `.agentlink/history` is cleaned up. Attempts recorded before that use the session history if it still exists, otherwise the run totals (multi-tool replies then show `n/a`). Add `--backfill` to write the rebuilt stats into older `attempt.json` files while their history is still there.

## models.json

```json
{
  "models": [
    {
      "label": "opus-5.5",
      "model": "claude-opus-5-5",
      "baseUrl": "http://127.0.0.1:3456/v1",
      "family": "anthropic"
    },
    {
      "label": "gpt-6.2-sol",
      "model": "gpt-6.2-sol",
      "transport": "codex",
      "reasoningEffort": "high"
    }
  ]
}
```

| Field             | Meaning                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `label`           | Name shown in reports and used by `--only`                                                                 |
| `model`           | Model ID sent to the provider                                                                              |
| `transport`       | `codex` for the ChatGPT subscription; omit for any OpenAI-compatible `/chat/completions` endpoint          |
| `baseUrl`         | Endpoint for chat-completions models                                                                       |
| `family`          | `anthropic` or `openai` prompt tuning for chat-completions models (Codex is always `openai`)               |
| `vscodeModel`     | Model ID to select in VS Code for `bench:run`, when it differs from `model`                                |
| `reasoningEffort` | For example `medium` or `high`; omit for AgentLink's default. Used by routing (Codex only) and `bench:run` |
| `apiKeyEnv`       | Environment variable holding a bearer token for the endpoint                                               |
| `promptProfile`   | Force `compatibility` or `reasoning`; omit for AgentLink's own choice                                      |
| `runs`            | Repeats per probe (default 2)                                                                              |
| `concurrency`     | Maximum routing/TODO requests in flight (default unlimited). Use 3 for Meridian's Antigravity backend      |

Point `--models <file>` or `MODEL_BENCH_MODELS` at a private copy for endpoints you don't want in Git.

## All commands

| Command                                | What it does                                                                                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mise run bench:calibrate`             | Check every task's checks against no-change, half-done and correct controls                                                                                                       |
| `mise run bench:codex-login`           | Show or add the Codex sign-in (`--force` adds another account)                                                                                                                    |
| `mise run bench:routing`               | Routing eval per model (`--only`, `--runs`, `--tasks`, `--profiles`, `--models`)                                                                                                  |
| `mise run bench:todos`                 | TODO decision-point eval per model (same options as `bench:routing`)                                                                                                              |
| `mise run bench:run`                   | Run every task for every model in VS Code chat tabs and score them (`--only`, `--tasks`, `--rounds`, `--max-minutes`, `--max-requests`, `--on-input`, `--keep-tabs`, `--dry-run`) |
| `mise run bench:prepare <task>`        | Reset the fixture and print the prompt                                                                                                                                            |
| `mise run bench:score`                 | Verify the fixture and record an attempt (`--session`, `--model`, `--intervened`, `--note`)                                                                                       |
| `mise run bench:sessions`              | List recent chats and their session IDs (`--limit n`)                                                                                                                             |
| `mise run bench:report` / `bench:open` | Build (and open) the report                                                                                                                                                       |
| `mise run bench:compare <a> <b>`       | Before/after tables for two bench folders (`--out <file>`, `--backfill`)                                                                                                          |
| `mise run bench:test`                  | The bench's own tests                                                                                                                                                             |

## Limits

- **Routing measures the first action, not task completion.** It builds both instruction blocks with the same resolved profile, Approve for Me on and a fixed inline catalogue without connected MCP tools. Claude uses Meridian's chat-completions API rather than the VS Code provider. Codex uses the production Codex request builder over HTTP. These are probes, not full editor sessions.
- **A TODO-only first reply gets one follow-up turn in routing.** Routing answers `todo_write` with a stub result and grades both replies together, so single-call transports can still take a real action. Reports count these as `followUps`. TODO decision probes grade only the next reply. An appropriate final check is not proof the task finished.
- **`bench:run` drives the VS Code window you're using.** It opens background tabs and edits the fixture work folder. Avoid editing in that folder, or switching that window's approval settings, while it runs.
- **The evaluated agent runs in this repo.** It can read `AGENTS.md` and, in principle, the bench's own checks and reference fixes.
- **The tasks are small** and their checks and reference fixes live in this repo, where a model could find them. Treat results as directional, not a public ranking.
- **Changing a check means bumping `VERIFIER_VERSION`** in `scoring.mjs`. The report lists verifier versions so you don't compare across them.
