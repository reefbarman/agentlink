import {
  TRIAGE_STARTED,
  FINDING_STARTED,
  type ImprovementBacklog,
} from "./improvementBacklog.js";
import type { InboxStore } from "./inboxStore.js";
import type { TaskStore } from "./taskStore.js";

type Candidate = ReturnType<
  ImprovementBacklog["snapshot"]
>["candidates"][number];
type Outcome = ReturnType<InboxStore["pullOutcome"]>;

export function feedbackState(
  latest: Candidate["decisions"][number] | undefined,
  pull?: { url: string; outcome: Outcome },
) {
  if (!latest || latest.decision === "reopen") return "waiting";
  if (pull) return pull.outcome ?? "pull_request";
  switch (latest.decision) {
    case "decline":
      return "declined";
    case "covered":
      return "covered";
    case "build":
      return "working";
    case "investigate":
      // Automatic triage reserves a task with a provisional investigate decision.
      return latest.reason === TRIAGE_STARTED ||
        latest.reason === FINDING_STARTED
        ? "working"
        : "on_hold";
    case "defer":
      return "on_hold";
  }
}

export function feedbackStatuses(
  ids: string[],
  candidates: Candidate[],
  tasks: Pick<TaskStore, "get">,
  inbox: Pick<InboxStore, "pullOutcome">,
) {
  const wanted = new Set(ids);
  const matches = new Map<string, Candidate>();
  for (const candidate of candidates) {
    for (const item of candidate.evidence) {
      if (item.kind === "feedback" && wanted.has(item.id))
        matches.set(item.id, candidate);
    }
  }
  return [...wanted].flatMap((id) => {
    const candidate = matches.get(id);
    if (!candidate) return [];
    const latest = candidate.decisions.at(-1);
    const task =
      candidate.taskId && latest?.decision !== "reopen"
        ? tasks.get(candidate.taskId)
        : undefined;
    const pull = task?.pullRequest
      ? {
          url: task.pullRequest.url,
          outcome: task.publishedCommit
            ? inbox.pullOutcome(
                task.id,
                task.pullRequest.number,
                task.publishedCommit,
              )
            : undefined,
        }
      : undefined;
    return [
      {
        id,
        state: feedbackState(latest, pull),
        ...(pull && { pullRequestUrl: pull.url }),
        ...(latest?.reason && { reason: latest.reason.slice(0, 300) }),
      },
    ];
  });
}
