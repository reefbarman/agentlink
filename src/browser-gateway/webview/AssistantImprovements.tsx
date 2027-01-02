import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { Dialog, errorText, requestJson } from "./AssistantProjects";

const API = "/api/improvements";
const DECISIONS = {
  build: "Build",
  defer: "Defer",
  decline: "Decline",
  investigate: "Investigate",
  covered: "Already covered",
} as const;
const REASON_LIMIT = 1_000;
const OBJECTIVE_LIMIT = 2_000;

type Decision = keyof typeof DECISIONS;
/** Recorded by the server, never chosen here. */
const RECORDED = { reopen: "Reopened", hold: "Held" } as const;
const decisionLabel = (decision: Decision | keyof typeof RECORDED) =>
  ({ ...DECISIONS, ...RECORDED })[decision];
type Evidence =
  | {
      kind: "feedback";
      id: string;
      tool: string;
      category: string;
      summary: string;
      detail?: string;
      suggestion?: string;
      version?: string;
      /** Sent by the Assistant itself. */
      source?: { taskId?: string };
      at: number;
    }
  | {
      kind: "feature";
      jobId: string;
      runId: string;
      title: string;
      detail: string;
      url?: string;
      at: number;
    }
  | {
      kind: "finding";
      type: "test" | "refactor" | "bug" | "performance";
      jobId: string;
      runId: string;
      title: string;
      detail: string;
      files: string[];
      impact?: "high" | "low";
      large?: boolean;
      at: number;
    };
type Candidate = {
  id: string;
  title: string;
  evidence: Evidence[];
  decisions: {
    decision: Decision | keyof typeof RECORDED;
    reason: string;
    /** What automatic work asks the owner, and its proposals, best first. */
    question?: string;
    options?: string[];
    at: number;
  }[];
  taskId?: string;
  taskMissing?: boolean;
  canReopen?: boolean;
  /** Automatic work left the decision to the owner. */
  needsAnswer?: boolean;
  /** Automatic work does it along with related work. */
  held?: boolean;
  objective?: string;
};
type Backlog = {
  candidates: Candidate[];
  jobs: { id: string; name: string }[];
  jobIds: string[];
  reviewJobId?: string;
  pausedAt?: number;
  running?: number;
  tasksEnabled: boolean;
  full?: boolean;
};
type Mutate = (action: () => Promise<unknown>) => Promise<boolean>;

export function ImprovementsPanel({
  onClose,
  onBack,
  openTask,
}: {
  onClose: () => void;
  onBack: () => void;
  openTask: (taskId: string) => void;
}) {
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [pending, setPending] = useState<"refresh" | "save" | null>("refresh");
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(
    async (action?: () => Promise<unknown>, signal?: AbortSignal) => {
      if (running.current) return false;
      running.current = true;
      setPending(action ? "save" : "refresh");
      setError(null);
      let saved = false;
      try {
        if (action) {
          await action();
          saved = true;
        }
        const next = await requestJson<Backlog>(API, { signal });
        if (!signal?.aborted) setBacklog(next);
      } catch (caught) {
        if (!signal?.aborted) {
          setError(
            saved
              ? `Saved, but the backlog could not be refreshed. ${errorText(caught)}`
              : errorText(caught),
          );
        }
      } finally {
        running.current = false;
        if (!signal?.aborted) setPending(null);
      }
      return saved;
    },
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    void run(undefined, controller.signal);
    return () => controller.abort();
  }, [run]);

  // After an error we do not know whether the displayed decision is still
  // current. Keep evidence visible, but require a successful refresh to write.
  const disabled = pending !== null || error !== null;
  return (
    <Dialog
      title="Improvement backlog"
      onClose={onClose}
      busy={pending === "save"}
      wide
      actions={
        <>
          <button
            type="button"
            class="assistant-panel-action"
            disabled={pending === "save"}
            onClick={onBack}
          >
            <i class="codicon codicon-arrow-left" aria-hidden="true" /> All
            tasks
          </button>
          <button
            type="button"
            class="assistant-panel-action"
            disabled={pending !== null}
            onClick={() => void run()}
          >
            Refresh
          </button>
        </>
      }
    >
      <p class="assistant-panel-description">
        Review feedback, feature ideas and code review findings. Recording a
        decision does not start or publish a coding task.
      </p>
      {error && (
        <p class="assistant-project-error" role="alert">
          {error} Refresh the backlog to continue.
        </p>
      )}
      {pending && (
        <p class="assistant-project-hint" role="status">
          {pending === "save" ? "Saving…" : "Refreshing backlog…"}
        </p>
      )}
      {backlog && (
        <>
          <AutomaticWork backlog={backlog} disabled={disabled} mutate={run} />
          <JobSources
            key={[backlog.reviewJobId, ...backlog.jobIds].join()}
            backlog={backlog}
            disabled={disabled}
            mutate={run}
          />
          {backlog.full && (
            <p role="alert">
              The backlog reached its storage limit. New evidence may be
              missing. Check Inbox for feedback and Jobs for other reports.
            </p>
          )}
          {!backlog.tasksEnabled && (
            <p class="assistant-project-hint">
              Coding tasks are disabled. You can still record decisions.
            </p>
          )}
          {backlog.candidates.length === 0 ? (
            <p class="assistant-project-hint">No improvements to review yet.</p>
          ) : (
            <ul class="assistant-job-list">
              {backlog.candidates.map((candidate) => (
                <li class="assistant-job" key={candidate.id}>
                  <CandidateDetail
                    candidate={candidate}
                    tasksEnabled={backlog.tasksEnabled}
                    disabled={disabled}
                    saving={pending === "save"}
                    mutate={run}
                    openTask={openTask}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Dialog>
  );
}

function AutomaticWork({
  backlog: { pausedAt, running = 0 },
  disabled,
  mutate,
}: {
  backlog: Backlog;
  disabled: boolean;
  mutate: Mutate;
}) {
  const paused = pausedAt !== undefined;
  const set = (body: { paused: boolean; stopRunning?: true }) =>
    void mutate(() => requestJson(`${API}/pause`, { method: "PUT", body }));
  return (
    <section>
      <h3>Automatic work</h3>
      <p class="assistant-project-hint">
        {paused
          ? `Paused since ${formatWhen(pausedAt)}. Nothing new starts until you resume.`
          : "Pausing holds improvement tasks, Dependabot reviews, pull request follow-ups and scheduled runs of the jobs selected below. Your chats, other jobs and tasks you start carry on."}
        {running > 0 && ` ${running} running now.`}
      </p>
      <div>
        <button
          type="button"
          class="assistant-panel-action"
          disabled={disabled}
          onClick={() => set({ paused: !paused })}
        >
          {paused ? "Resume automatic work" : "Pause automatic work"}
        </button>{" "}
        {running > 0 && (
          <button
            type="button"
            class="assistant-panel-action"
            disabled={disabled}
            title="Stopped tasks carry on when you resume. Stopped job runs wait for their next scheduled time."
            onClick={() => set({ paused: true, stopRunning: true })}
          >
            {paused ? "Stop running work" : "Pause and stop running work"}
          </button>
        )}
      </div>
    </section>
  );
}

function JobSources({
  backlog,
  disabled,
  mutate,
}: {
  backlog: Backlog;
  disabled: boolean;
  mutate: Mutate;
}) {
  const [jobIds, setJobIds] = useState(backlog.jobIds);
  const [reviewJobId, setReviewJobId] = useState(backlog.reviewJobId ?? "");
  // A deleted job can no longer report, and saving drops it.
  const exists = (id: string) => backlog.jobs.some((job) => job.id === id);
  const ideas = jobIds.filter(exists);
  const review = exists(reviewJobId) ? reviewJobId : null;
  // Only what changed here: another tab may have saved the other choice.
  const next = {
    ...([...ideas].sort().join() === [...backlog.jobIds].sort().join()
      ? {}
      : { jobIds: ideas }),
    ...(review === (backlog.reviewJobId ?? null)
      ? {}
      : { reviewJobId: review }),
  };
  const canSave = !disabled && Object.keys(next).length > 0;
  return (
    <form
      class="assistant-project-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) {
          void mutate(() =>
            requestJson(`${API}/source`, { method: "PUT", body: next }),
          );
        }
      }}
    >
      <fieldset>
        <legend>Jobs that suggest ideas</legend>
        {backlog.jobs.length === 0 && (
          <p class="assistant-project-hint">No jobs yet. Add one in Jobs.</p>
        )}
        {backlog.jobs.map((job) => (
          <label class="assistant-project-choice" key={job.id}>
            <input
              type="checkbox"
              checked={jobIds.includes(job.id)}
              disabled={disabled}
              onChange={(event) =>
                setJobIds(
                  event.currentTarget.checked
                    ? [...jobIds, job.id]
                    : jobIds.filter((id) => id !== job.id),
                )
              }
            />
            <span>{job.name}</span>
          </label>
        ))}
      </fieldset>
      <p class="assistant-project-hint">
        Ideas always wait for your decision. Include lines like this in the job
        output:{" "}
        <code class="assistant-task-text">
          {'AGENTLINK_IDEA: {"title":"...","detail":"...","url":"https://..."}'}
        </code>
        . Use up to 500 characters for the title and 2,000 for the detail. The
        optional URL must be HTTPS and at most 1,000 characters.
      </p>
      <label>
        <span>Code review job</span>
        <select
          value={exists(reviewJobId) ? reviewJobId : ""}
          disabled={disabled}
          onChange={(event) => setReviewJobId(event.currentTarget.value)}
        >
          <option value="">No job</option>
          {backlog.jobs.map((job) => (
            <option key={job.id} value={job.id}>
              {job.name}
            </option>
          ))}
        </select>
        <small>
          Only this job can add code review findings, with lines like{" "}
          <code class="assistant-task-text">
            {
              'AGENTLINK_FINDING: {"type":"test","title":"...","detail":"...","files":["src/..."],"impact":"high"}'
            }
          </code>
          . The type is test, refactor, bug or performance. They are built
          without asking only if you allow it for the repository in GitHub.
          Small ones are then held for related work: everything except bugs, and
          tests and performance problems with high impact. Add{" "}
          <code class="assistant-task-text">"large":true</code> to a refactor of
          a whole area to be asked about a plan first.
        </small>
      </label>
      <div>
        <button
          type="submit"
          class="assistant-panel-action"
          disabled={!canSave}
        >
          Save jobs
        </button>
      </div>
    </form>
  );
}

function CandidateDetail({
  candidate,
  tasksEnabled,
  disabled,
  saving,
  mutate,
  openTask,
}: {
  candidate: Candidate;
  tasksEnabled: boolean;
  disabled: boolean;
  saving: boolean;
  mutate: Mutate;
  openTask: (taskId: string) => void;
}) {
  const [decision, setDecision] = useState<Decision | "">("");
  const [reason, setReason] = useState("");
  const [objective, setObjective] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  // The server appends decisions and checks the last one for approval.
  const history = [...candidate.decisions].reverse();
  const latest = history[0];
  const canRecord = !disabled && decision && validDraft(reason, REASON_LIMIT);
  const canReopen = !disabled && validDraft(reopenReason, REASON_LIMIT);
  const { taskId, taskMissing } = candidate;
  const showApproval =
    tasksEnabled && latest?.decision === "build" && !taskId && !taskMissing;
  const canApprove =
    !disabled && showApproval && validDraft(objective, OBJECTIVE_LIMIT);
  const post = (operation: "decision" | "approve" | "reopen", body: unknown) =>
    requestJson(`${API}/${encodeURIComponent(candidate.id)}/${operation}`, {
      method: "POST",
      body,
    });

  return (
    <details class="assistant-improvement">
      <summary>
        <strong>{candidate.title}</strong>{" "}
        <span class="assistant-job-meta">
          {candidate.needsAnswer
            ? "Needs your decision"
            : candidate.held
              ? "Held for related work"
              : latest
                ? decisionLabel(latest.decision)
                : "Needs a decision"}
          {taskMissing ? " · Task missing" : taskId ? " · Task approved" : ""}
        </span>
      </summary>
      <div class="assistant-improvement-detail">
        <section>
          <h3>Evidence</h3>
          {candidate.evidence.length === 0 ? (
            <p class="assistant-project-hint">No evidence yet.</p>
          ) : (
            <ul class="assistant-task-events">
              {candidate.evidence.map((item, index) => (
                <li key={index}>
                  <span class="assistant-job-meta">
                    {item.kind === "feedback"
                      ? `Feedback · ${item.tool} · ${item.category}${item.version ? ` · ${item.version}` : ""}${item.source ? ` · From the Assistant${item.source.taskId ? ` (task ${item.source.taskId})` : ""}` : ""}`
                      : item.kind === "finding"
                        ? `Code review · ${item.large ? "larger " : ""}${item.type}${item.impact ? ` · ${item.impact} impact` : ""} · Run ${item.runId}`
                        : `Feature watch · Run ${item.runId}`}{" "}
                    · {formatWhen(item.at)}
                  </span>
                  {item.kind !== "feedback" && <strong>{item.title}</strong>}
                  <p class="assistant-task-text">
                    {item.kind === "feedback" ? item.summary : item.detail}
                  </p>
                  {item.kind === "feedback" && item.detail && (
                    <p class="assistant-task-text">
                      <strong>What happened:</strong> {item.detail}
                    </p>
                  )}
                  {item.kind === "feedback" && item.suggestion && (
                    <p class="assistant-task-text">
                      <strong>Suggested change:</strong> {item.suggestion}
                    </p>
                  )}
                  {item.kind === "finding" && (
                    <p class="assistant-task-text assistant-job-meta">
                      {item.files.join(", ")}
                    </p>
                  )}
                  {item.kind === "feature" && item.url && (
                    <p class="assistant-task-text assistant-job-meta">
                      {item.url}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h3>Decision history</h3>
          {history.length === 0 ? (
            <p class="assistant-project-hint">No decisions recorded.</p>
          ) : (
            <ol class="assistant-task-events">
              {history.map((entry, index) => (
                <li key={index}>
                  <strong>{decisionLabel(entry.decision)}</strong>
                  <span class="assistant-job-meta">{formatWhen(entry.at)}</span>
                  <p class="assistant-task-text">{entry.reason}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
        {candidate.canReopen && (
          <form
            class="assistant-project-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canReopen) return;
              if (
                await mutate(() =>
                  post("reopen", { reason: reopenReason.trim() }),
                )
              )
                setReopenReason("");
            }}
          >
            {candidate.needsAnswer && latest?.question && (
              <p class="assistant-task-text">
                <strong>{latest.question}</strong>
              </p>
            )}
            {candidate.needsAnswer && latest?.options && (
              <fieldset>
                <legend>Proposals</legend>
                {latest.options.map((option, index) => (
                  <label class="assistant-project-choice" key={index}>
                    <input
                      type="radio"
                      name={`answer-${candidate.id}`}
                      checked={reopenReason === option}
                      disabled={disabled}
                      onChange={() => setReopenReason(option)}
                    />
                    <span>
                      {option}
                      {index === 0 && " (recommended)"}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <label>
              <span>
                {candidate.needsAnswer ? "Your answer" : "Why reopen this?"}
              </span>
              <textarea
                rows={2}
                value={reopenReason}
                disabled={disabled}
                required
                maxLength={REASON_LIMIT}
                onInput={(event) => setReopenReason(event.currentTarget.value)}
              />
              <small>
                It needs a decision again, and any earlier task is unlinked and
                cannot be resumed. If automatic work is on for this kind of
                item, it is checked again with your reason.
              </small>
            </label>
            <div>
              <button
                type="submit"
                class="assistant-panel-action"
                disabled={!canReopen}
              >
                {candidate.needsAnswer ? "Send answer" : "Reopen"}
              </button>
            </div>
          </form>
        )}
        <form
          class="assistant-project-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canRecord) return;
            if (
              await mutate(() =>
                post("decision", { decision, reason: reason.trim() }),
              )
            ) {
              setDecision("");
              setReason("");
              setObjective("");
            }
          }}
        >
          <label>
            <span>Decision</span>
            <select
              value={decision}
              disabled={disabled}
              required
              onChange={(event) =>
                setDecision(event.currentTarget.value as Decision | "")
              }
            >
              <option value="">Choose a decision</option>
              {Object.entries(DECISIONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Reason</span>
            <textarea
              rows={2}
              value={reason}
              disabled={disabled}
              required
              maxLength={REASON_LIMIT}
              onInput={(event) => setReason(event.currentTarget.value)}
            />
          </label>
          <div>
            <button
              type="submit"
              class="assistant-panel-action"
              disabled={!canRecord}
            >
              Record decision
            </button>
          </div>
        </form>
        {taskId || taskMissing ? (
          <section>
            <h3>Approved task</h3>
            {candidate.objective && (
              <p class="assistant-task-text">{candidate.objective}</p>
            )}
            {taskMissing ? (
              <p class="assistant-task-text">
                The task ID{taskId ? ` ${taskId}` : ""} is reserved, but the
                task is missing. It may have been deleted or its creation was
                interrupted. Approval will not recreate it.
              </p>
            ) : taskId ? (
              <button
                type="button"
                class="assistant-panel-action"
                disabled={saving}
                onClick={() => openTask(taskId)}
              >
                Open task
              </button>
            ) : null}
          </section>
        ) : showApproval ? (
          <form
            class="assistant-project-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canApprove) return;
              if (
                await mutate(() =>
                  post("approve", {
                    approved: true,
                    objective: objective.trim(),
                  }),
                )
              ) {
                setObjective("");
              }
            }}
          >
            <label>
              <span>Task objective</span>
              <textarea
                rows={3}
                value={objective}
                disabled={disabled}
                required
                maxLength={OBJECTIVE_LIMIT}
                onInput={(event) => setObjective(event.currentTarget.value)}
              />
              <small>
                Write the task in your own words. Approval starts a coding task
                from the default branch of
                https://github.com/reefbarman/agentlink. It does not publish
                changes.
              </small>
            </label>
            <div>
              <button
                type="submit"
                class="assistant-panel-action primary"
                disabled={!canApprove}
              >
                Approve coding task
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </details>
  );
}

function validDraft(value: string, limit: number) {
  const length = value.trim().length;
  return length > 0 && length <= limit;
}

function formatWhen(at: number) {
  return new Date(at).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
