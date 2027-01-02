# Changelog

## Unreleased

## 0.135.0

- feat: capture secrets from web pages without showing the agent

## 0.134.0

- feat(tools): fill browser fields with held secrets without showing them

## 0.133.0

- feat(tools): send held secrets to MCP tools without showing them

## 0.132.0

- fix: persist Quick Ask shortcut retries after a failed save (#150)
- feat(terminal): add autocomplete and validation for tasks.json
- feat(tools): hold secrets from MCP results without showing them
- feat(terminal): allow comments in tasks.json
- fix: show shared question context before the user answers (#148)

## 0.131.1

- fix(terminal): keep the tab you are using selected when agents run commands

## 0.131.0

- Agents are now told to treat passwords, API keys and tokens as secrets: not to print them, put them in commands or files, or ask you to paste them in chat, and to tell you if one is exposed.

## 0.130.3

- Sandboxed commands on macOS now prefer tools you put before `/usr/bin` on `PATH`. Previously, Xcode’s bundled tools could override your chosen versions.

## 0.130.2

- Feedback forwarded to Assistant is now sent as written, with the suspected cause and workaround, so a fix has the paths, commands and settings it depends on. Before, those were replaced with `[removed]`, and a report that started with a file name could be dropped without a message. Only recognisable credentials, such as API keys, are still removed, and raw tool inputs and results still stay on your machine. Agents are told to leave credentials and confidential content out of reports, and Assistant's reviewer blocks a fix that reveals the private project a report came from. A report that cannot be sent is marked **Not sent to Assistant** in the VS Code sidebar.

## 0.130.1

- Fixed a delay that could cause a browser chat message to be sent after the request had already timed out. Sends cancelled before they start now report failure instead of leaving the outcome uncertain.
- Pausing or deleting a watch now cancels an in-progress page fetch instead of waiting for the page to load or time out. Cancellation works during DNS lookup, TLS negotiation and compressed page reads. DNS and connection timeouts are reported separately from cancellations.

## 0.130.0

- Automatic work on code review findings no longer opens a pull request for every small improvement. Bugs, and performance problems and missing tests with high impact, still get their own. Smaller findings are held in the improvement backlog and done together with other work on the same files, or as one clean-up once an area has enough of them. Larger refactors start with a plan that you are asked to agree to. Ask your code review job to add `"impact"` and `"large"` to its findings; without them, everything except bugs is held.

## 0.129.2

- Pausing or rescheduling a job while the scheduler saves due jobs now takes effect immediately. Previously, the job could still run or revert to its old deadline.
- Restore and Undo now check the scope’s record limit before restoring forgotten memories. Undo can still reverse a forget, a clear, or an earlier Undo if the scope was already over the limit, without increasing its previous size.

## 0.129.1

- fix(tools): save quiet generated speech at a normal level

## 0.129.0

- feat(tools): generate speech with generate_audio
- fix(tools): stop single-line speech clips coming back silent

## 0.128.1

- fix(chat): show large web images at full size

## 0.128.0

- feat(tools): search the web for images by topic

## 0.127.3

- fix(terminal): reuse any idle user terminal for tasks

## 0.127.2

- fix(chat): keep condense rows in place when restoring a chat

## 0.127.1

- fix(chat): keep the transcript in sync when switching tabs mid-turn

## 0.127.0

- feat(vscode): recover background command outcomes after reload (#128)

## 0.126.8

- ci(release): publish a verified draft stranded by a failed publish call
- fix: reject unknown close_terminals arguments before dispatch (#129)
- refactor: share MCP tool dispatch and model result formatting (#130)

## 0.126.7

- fix: show the CLI’s Code fallback after a custom mode is removed (#122)
- ci(release): retry the final publish call after a GitHub server error

## 0.126.6

- Automatic pull request follow-ups no longer work on a pull request you have already merged or closed. Assistant now checks it again just before a waiting follow-up starts, drops the follow-up without using a model, and goes on to the next task. Previously it could spend a full attempt on the closed pull request, holding up everything behind it, before the push was refused.

## 0.126.5

- fix: return streamed matches when the cleaned terminal tail is empty (#126)

## 0.126.4

- Memory search now filters before applying the 200-result limit, so earlier versions of corrected memories no longer push out current matches.
- Memory imports now preserve forgotten records without counting them against the scope quota. Previously, forgotten history could prevent restoring an export, while merging into an existing scope could exceed its quota. Large imports also check for duplicates faster.

## 0.126.3

- Opening a transcript image or document that exceeds the browser's download limit now uses less memory and reports the size limit faster.

## 0.126.2

- The Linux and macOS example configurations for running the Assistant without containers now use GPT-6.2 Sol instead of GPT-5.5. Existing `server.json` files are unchanged.
- New Assistant installations now start with GPT-6.2 Sol as the default model instead of GPT-6.1 Sol. Existing installations keep the `defaultModel` in their `server.json`.

## 0.126.1

- The default Codex/OpenAI model is now GPT-6.2 Sol instead of GPT-6.1 Sol. It is used when no model is chosen, and in place of most retired models on ChatGPT/Codex sign-in. Where available, image generation and web tools lent to other providers' models use it too. Saved GPT-6.1 Sol selections are unchanged, and GPT-6.1 Sol stays in the model picker.

## 0.126.0

- A page watch no longer gets stuck on a change the model keeps failing to judge. After 5 failed attempts it adds an Inbox entry showing what changed and goes back to checking the page. Sign-in problems and usage limits do not count towards the limit.
- Page watches now retry changes after a failed model turn, even after a restart, without repeating alerts for the same error or usage limit. Skipped checks do not reset this suppression. Previously, an unchanged page could cause the watch to miss the change permanently.
- Code maps refresh faster in large workspaces where many files use only relative imports and re-exports.
- Repository maps and module lookups refresh faster after edits in large standalone projects by avoiding a second read of an unchanged index.

## 0.125.1

- Automatic code review work is much less likely to open a second pull request for a problem it already reported in other words. Each run of the **Code review job** now gets a list of what was reported before and what became of it. Before a finding is built, its task is also shown earlier findings and recent open pull requests that change the same files, whoever opened them, and is told to stop with a link when one already makes the change. Before, only identical titles were recognised, and a fix waiting in an open pull request still looked missing. Update the publisher together with the server: with an older one, tasks start without the check of open pull requests.

## 0.125.0

- When automatic improvement work needs a decision from you, it now asks a clear question with up to four proposals, the recommended one first. The question appears in **Inbox** as "Needs your decision" and in **Tasks → Improvement backlog**, where you can pick a proposal or write your own answer and have the item checked again. VS Code development builds that forward feedback can answer from their sidebar too; a relay between them must also allow `POST /api/feedback/decisions` and `POST /api/feedback/answer`. Before, such items were only put on hold with a reason, which was easy to miss.

## 0.124.5

- A dropped connection to GitHub no longer ends a coding task before it starts. The publisher tries a failed download up to three times, unless GitHub refused it. If a task the Assistant started by itself still cannot download the repository, it is resumed after 5 minutes, 30 minutes and 2 hours, and reaches Inbox only if the last try fails. Before, one dropped connection left the task failed until you resumed it, and its report or finding was not picked up again. Dependabot reviews are not resumed this way.

## 0.124.4

- Chat history searches are faster when many long messages match the query.
- Searching workspace history uses less CPU when results include long chats.

## 0.124.3

- A coding task now recovers when its session runner freezes or crashes. The Assistant replaces a runner that has been silent for a minute and does not answer, then sends the lost message again in the same chat, up to three times per run. Before, a frozen runner could hold a task up for many minutes, and each failure used up one of the pull request's three automatic follow-ups. The runner manager's log now also keeps a failed runner's last output, including its tool inputs (with recognised secrets removed) and where it was stuck.

## 0.124.2

- A denied MCP sign-in now expires its OAuth state immediately, so the same callback cannot be reused to finish sign-in.

## 0.124.1

- fix: warn when capped terminal output cannot be saved (#95)

## 0.124.0

- feat(chat): play generated audio directly from tool results

## 0.123.0

- Setting `output_tail: 0` now shows no command output lines instead of returning the entire selection. The total line count is still reported.
- The Assistant can now report problems it has with AgentLink itself. While **Triage and fix feedback automatically** is on, its chats, scheduled jobs and coding tasks have a `send_feedback` tool that adds to the improvement backlog, where each report is checked and fixed like yours. Private-looking text is removed first, reports that may repeat an earlier one are held back, and at most 25 are accepted in 24 hours.
- MCP Manager now asks you to reopen a server editor if the configuration changed while you were editing. Previously, a background refresh could let an older draft overwrite newer settings.

## 0.122.1

- Editing a local MCP server in Guided setup now preserves its command arguments and leaves the Arguments field blank when there are none. Numeric arguments in hand-written configurations open as text. Previously, saving an unrelated change could split multiline arguments, trim spaces or drop empty arguments.
- MCP JSON imports now keep excluded servers and conflict choices across status refreshes. Previously, a refresh could silently select excluded servers again and discard renames. A successful rename no longer shows a duplicate-name error when the saved server appears. After an import finishes, you can change your choices and apply another batch without pasting the JSON again.

## 0.122.0

- Pause and resume the Assistant's automatic work, for example when model usage is running low. In **Tasks → Improvement backlog**, **Pause automatic work** holds new improvement tasks, Dependabot reviews, automatic pull request follow-ups and scheduled runs of the jobs that feed the backlog, until you choose **Resume automatic work**. **Pause and stop running work** also stops what is under way; stopped tasks carry on when you resume. Your chats, other jobs and tasks you start yourself are not affected. Before, you had to turn off each repository setting and job separately.

## 0.121.0

- Automatic improvement work can do much more in a day. In any 24 hours it now starts up to 50 feedback tasks and 50 code review findings (5 each before), 20 feature ideas (3 before) and 20 Dependabot reviews (5 before). The size of a code review change is no longer limited, so a large refactor can open its draft pull request without asking; before, anything over 10 files or 500 lines waited for you. A finding can list up to 30 files (10 before), and the Assistant keeps up to 500 tasks (200 before). Tasks still run one at a time, and merging is still yours.

## 0.120.1

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#75)

## 0.120.0

- feat(mcp): use servers from a project's .mcp.json after approval

## 0.119.0

- Diagrams in chat now use Mermaid 13. Entity relationship tables are readable: every other row used to be pale text on white. Gantt charts now use a fixed layout width, so their dates no longer overlap in a narrow chat, but their text is smaller there. Use **Pop Out** to see them larger. Mermaid 13 no longer includes some less common features by default: `$$` maths and Font Awesome icons in labels show as plain text, complex HTML such as tables in labels is not rendered, and the hand-drawn style and ELK layout fall back to the standard ones.
- MCP servers configured with a `url` and no `type` now connect over HTTP, and an incomplete server entry shows its own error while the other servers still connect. Before, such an entry was treated as a local command, stopped every newly added server from loading, and could fail without a visible message.
- Coding tasks can run a repository's full test suite without running out of temporary space. Each task's commands now keep temporary files in the task's own folder on disk, which is emptied between steps and deleted with the task. Before, they shared a 1 GB in-memory `/tmp`, so large test runs, such as those in Dependabot reviews, could fail with "no space left on device".

## 0.118.0

- New ChatGPT/Codex browser sign-ins now also request the `api.connectors.read` and `api.connectors.invoke` permissions, matching Codex, so features that use ChatGPT's hosted tools can work. Existing sign-ins keep working and do not need to be replaced.

## 0.117.0

- Two new settings for the AgentLink repository in **GitHub**, both off by default. **Build feature ideas automatically** turns ideas from the improvement backlog into draft pull requests, up to three a day; before, every idea waited for your approval. **Review Dependabot pull requests** tries each update, major versions included, and comments with what changed, what to watch out for and whether it would merge it. If an update breaks something it can fix, it opens a separate draft pull request with the update and the fix. Assistant still never approves or merges. Update the publisher together with the server.

## 0.116.0

- Automatic fixes on pull requests now cover every coding task in a repository where you turned them on, including tasks you started yourself. A failed check or a comment from an account you trust continues the task, and Inbox shows that pull request's activity. Before, comments on a pull request from a task you started did nothing, because only improvement backlog tasks were watched. Failed checks and trusted comments added since you turned the setting on may start a fix after you update. The setting in **GitHub** is now called **Fix task pull requests automatically**.
- VS Code development builds now show Assistant’s decisions and pull requests beside forwarded feedback. Reports clear automatically when the pull request merges or closes, even if the task has moved out of Published or is deleted after Assistant records the outcome. Reports filed after a pull request closed stay for review, even when Assistant learns about the closure later. Declined and already covered reports also stay visible. Assistant refreshes the Inbox when closing a pull request clears unread activity.
- Overlapping edits that turn the same job into a watch and a briefing now keep the first edit and reject the second. Previously, saving both could prevent the server from starting again.

## 0.115.0

- Coding tasks no longer stop to ask before running a command in the background, such as installing dependencies in their own clone. When a task the Assistant started by itself asks to change a protected file, the request is refused and the task carries on. Before, either one could wait up to 12 hours for you and hold up every task behind it. Automatic feedback triage now also follows the repository's own `triage` skill when deciding what is worth fixing.

## 0.114.0

- Ask the Assistant to update its pull request or resolve a conflict with the base branch, in a comment or a follow-up, and it now can. The server fetches the latest base before each follow-up on a pull request, and the task merges it without rewriting the branch. Before, it only saw the base from when the task started, so it could reply that there was no conflict.

## 0.113.1

- An interrupted history write no longer hides the first scheduled job run after a restart. The server repairs the missing line break when saving that run, so the repair needs no free disk space at startup.
- Scheduled jobs now keep their original 12-hour approval deadline across repeated server restarts. Previously, a second restart could extend the wait.

## 0.113.0

- **Build code review findings automatically** now covers bugs and performance problems, not only tests and small refactors. A bug has to be reproduced with a failing test first, and a performance gain has to be measured. Up to five findings start a day, one at a time, and open pull requests no longer hold up the next one. Before, bugs and performance findings waited for you, and only one finding started a day. Feature ideas still wait for you, and merging stays yours.

## 0.112.3

- Automatic feedback triage no longer stops while three of its pull requests are open, so it keeps working through reports you have not merged yet. It still runs one task at a time and starts at most five a day. The limits for code review findings are unchanged.

## 0.112.2

- fix(tools): report mistyped output paths instead of asking for approval

## 0.112.1

- Scheduled jobs no longer lose a report the model gives when it closes its turn. If it had already written anything, such as "I'll check the news", only that earlier text was kept, so run summaries were cut short, ideas and code review findings never reached the improvement backlog, a briefing's count of items without a source was wrong, and a watch could tell you about a change it had judged not relevant.

  Coding tasks read closing answers too. A review whose findings came that way was asked for again and could then block the task as unreadable, and answers to a reviewer's suggestions, a feedback conclusion or the task's own summary could be missed.

## 0.112.0

- The improvement backlog can collect from several scheduled jobs instead of one, and from a code review job that reports findings about AgentLink's own code. A new setting, off by default, lets Assistant build findings that ask for tests or a small refactor without asking first. The server checks the size and files of each change before it opens a draft pull request, starts at most one a day and waits while one is open, separately from feedback. Feature ideas, bugs and performance findings still wait for your decision, and merging is always yours. The job you had already selected is kept.

## 0.111.1

- Pressing Stop just as an Ask Agent approval appears no longer causes an unhandled error in the background helper.
- A message sent just as a turn starts now reaches that turn. Before, it could arrive before the session's runner had registered the turn, and then had to wait until the turn finished.

## 0.111.0

- Coding tasks reach a pull request faster and no longer get stuck when the main branch moves on. Before the full checks, a task that has not been pushed yet is moved onto the latest base branch. Before, GitHub could refuse to accept a finished, approved task because a workflow file had changed on the main branch after the task started. A repository can now have quick checks (`quickValidation`) that run before each review, with the full checks run once at the end. The reviewer is also asked to list every blocking problem in its first review. The implementing model now sees the reviewer's suggestions as well as its blocking findings. It fixes the ones worth doing, and the pull request says which were fixed and why the others were not. Before, suggestions were only copied into the pull request. Update the publisher together with the server.

## 0.110.2

- build(deps): bump the minor-and-patch group across 1 directory with 12 updates (#55)

## 0.110.1

- build(deps-dev): bump jsdom from 30.1.3 to 31.3.0 (#48)
- build(deps): bump tar from 7.5.22 to 8.1.8 (#49)
- refactor: remove unused private class members

## 0.110.0

- Feedback sent from a development build to Assistant now includes what happened, the suggested change and the AgentLink version. File paths, addresses and other private-looking words are replaced with `[removed]`, and raw tool inputs and results stay on your machine. Before, one file name in a report was enough to drop its whole description, so automatic triage often saw only the impact line. **Configure Assistant Feedback Forwarding** can also send earlier reports you pick, including ones from other projects, without creating duplicates. In Assistant's improvement backlog you can reopen a decision with a reason, and automatic triage then checks that feedback again. Forwarding now uses a plain HTTP address on your local network instead of HTTPS certificates. Update Assistant before AgentLink: older servers reject the longer reports.
- Assistant can now triage and fix forwarded AgentLink feedback on its own. Turn on **Triage and fix feedback automatically** in the repository's GitHub settings: each report starts a task that checks it against the code, then opens a draft pull request once validation and another model's review pass, or records why no change is needed. It runs one task at a time, starts at most five a day, and waits while three pull requests are open. Off by default, and merging is still yours. Before, you had to record a decision, write an objective and publish each one yourself.

## 0.109.1

- fix(approvals): give Jev the full human history for MCP and network reviews
- fix(approvals): stop sending earlier tool text to Jev in MCP and network reviews
- fix(agent): retry a malformed Meridian tool call once

## 0.109.0

- fix(approvals): default the TypeSafe reviewer to Jev 1.16
- feat(telemetry): record Jev MCP and network first-pass outcomes

## 0.108.0

- A coding task whose check runs out of memory now stops and says so, and **Resume** runs the checks again. Before, it spent its fix rounds asking the model to repair code that was not the problem, and resuming reused the failed result.
- Inbox now tells you when a CI job on an improvement backlog pull request was cancelled or never started, so you can re-run it. Before, only failed jobs appeared.
- Pull requests opened by coding tasks now take their title and description from the commit message, followed by the checks and review. Before, they repeated the task's instructions and the chat's last message, which could be out of date. A title or description you edit on GitHub is no longer overwritten by later updates. Update the publisher together with the server.
- Assistant can reply on its own improvement backlog pull requests. Turn on **Reply on the pull request** for a repository in **GitHub**: when an automatic follow-up ends, it comments with what it pushed, why no change was needed, or that it needs you, and answers an inline review comment in its thread. Update the publisher together with the server.
- Assistant can push and open pull requests as your GitHub App's own bot instead of as you, so you can tell its work apart and approve its pull requests. In **GitHub**, choose **Use its bot** on an existing connection, or **GitHub App bot** for a new one, and pick the app's private key file. Update the publisher together with the server.
- Assistant can fix its own improvement backlog pull requests. Turn it on per repository in **GitHub**: a failed check or a comment from an account you trust continues the original task, and a fix that passes validation and another model's review is pushed to the same pull request. It stops and tells you after three attempts or if the branch changed outside the task, and merging stays manual. Update the publisher together with the server.
- Assistant groups failed GitHub checks and review feedback for published improvement tasks in Inbox. Open the original task chat to request a fix. Checking for updates uses no model tokens, and publishing stays manual.

## 0.107.2

- fix(vscode): support constrained feedback CAs with opt-in standalone Node

## 0.107.1

- fix(vscode): explain feedback retries without exposing sensitive errors

## 0.107.0

- Use **Mark all read** beside **Your chats** to clear unread dots across the current project without opening each chat or clearing Inbox notifications.

## 0.106.0

- Assistant's Tasks panel now has an improvement backlog for filtered feedback and suggestions from a selected scheduled job. Review the evidence, record a decision and explicitly approve one AgentLink coding task per candidate. Publishing stays manual.

## 0.105.0

- Use **Download file** in Assistant's read-only file viewer to save a local copy of a text file. The button appears only when the entire file is shown.
- Fixed a delayed backup check that could still run after Assistant shut down during its first minute.
- Pair another device or manage signed-in devices from Assistant settings without leaving your chat.
- VS Code development builds can opt a trusted local folder into forwarding redacted feedback summaries to the Assistant Inbox. Feedback saves locally first, retries offline submissions and uses a separate submit-only token. Repeated deliveries produce one Inbox entry.
- Ask the Assistant to find earlier conversations and scheduled reports in the same project, read relevant passages and compare findings without merging or changing the original chats.

## 0.104.0

- The Jobs editor now shows whether a scheduled prompt continues in the job’s chat or starts a new chat each run.
- Assistant now saves chats separately, so a project's accumulated history no longer stops new scheduled jobs. The size limit applies to each chat. Low disk space can still pause scheduled runs. Back up before upgrading: the first access migrates existing chats and approvals, and rolling back requires the pre-upgrade data.
- Scheduled jobs now keep their updates and your follow-ups in one chat per job, including existing schedules. Ask the Assistant to start a fresh chat on every run if you prefer. Page watches and briefings still use separate chats.

## 0.103.1

- fix(terminal): open full URLs across wrapped rows

## 0.103.0

- Set `sessionStateMaxMiB` in `server.json` to give each project's session history more room. The Inbox warns at 75% and scheduled runs skip at 90% to leave room for active chats. Set `sessionCapacityGuard` to `false` to disable warnings and skips.

## 0.102.1

- Session storage limits now retain their specific error codes instead of appearing as a revision conflict when saving a turn or a generic failure when starting a scheduled job.

## 0.102.0

- Collapse the browser chat composer without losing your draft. On narrow screens, tapping the main area closes the sidebar. The gateway also transfers less data and saves only changed Ask Agent sessions.

## 0.101.1

- When the Codex `web_fetch` reader reports a query-string or API URL as not accessible, the error now explains that this reader serves previously crawled pages rather than fetching live, and points straight to an MCP page reader. Previously the generic message left agents retrying or re-encoding the URL.
- `web_fetch` again passes URLs to the Codex page reader as written. The percent-encoding added in 1.129.0 did not fix the `not_accessible` failures on query-string API URLs. The reader only serves pages it has already crawled, so for those URLs use an MCP page reader.

## 0.101.0

- **Breaking:** The Assistant server now requires Node.js 24.11 or newer. The container images moved to Node 24 bases automatically; if you run `agentlink-server.js` directly under systemd or launchd, upgrade the host's Node before updating.

## 0.100.0

- build(deps): bump @agentclientprotocol/sdk from 1.8.0 to 2.15.0 (#32)
- feat(web): use more of the Codex web search API

## 0.99.2

- build(deps-dev): bump node-pty from 1.2.0-beta.15 to 1.2.0-beta.19 (#31)

## 0.99.1

- build(deps-dev): bump electron from 44.7.0 to 45.6.0 (#33)

## 0.99.0

- `web_fetch` now percent-encodes characters such as `[`, `]`, `{` and `}` in a URL's path, query and fragment before opening it. Previously URLs like `?game_versions=["26.3"]` failed as not accessible with the Codex page reader.

## 0.98.0

- feat(hooks): add Notification lifecycle hook for attention events
- feat(hooks): pass a focus-session open_url to Notification hooks

## 0.97.1

- build(deps): apply the minor-and-patch group (dependabot #45)
- fix(ask-agent): clear the composer after a new chat's first message

## 0.97.0

- Speed up browser gateway startup and page loads by starting mDNS advertisement after the helper server is ready, avoiding full transcript serialization during `/api/instance-status` polling, and returning workspace tab summaries directly in the instance list instead of fetching every window's full snapshot on each poll.

## 0.96.0

- feat(background): route reviews at the foreground model's tier

## 0.95.0

- feat(mcp): load workspace-approved server skills on demand

## 0.94.0

- feat(vscode): import portable MCP servers and compare checkpoints in Timeline

## 0.93.2

- The shared MCP client now lets hosts skip OAuth setup for servers that support direct connections but not OAuth. Existing hosts keep their default behavior.

## 0.93.1

- fix(review): make GitHub review decisions explicit in slash command briefs

## 0.93.0

- Global AgentLink instructions can now live in `~/.agentlink/AGENTS.md`, the standard filename. It takes priority over `~/.agentlink/CLAUDE.md`, which is still read when `AGENTS.md` is missing or empty, so existing setups keep working. Approved global instruction proposals edit whichever of the two is loaded and create `~/.agentlink/AGENTS.md` when neither exists. Previously AgentLink read and wrote only `~/.agentlink/CLAUDE.md`.

## 0.92.0

- New scheduled fleet workflows can wake the creating chat with each result so the agent can follow up or stop recurring checks. Where fleet scheduling is available, set `wakeOnResult: false` to keep runs unattended.

## 0.91.0

- feat: support sandboxed local tests without a public network grant
- fix: preserve binding-only restrictions in retry guidance and trim tool context
- fix: retain protected-tree recovery guidance within the tool budget

## 0.90.1

- fix: deduplicate MCP saves, allow Node test discovery and explain Xcode macro failures

## 0.90.0

- `execute_command` now warns about shell syntax that conflicts with inline files before the agent runs a command and shows how to pass files to an inline script instead.

## 0.89.0

- Ask Agent now clears sent text and attachments when the live transcript or queue confirms delivery, even if the send response stalls.

## 0.88.1

- fix(tools): preflight fast-forward merges and report unavailable MCP servers

## 0.88.0

- GPT-6.3 Astra replaces GPT-6.2 Astra in the first-party model list and takes over saved GPT-6.2 Astra selections. GPT-6.2 Sol remains available. Since GPT-6.3 Astra does not support Ultrafast, sessions with that speed selected run at Standard.

## 0.87.0

- GPT-6.3 Astra is available through ChatGPT/Codex sign-in and OpenAI API keys, with Fast mode where eligible. AgentLink prefers it for deep-reasoning Codex tasks. Your default model and saved selections stay the same.

## 0.86.0

- feat(mcp): let servers opt into extra modes via mcp.json modes

## 0.85.0

- The agent no longer makes you wait behind a wait. When it is waiting on CI, PR checks, deploys or reviewers, it now runs the poll in the background and checks back later, instead of sitting in a long foreground sleep or watch loop. A new, independent request you send mid-task is started straight away, and substantial independent work can go to a background agent. Previously the agent would usually finish the wait before looking at your new request.

## 0.84.0

- feat(indexer): show index disk usage in the sidebar and slim other workspaces' indexes

## 0.83.0

- feat(indexer): skip linguist-generated files in the code index

## 0.82.4

- More context-window rejections now trigger the automatic condense-and-retry instead of failing the turn. AgentLink now recognises llama.cpp ("exceeds the available context size"), LM Studio ("greater than the context length") and Gemini OpenAI-compatible ("exceeds the maximum number of tokens") errors, the `context_length_exceeded` error code, and these messages in any letter case. Before, those errors ended the turn even though condensing could have fixed them. Rate-limit and `max_tokens` output-limit errors are unaffected.

## 0.82.3

- fix(background): reject steering for ACP background agents

## 0.82.2

- Editing the body of a skill no longer changes the system prompt of open chats, so their prompt cache survives the edit. Before, each skill entry in the prompt included a hash of the whole `SKILL.md` and its exact length, so any edit (even whitespace) changed the prompt. The hash is no longer shown to the model (AgentLink still checks it when the skill is loaded), and the `deferred-chars` size hint is rounded to the nearest 1,000 characters. Changing a skill's name, description, `allowed-tools` or `invocation` still updates the prompt.
- Context condensing now sends the conversation to the summarising model as one quoted, labelled transcript instead of replaying it as real chat turns. Before, tool output reached the summariser as if the user had said it, so text planted in a file or web page could pose as a user instruction while the checkpoint was being written.

## 0.82.1

- Context condensing now produces a checkpoint with fixed sections (objective, user directives, important details, work state, next steps and relevant files) and frames it as historical context that later messages override. Re-condensing merges the previous checkpoint with an explicit rule so unfinished work isn't silently dropped. Before, a "User Corrections" section written by the summarising model was copied into a standing system reminder, so text planted in a tool result could survive a condense as a permanent instruction.
