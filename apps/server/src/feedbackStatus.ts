import {
  TRIAGE_STARTED,
  FINDING_STARTED,
  IDEA_STARTED,
  type ImprovementBacklog,
} from "./improvementBacklog.js";
import { isOverTask, type TaskStore } from "./taskStore.js";

type Candidate = ReturnType<
  ImprovementBacklog["snapshot"]
>["candidates"][number];
type Outcome = NonNullable<Candidate["finishedPull"]>["outcome"];

export function feedbackState(
  latest: Candidate["decisions"][number] | undefined,
  pull?: { url: string; outcome: Outcome | undefined },
  stopped = false,
) {
  if (!latest || latest.decision === "reopen") return "waiting";
  if (pull) return pull.outcome ?? "pull_request";
  switch (latest.decision) {
    case "decline":
      return "declined";
    case "covered":
      return "covered";
    case "build":
      return stopped ? "on_hold" : "working";
    case "investigate":
      // Automatic triage reserves a task with a provisional investigate decision.
      return !stopped &&
        [TRIAGE_STARTED, FINDING_STARTED, IDEA_STARTED].includes(latest.reason)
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
) {
  const wanted = new Set(ids);
  const matches = new Map<string, { candidate: Candidate; index: number }>();
  for (const candidate of candidates) {
    for (const [index, item] of candidate.evidence.entries()) {
      if (item.kind === "feedback" && wanted.has(item.id))
        matches.set(item.id, { candidate, index });
    }
  }
  return [...wanted].flatMap((id) => {
    const match = matches.get(id);
    if (!match) return [];
    const { candidate, index } = match;

    const latest = candidate.decisions.at(-1);
    const task =
      candidate.taskId && latest?.decision !== "reopen"
        ? tasks.get(candidate.taskId)
        : undefined;
    // A continued task can publish a different pull after the first one closed.
    const current = task?.pullRequest;
    const finished =
      latest?.decision === "reopen" ||
      (current && current.url !== candidate.finishedPull?.url)
        ? undefined
        : candidate.finishedPull;
    const pull =
      finished ??
      (current ? { url: current.url, outcome: undefined } : undefined);
    if (
      finished &&
      (index >= finished.evidenceCount ||
        (finished.closedAt !== undefined &&
          candidate.evidence[index]!.at > finished.closedAt))
    )
      return [{ id, state: "waiting" as const }];
    const stopped =
      candidate.taskId !== undefined &&
      (!task || isOverTask(task) || task.state === "interrupted");
    return [
      {
        id,
        state: feedbackState(latest, pull, stopped),
        ...(pull && { pullRequestUrl: pull.url }),
        ...(latest?.reason && { reason: latest.reason.slice(0, 300) }),
      },
    ];
  });
}
