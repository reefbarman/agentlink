import type { IncomingMessage, ServerResponse } from "node:http";
import type { AssistantServerAuth } from "./assistantServer.js";
import type { FactoryPause } from "./factoryPause.js";
import { HttpError, readJsonBody, sendJson } from "./httpJson.js";
import {
  decisions,
  isUndecided,
  type ImprovementBacklog,
} from "./improvementBacklog.js";
import { IMPROVEMENT_REPOSITORY } from "./improvementTriage.js";
import type { JobStore } from "./jobStore.js";
import type { TaskAudit } from "./taskAudit.js";
import type { TaskRunner } from "./taskRunner.js";
import { isOverTask, parseTaskRequest, type TaskStore } from "./taskStore.js";

const ROOT = "/api/improvements";

/** Trimmed, or undefined unless it is 1 to 1,000 characters. */
function parseReason(reason: unknown): string | undefined {
  return typeof reason === "string" && reason.length <= 1000
    ? reason.trim() || undefined
    : undefined;
}

export function createImprovementRoutes(options: {
  backlog: ImprovementBacklog;
  jobs: Pick<JobStore, "list">;
  tasks: Pick<TaskStore, "get">;
  runner: Pick<TaskRunner, "create" | "retire"> | undefined;
  audit: Pick<TaskAudit, "request">;
  isOwner: (auth: AssistantServerAuth) => boolean;
  factory: Pick<FactoryPause, "running" | "set">;
  /** A candidate went back to being undecided. */
  onReopened?: () => void;
}) {
  const { backlog, runner } = options;
  /**
   * One that could still publish, or did, has to be deleted before its
   * candidate gets another. Any other is retired when that happens.
   */
  const releasable = (taskId: string) => {
    const task = options.tasks.get(taskId);
    return !task || (!!runner && isOverTask(task));
  };
  const jobs = () => options.jobs.list().map(({ id, name }) => ({ id, name }));
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    auth: AssistantServerAuth,
  ) => {
    const path = new URL(request.url ?? "/", "https://server.invalid").pathname;
    if (path !== ROOT && !path.startsWith(`${ROOT}/`)) return false;
    if (!options.isOwner(auth))
      throw new HttpError(403, "improvements_forbidden");
    if (path === ROOT) {
      if (request.method !== "GET")
        throw new HttpError(405, "method_not_allowed");
      const { jobIds, reviewJobId, pausedAt, candidates } = backlog.snapshot();
      sendJson(response, 200, {
        jobIds,
        reviewJobId,
        pausedAt,
        running: options.factory.running(),
        jobs: jobs(),
        tasksEnabled: !!runner,
        full: backlog.isFull(),
        candidates: candidates
          .map((c) => ({
            ...c,
            ...(c.taskId && !options.tasks.get(c.taskId)
              ? { taskMissing: true }
              : {}),
            ...(!isUndecided(c) && (!c.taskId || releasable(c.taskId))
              ? { canReopen: true }
              : {}),
          }))
          .reverse(),
      });
      return true;
    }
    const source = path === `${ROOT}/source`;
    const pause = path === `${ROOT}/pause`;
    const match =
      /^\/api\/improvements\/([a-f0-9-]{36})\/(decision|approve|reopen)$/u.exec(
        path,
      );
    if (!source && !pause && !match) throw new HttpError(404, "not_found");
    if (request.method !== (source || pause ? "PUT" : "POST"))
      throw new HttpError(405, "method_not_allowed");
    const body = await readJsonBody(request, 16384, auth.signal);
    const requireOwner = async () => {
      if (!(await auth.revalidate()).valid || !options.isOwner(auth))
        throw new HttpError(401, "authentication_required");
    };
    await requireOwner();
    const fields = Object.keys(body).length;
    if (source) {
      const { jobIds, reviewJobId } = body;
      const known = jobs();
      const isJob = (id: unknown): id is string =>
        known.some((job) => job.id === id);
      if (
        fields === 0 ||
        Object.keys(body).some(
          (key) => key !== "jobIds" && key !== "reviewJobId",
        ) ||
        (jobIds !== undefined &&
          (!Array.isArray(jobIds) || !jobIds.every(isJob))) ||
        (reviewJobId !== undefined &&
          reviewJobId !== null &&
          !isJob(reviewJobId))
      )
        throw new HttpError(400, "invalid_improvement_source");
      await backlog.select({ jobIds, reviewJobId });
    } else if (pause) {
      const { paused, stopRunning } = body;
      if (
        typeof paused !== "boolean" ||
        (stopRunning !== undefined &&
          (typeof stopRunning !== "boolean" || !paused)) ||
        fields !== (stopRunning === undefined ? 1 : 2)
      )
        throw new HttpError(400, "invalid_improvement_pause");
      await options.factory.set({
        paused,
        ...(stopRunning ? { stopRunning } : {}),
      });
    } else if (match?.[2] === "decision") {
      const decision = decisions.find((d) => d === body.decision);
      const reason = parseReason(body.reason);
      if (fields !== 2 || !decision || !reason)
        throw new HttpError(400, "invalid_improvement_decision");
      await backlog.decide(match[1]!, { decision, reason, at: Date.now() });
    } else if (match?.[2] === "reopen") {
      const reason = parseReason(body.reason);
      if (fields !== 1 || !reason)
        throw new HttpError(400, "invalid_improvement_reopen");
      await backlog.reopen(
        match[1]!,
        reason,
        Date.now(),
        async (taskId) =>
          releasable(taskId) && (!runner || (await runner.retire(taskId))),
      );
      options.onReopened?.();
    } else {
      if (!runner) throw new HttpError(409, "tasks_disabled");
      if (
        fields !== 2 ||
        body.approved !== true ||
        typeof body.objective !== "string" ||
        body.objective.length > 2000
      )
        throw new HttpError(400, "invalid_improvement_approval");
      // Evidence is untrusted. Never use it as instructions, a repository or a permission.
      const task = parseTaskRequest({
        repository: IMPROVEMENT_REPOSITORY,
        objective: body.objective,
      });
      const candidateId = match![1]!;
      const taskId = await backlog.approve(
        candidateId,
        task.objective,
        async (improvementTaskId) => {
          await requireOwner();
          await runner.create(task, { improvementTaskId });
          await options.audit
            .request(
              improvementTaskId,
              "create",
              { kind: "owner", device: auth.session.deviceLabel },
              Date.now(),
              { candidateId },
            )
            .catch(() => undefined);
        },
      );
      sendJson(response, 200, { taskId });
      return true;
    }
    sendJson(response, 200, { ok: true });
    return true;
  };
}
