import type { IncomingMessage, ServerResponse } from "node:http";

import type {
  AssistantTaskDetailWire,
  AssistantTaskWire,
} from "../../../src/shared/assistantTasks.js";
import type { AssistantServerAuth } from "./assistantServer.js";
import type { CheckpointStatus } from "./auditCheckpoint.js";
import { HttpError, readJsonBody, sendJson } from "./httpJson.js";
import { IMPROVEMENT_REPOSITORY } from "./improvementTriage.js";
import { modelsByKey } from "./jobRoutes.js";
import { currentModels, type ModelChoices } from "./liveModels.js";
import { singleHeader } from "./requestGuard.js";
import type { AssistantServerModelChoice } from "./serverConfig.js";
import type { GitHubConnectionStore } from "./githubConnections.js";
import { parseGitHubRepository } from "./githubApi.js";
import type {
  TaskAudit,
  TaskAuditAction,
  TaskAuditActor,
} from "./taskAudit.js";
import {
  parseFollowUpAccounts,
  parseValidationCommands,
  repositoryKey,
  type RepositorySettingsStore,
} from "./taskRepositories.js";
import type { TaskEditors } from "./taskEditors.js";
import type { TaskRunner } from "./taskRunner.js";
import {
  TASK_ID_PATTERN,
  evidenceFor,
  parseTaskRequest,
  type TaskRun,
  type TaskStore,
} from "./taskStore.js";

/**
 * Owner-only coding task API:
 *
 * - `GET /api/tasks`, `POST /api/tasks` (`{ repository, baseBranch?,
 *   objective, model? }`)
 * - `GET /api/tasks/:id` (record and state history), `DELETE` (also removes
 *   its clone)
 * - `GET /api/tasks/:id/audit`: the task's audit entries (kept after it is
 *   deleted), whether the whole log's hash chain is intact, and the audit
 *   checkpoints' status (last checkpoint, and whether the log still matches
 *   the checkpoints in the backup store)
 * - `POST /api/tasks/:id/stop`, `POST /api/tasks/:id/resume`
 * - `POST /api/tasks/:id/editor` (`{ action: "open" | "take_over" |
 *   "hand_back" }`): open the task's folder in the browser editor
 *   (read-only, or writable while the owner has taken it over), take it
 *   over (stops the task, which becomes `editing`), or hand it back (stops
 *   the editor and continues the task). `open` and `take_over` return the
 *   one-time `url` to open on the editor origin.
 * - `POST /api/tasks/:id/publish` (`{ allowUnreviewed? }`): push a ready
 *   task and open its draft pull request, within the repository's
 *   standing permission
 * - `GET /api/tasks/repositories`, `PUT /api/tasks/repositories`
 *   (`{ repository, validation?, quickValidation?, connectionId?,
 *   followUpAccounts?, followUpReplies?, triageFeedback?,
 *   buildFindings?, buildIdeas?, reviewUpdates? }`): each
 *   repository's validation commands, the quicker ones run before each
 *   review instead, and the GitHub connection its tasks publish with
 *   (`null` revokes the permission), the accounts whose pull request
 *   comments may start an automatic follow-up (`null` turns them off),
 *   whether the Assistant comments there with how each one ended, and
 *   whether forwarded feedback is triaged and fixed, code review
 *   findings that fit a small change and feature ideas are built, and
 *   Dependabot's pull requests are reviewed, without asking (all only for
 *   the improvement backlog's repository)
 *
 * Unsafe methods have already passed the server's Host, Origin and
 * fetch-site checks; mutations re-check the sign-in before they apply.
 */

const MAX_TASK_BODY_BYTES = 64 * 1024;
const TASK_ROUTE =
  /^\/api\/tasks\/([^/]+)(?:\/(stop|resume|publish|audit|editor))?$/u;
const EDITOR_ACTIONS = new Set(["open", "take_over", "hand_back"]);
/** Permissions to start tasks without the owner, by their body field. */
const AUTOMATIC_FIELDS = [
  {
    field: "triageFeedback",
    permission: "triage",
    invalid: "triage_feedback_invalid",
    set: "setTriage",
  },
  {
    field: "buildFindings",
    permission: "findings",
    invalid: "build_findings_invalid",
    set: "setFindings",
  },
  {
    field: "buildIdeas",
    permission: "ideas",
    invalid: "build_ideas_invalid",
    set: "setIdeas",
  },
  {
    field: "reviewUpdates",
    permission: "updates",
    invalid: "review_updates_invalid",
    set: "setUpdates",
  },
] as const;
const REPOSITORY_FIELDS = new Set<string>([
  "repository",
  "validation",
  "quickValidation",
  "connectionId",
  "followUpAccounts",
  "followUpReplies",
  ...AUTOMATIC_FIELDS.map(({ field }) => field),
]);
const PUBLISH_FIELDS = new Set(["allowUnreviewed"]);

export interface TaskRoutesOptions {
  readonly store: TaskStore;
  readonly repositories: RepositorySettingsStore;
  /** Connections a repository's permission may name. */
  readonly connections?: Pick<GitHubConnectionStore, "get">;
  /** Undefined when the server has no `projectsRoot` for clones. */
  readonly runner: TaskRunner | undefined;
  readonly isOwner: (auth: AssistantServerAuth) => boolean;
  /** The audit log: read for `/audit`, told who asked for each action. */
  readonly audit?: Pick<TaskAudit, "entries" | "request" | "verify">;
  /** The audit checkpoints' status, when they are running. */
  readonly checkpoints?: () => CheckpointStatus | undefined;
  readonly models: ModelChoices;
  /** Browser editors for task folders, when configured. */
  readonly editors?: TaskEditorRoutes;
  /** Automatic work of any kind was allowed or stopped. */
  readonly onTriageChanged?: () => void;
  readonly now?: () => number;
}

export interface TaskEditorRoutes {
  /** The editor listener's port, on the host the app is using. */
  readonly port: number;
  readonly editors: Pick<TaskEditors, "open" | "stop" | "running">;
}

/**
 * A task with the evidence that still applies: the latest of each kind
 * recorded for its head commit. Evidence for older commits is stale. It
 * must stay the browser's wire shape (`AssistantTaskWire`).
 */
export function describeTask(task: TaskRun): TaskRun & AssistantTaskWire {
  return { ...task, current: evidenceFor(task, task.headCommit) };
}

export interface TaskRoutes {
  handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    auth: AssistantServerAuth,
  ): Promise<boolean>;
}

/** Why a task request cannot run here, as an error code. */
export function taskModelError(
  model: string | undefined,
  models: ReadonlyMap<string, AssistantServerModelChoice>,
): "model_not_available" | undefined {
  return model !== undefined && !models.has(model)
    ? "model_not_available"
    : undefined;
}

export function createTaskRoutes(options: TaskRoutesOptions): TaskRoutes {
  const { store, repositories } = options;
  const now = options.now ?? Date.now;
  const models = () => modelsByKey(currentModels(options.models));

  const requireRunner = () => {
    if (!options.runner) throw new HttpError(409, "tasks_disabled");
    return options.runner;
  };
  const requireValid = async (auth: AssistantServerAuth) => {
    if (!(await auth.revalidate()).valid) {
      throw new HttpError(401, "authentication_required");
    }
  };
  /** Who asked: the owner, on this device. */
  const owner = (auth: AssistantServerAuth): TaskAuditActor => ({
    kind: "owner",
    device: auth.session.deviceLabel,
  });
  const requested = async (
    taskId: string,
    action: TaskAuditAction,
    auth: AssistantServerAuth,
    detail?: Record<string, unknown>,
  ) => {
    await options.audit
      ?.request(taskId, action, owner(auth), now(), detail)
      .catch(() => undefined);
  };
  const requireTask = (taskId: string) => {
    const task = TASK_ID_PATTERN.test(taskId) ? store.get(taskId) : undefined;
    if (!task) throw new HttpError(404, "task_not_found");
    return task;
  };

  const route = async (
    request: IncomingMessage,
    response: ServerResponse,
    auth: AssistantServerAuth,
    pathname: string,
    method: string,
  ): Promise<boolean> => {
    if (pathname === "/api/tasks/repositories") {
      if (method === "GET") {
        sendJson(response, 200, { repositories: repositories.list() });
        return true;
      }
      if (method !== "PUT") throw new HttpError(405, "method_not_allowed");
      const body = await readJsonBody(
        request,
        MAX_TASK_BODY_BYTES,
        auth.signal,
      );
      if (Object.keys(body).some((key) => !REPOSITORY_FIELDS.has(key))) {
        throw new HttpError(400, "repository_field_unknown");
      }
      if (typeof body.repository !== "string") {
        throw new HttpError(400, "repository_required");
      }
      if (
        body.validation === undefined &&
        body.quickValidation === undefined &&
        body.connectionId === undefined &&
        body.followUpAccounts === undefined &&
        body.followUpReplies === undefined &&
        AUTOMATIC_FIELDS.every(({ field }) => body[field] === undefined)
      ) {
        throw new HttpError(400, "repository_change_required");
      }
      const validation =
        body.validation === undefined
          ? undefined
          : parseValidationCommands(body.validation);
      const quickValidation =
        body.quickValidation === undefined
          ? undefined
          : parseValidationCommands(body.quickValidation);
      let accounts =
        body.followUpAccounts === undefined || body.followUpAccounts === null
          ? body.followUpAccounts
          : parseFollowUpAccounts(body.followUpAccounts);
      const replies = body.followUpReplies;
      if (replies !== undefined && typeof replies !== "boolean") {
        throw new HttpError(400, "follow_up_replies_invalid");
      }
      const automatic = AUTOMATIC_FIELDS.flatMap((entry) => {
        const allowed = body[entry.field];
        if (allowed === undefined) return [];
        if (typeof allowed !== "boolean") {
          throw new HttpError(400, entry.invalid);
        }
        return [{ ...entry, allowed }];
      });
      const granted = automatic.find(({ allowed }) => allowed);
      if (
        granted &&
        repositoryKey(body.repository) !== repositoryKey(IMPROVEMENT_REPOSITORY)
      ) {
        throw new HttpError(
          400,
          `${granted.permission}_repository_unsupported`,
        );
      }
      let connectionId: string | null | undefined;
      if (body.connectionId !== undefined) {
        if (body.connectionId === null) {
          connectionId = null;
        } else if (
          typeof body.connectionId !== "string" ||
          !options.connections?.get(body.connectionId)
        ) {
          throw new HttpError(400, "connection_not_found");
        } else if (!parseGitHubRepository(body.repository)) {
          // Only github.com repositories can be published.
          throw new HttpError(400, "repository_not_github");
        } else {
          connectionId = body.connectionId;
        }
      }
      await requireValid(auth);
      let saved = repositories.get(body.repository);
      if (
        replies !== undefined &&
        accounts === undefined &&
        connectionId !== null &&
        validation?.length !== 0
      ) {
        // On its own it changes the permission already there, unless this
        // request ends that.
        const current = saved?.followUp?.accounts;
        accounts = current && [...current];
      }
      if (replies && !accounts) {
        throw new HttpError(409, "follow_up_replies_need_follow_up");
      }
      if (
        (accounts || granted) &&
        (!(validation ?? saved?.validation)?.length ||
          !(connectionId === undefined ? saved?.publish : connectionId))
      ) {
        // Before anything is saved: the request applies whole or not at all.
        throw new HttpError(
          409,
          accounts
            ? "follow_up_needs_publish_and_validation"
            : `${granted!.permission}_needs_publish_and_validation`,
        );
      }
      if (
        quickValidation?.length &&
        !(validation ?? saved?.validation)?.length
      ) {
        throw new HttpError(409, "quick_validation_needs_validation");
      }
      if (validation !== undefined) {
        saved = await repositories.set(body.repository, validation, now());
      }
      if (quickValidation !== undefined) {
        saved = await repositories.setQuickValidation(
          body.repository,
          quickValidation,
          now(),
        );
      }
      if (connectionId !== undefined) {
        saved = await repositories.setPublish(
          body.repository,
          connectionId ?? undefined,
          now(),
        );
      }
      if (accounts !== undefined) {
        saved = await repositories.setFollowUp(
          body.repository,
          accounts ?? undefined,
          now(),
          replies,
        );
      }
      for (const { set, allowed } of automatic) {
        saved = await repositories[set](body.repository, allowed, now());
      }
      if (automatic.length > 0) options.onTriageChanged?.();
      sendJson(response, 200, { repository: saved ?? null });
      return true;
    }

    if (pathname === "/api/tasks") {
      if (method === "GET") {
        sendJson(response, 200, {
          tasks: store.list().map(describeTask),
          enabled: options.runner !== undefined,
        });
        return true;
      }
      if (method !== "POST") throw new HttpError(405, "method_not_allowed");
      const runner = requireRunner();
      const body = await readJsonBody(
        request,
        MAX_TASK_BODY_BYTES,
        auth.signal,
      );
      const taskRequest = parseTaskRequest(body);
      const modelError = taskModelError(taskRequest.model, models());
      if (modelError) throw new HttpError(400, modelError);
      await requireValid(auth);
      const created = await runner.create(taskRequest);
      await requested(created.id, "create", auth);
      sendJson(response, 202, { task: created });
      return true;
    }

    const match = TASK_ROUTE.exec(pathname);
    if (!match) return false;
    const taskId = decodeURIComponent(match[1]!);
    const action = match[2];
    if (action === "audit") {
      if (method !== "GET") throw new HttpError(405, "method_not_allowed");
      if (!TASK_ID_PATTERN.test(taskId) || !options.audit) {
        throw new HttpError(404, "task_not_found");
      }
      const entries = options.audit.entries(taskId);
      if (entries.length === 0 && !store.get(taskId)) {
        throw new HttpError(404, "task_not_found");
      }
      const checkpoints = options.checkpoints?.();
      sendJson(response, 200, {
        entries,
        verification: await options.audit.verify(),
        ...(checkpoints ? { checkpoints } : {}),
      });
      return true;
    }
    if (action) {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed");
      requireTask(taskId);
      const runner = requireRunner();
      if (action === "editor") {
        const editors = options.editors;
        if (!editors) throw new HttpError(409, "editors_not_configured");
        const body = await readJsonBody(
          request,
          MAX_TASK_BODY_BYTES,
          auth.signal,
        );
        const editorAction = body.action;
        if (
          typeof editorAction !== "string" ||
          !EDITOR_ACTIONS.has(editorAction) ||
          Object.keys(body).some((key) => key !== "action")
        ) {
          throw new HttpError(400, "editor_action_invalid");
        }
        await requireValid(auth);
        if (editorAction === "hand_back") {
          await requested(taskId, "hand_back", auth);
          await editors.editors.stop(taskId);
          sendJson(response, 202, {
            task: describeTask(await runner.handBack(taskId)),
          });
          return true;
        }
        let task = requireTask(taskId);
        if (editorAction === "take_over") {
          await requested(taskId, "take_over", auth);
          task = await runner.takeOver(taskId);
        }
        const mode = task.state === "editing" ? "rw" : "ro";
        if (editorAction === "open") {
          await requested(taskId, "open_editor", auth, { mode });
        }
        const { token } = await editors.editors.open(task, mode);
        const host = new URL(
          `https://${singleHeader(request.headers.host) ?? "localhost"}`,
        ).hostname;
        const url = new URL(`https://${host}`);
        url.port = String(editors.port);
        url.pathname = "/open";
        url.searchParams.set("token", token);
        sendJson(response, 200, {
          task: describeTask(task),
          mode,
          url: url.href,
        });
        return true;
      }
      if (action === "publish") {
        const body = await readJsonBody(
          request,
          MAX_TASK_BODY_BYTES,
          auth.signal,
        );
        if (Object.keys(body).some((key) => !PUBLISH_FIELDS.has(key))) {
          throw new HttpError(400, "publish_field_unknown");
        }
        if (
          body.allowUnreviewed !== undefined &&
          typeof body.allowUnreviewed !== "boolean"
        ) {
          throw new HttpError(400, "allow_unreviewed_invalid");
        }
        await requireValid(auth);
        await requested(
          taskId,
          "publish",
          auth,
          body.allowUnreviewed === true ? { allowUnreviewed: true } : {},
        );
        sendJson(response, 202, {
          task: describeTask(
            await runner.publish(taskId, {
              allowUnreviewed: body.allowUnreviewed === true,
            }),
          ),
        });
        return true;
      }
      await requireValid(auth);
      await requested(taskId, action === "stop" ? "stop" : "resume", auth);
      if (action === "stop") {
        sendJson(response, 200, { task: await runner.stop(taskId) });
      } else {
        sendJson(response, 202, { task: await runner.resume(taskId) });
      }
      return true;
    }
    if (method === "GET") {
      const task = requireTask(taskId);
      const detail: AssistantTaskDetailWire = {
        task: describeTask(task),
        events: store.events(taskId),
        validation: repositories.get(task.repository)?.validation ?? [],
        publish: repositories.get(task.repository)?.publish ?? null,
        // Whether the browser editor is available, and open now.
        editor: options.editors
          ? {
              enabled: true,
              ...(options.editors.editors.running(taskId)
                ? { mode: options.editors.editors.running(taskId)!.mode }
                : {}),
            }
          : { enabled: false },
      };
      sendJson(response, 200, detail);
      return true;
    }
    if (method === "DELETE") {
      requireTask(taskId);
      const runner = requireRunner();
      await requireValid(auth);
      await requested(taskId, "delete", auth);
      await runner.delete(taskId);
      sendJson(response, 200, { ok: true });
      return true;
    }
    throw new HttpError(405, "method_not_allowed");
  };

  return {
    async handleRequest(request, response, auth) {
      const url = new URL(request.url ?? "/", "https://server.invalid");
      if (
        url.pathname !== "/api/tasks" &&
        !url.pathname.startsWith("/api/tasks/")
      ) {
        return false;
      }
      if (!options.isOwner(auth)) throw new HttpError(403, "tasks_forbidden");
      const method = (request.method ?? "GET").toUpperCase();
      return route(request, response, auth, url.pathname, method);
    },
  };
}
