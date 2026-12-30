import type {
  CoreModelBackend,
  CoreModelCapabilities,
  CoreModelStreamEvent,
  CoreModelStreamRequest,
} from "@agentlink/core";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TEST_TURN_LEASE_ENV } from "./assistantService.js";
import { openSessionApprovalModes } from "./SessionApprovalModes.js";
import { startSessionRunnerPool } from "./sessionRunners.js";
import { createTaskRunner, taskProjectId } from "./taskRunner.js";
import { openTaskStore, type TaskRun } from "./taskStore.js";
import type { TaskWorkspaces } from "./taskWorkspace.js";
import { freePort } from "./testSupport.js";
import { createAssistantWorkspaceRoutes } from "./workspaceRoutes.js";

const execFileAsync = promisify(execFile);
const serverRoot = path.join(import.meta.dirname, "..");
const HEAD = "c".repeat(40);

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const CAPS: CoreModelCapabilities = {
  supportsThinking: false,
  supportsCaching: false,
  supportsImages: false,
  supportsToolUse: true,
  contextWindow: 200_000,
  maxOutputTokens: 4_096,
};

/** A model on the control plane that answers each request with `reply`. */
function model(
  providerId: string,
  reply: (request: CoreModelStreamRequest) => string,
): CoreModelBackend {
  return {
    providerId,
    displayName: providerId,
    condenseModel: "m",
    listModels: () => [
      {
        id: "m",
        displayName: "Model",
        providerId,
        contextWindow: CAPS.contextWindow,
        maxOutputTokens: CAPS.maxOutputTokens,
        authenticated: true,
      },
    ],
    getCapabilities: () => CAPS,
    async *stream(request): AsyncGenerator<CoreModelStreamEvent> {
      const text = reply(request);
      yield { type: "text_delta", text };
      yield { type: "usage", inputTokens: 1, outputTokens: 1 };
      yield {
        type: "model_stop",
        reason: "end_turn",
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text }],
        },
      };
      yield { type: "done" };
    },
    complete: async () => {
      throw new Error("not used");
    },
  };
}

describe("a frozen session runner", () => {
  // Builds the server and starts it three times over, at most.
  it(
    "is replaced, and its task goes on to finish",
    {
      timeout: 120_000,
    },
    async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), "frozen-runner-")),
      );
      cleanup.push(() =>
        fs.rm(root, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        }),
      );
      // The shipped program, in a process of its own as in its container.
      const bundle = path.join(root, "bin", "agentlink-server.js");
      await execFileAsync(
        process.execPath,
        ["esbuild.mjs", "--outfile", bundle],
        { cwd: serverRoot },
      );

      const processes: ChildProcess[] = [];
      const stop = async () => {
        const child = processes.at(-1);
        if (!child || child.exitCode !== null || child.signalCode) return;
        const exited = once(child, "exit");
        // As Docker removes a container: a stopped process ends too.
        child.kill("SIGKILL");
        await exited;
      };
      cleanup.push(stop);
      const manager = {
        async start(request: {
          dataFolder: string;
          env: Readonly<Record<string, string>>;
        }) {
          await stop();
          const port = await freePort();
          processes.push(
            spawn(
              process.execPath,
              [
                bundle,
                "session-runner",
                "--listen",
                `127.0.0.1:${port}`,
                "--data",
                request.dataFolder,
              ],
              {
                stdio: "ignore",
                env: {
                  ...process.env,
                  ...request.env,
                  // The frozen one's turn is let go after this long.
                  [TEST_TURN_LEASE_ENV]: "2000",
                },
              },
            ),
          );
          return { url: `http://127.0.0.1:${port}` };
        },
        stop: vi.fn(async (_id: string, _failure?: string) => await stop()),
        stopAll: async () => ({ stopped: 0 }),
      };

      const asked: string[] = [];
      const implementer = model("implementer", (request) => {
        asked.push(JSON.stringify(request.messages.at(-1)));
        // Mid-turn, with its connections open: nothing answers from now on.
        if (asked.length === 1) processes[0]!.kill("SIGSTOP");
        return "Fixed the clock.";
      });
      const reviewer = model(
        "reviewer",
        () => '```json\n{"verdict":"approve","findings":[]}\n```',
      );
      let controlUrl = "";
      const pool = await startSessionRunnerPool({
        manager,
        backends: [implementer, reviewer],
        hostTools: () => () => [],
        listen: { host: "127.0.0.1", port: 0 },
        get controlUrl() {
          return controlUrl;
        },
        dataRoot: path.join(root, "runners"),
        approvalMode: () => "autonomous",
        silenceMs: 3_000,
        probeMs: 1_000,
        log: () => undefined,
      });
      controlUrl = `http://127.0.0.1:${pool.port}`;
      cleanup.push(() => pool.close());

      const IMPLEMENTER = { providerId: "implementer", modelId: "m" };
      const REVIEWER = { providerId: "reviewer", modelId: "m" };
      const routes = createAssistantWorkspaceRoutes({
        projects: [],
        authorizeProject: () => true,
        approvalModes: await openSessionApprovalModes({
          file: path.join(root, "approval-modes.json"),
        }),
        models: {
          available: [
            { ...IMPLEMENTER, displayName: "Implementer" },
            { ...REVIEWER, displayName: "Reviewer" },
          ],
          defaultModel: IMPLEMENTER,
        },
      });
      cleanup.push(() => routes.close());

      const folderOf = (taskId: string) => path.join(root, "tasks", taskId);
      const prepared = new Set<string>();
      const workspaces = {
        workspaceFor: (taskId: string) => path.join(folderOf(taskId), "demo"),
        prepare: async (task: TaskRun) => {
          await fs.mkdir(task.workspace, { recursive: true });
          prepared.add(task.id);
          return { baseCommit: "b".repeat(40), resolvedBaseBranch: "main" };
        },
        exists: async (task: TaskRun) => prepared.has(task.id),
        inspect: async (task: TaskRun) => ({
          branch: task.branch,
          head: HEAD,
          clean: true,
          status: "",
          commits: [HEAD],
        }),
        clearTemporaryFiles: async () => undefined,
        diff: async () => ({ stat: "", patch: "-a\n+b\n", truncated: false }),
      } as unknown as TaskWorkspaces;
      const store = await openTaskStore({
        directory: path.join(root, "store"),
      });
      const mounted = new Set<string>();
      let finished!: (task: TaskRun) => void;
      const outcome = new Promise<TaskRun>((resolve) => {
        finished = resolve;
      });
      const tasks = createTaskRunner({
        store,
        workspaces,
        operations: routes.operations,
        events: routes.events,
        projects: {
          async open(task) {
            if (mounted.has(task.id)) return;
            mounted.add(task.id);
            const projectId = taskProjectId(task.id);
            const host = pool.open(
              {
                projectId,
                projectRoot: folderOf(task.id),
                commandRoot: task.workspace,
                shell: "/bin/sh",
                defaultModel: IMPLEMENTER,
                instructions: "Work on the task.",
                commandEnvironment: {
                  PATH: process.env.PATH ?? "/usr/bin:/bin",
                },
              },
              folderOf(task.id),
            );
            routes.addProject({ projectId, host, hidden: true });
          },
          close: async () => undefined,
        },
        ownerId: () => "owner",
        resolveModel: () => undefined,
        defaultModel: IMPLEMENTER,
        reviewModel: () => REVIEWER,
        onTaskChanged: (task) => {
          if (["ready", "failed", "blocked_review"].includes(task.state)) {
            finished(task);
          }
        },
      });
      cleanup.push(() => tasks.close());
      await tasks.start();
      await tasks.create({
        repository: "https://github.com/reefbarman/demo",
        objective: "Fix the clock test",
      });

      const task = await outcome;
      expect(task).toMatchObject({
        error: undefined,
        errorDetail: undefined,
        state: "ready",
        // The turn that was lost with its runner is not another attempt.
        attempts: 1,
        headCommit: HEAD,
        summary: "Fixed the clock.",
      });
      expect(manager.stop).toHaveBeenCalledWith(
        taskProjectId(task.id),
        "runner_unresponsive",
      );
      expect(processes[0]!.signalCode).toBe("SIGKILL");
      // The same instructions again, in the same chat, saying what happened.
      expect(asked[1]).toContain("was started again");
      expect(asked[1]).toContain("Fix the clock test");
    },
  );
});
