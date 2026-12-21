import { createWorkspaceHost } from "@agentlink/workspace-host";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

import { createJobRunner } from "./jobRunner.js";
import { openJobStore, type JobRun } from "./jobStore.js";
import { createSessionCapacityGuard } from "./sessionCapacity.js";
import {
  createAssistantWorkspaceRoutes,
  ownerProjectAccess,
} from "./workspaceRoutes.js";

it.each([
  { storeMode: "aggregate (SDK default)", perSession: false, limit: 4096 },
  { storeMode: "per-session", perSession: true, limit: 8192 },
])(
  "handles scheduled run capacity for the $storeMode store",
  async ({ perSession, limit }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "job-capacity-"));
    const model = { providerId: "fixture", modelId: "fixture-model" };
    let content = "saved history";
    const fetch = vi.fn(async () => {
      const chunk = {
        id: "response",
        choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    });
    const projectRoot = path.join(root, "project");
    const open = (sessionStateMaxBytes: number) =>
      createWorkspaceHost({
        sessionStateMaxBytes,
        ...(perSession ? { sessionStatePerSession: true } : {}),
        projectRoot,
        dataRoot: path.join(root, "data"),
        ownerId: "owner",
        defaultModel: model,
        providers: [
          {
            type: "openai-compatible",
            id: model.providerId,
            baseURL: "https://example.invalid/v1",
            noAuth: true,
            fetch,
            models: [
              {
                id: model.modelId,
                contextWindow: 32768,
                maxOutputTokens: 4096,
                supportsToolUse: true,
              },
            ],
          },
        ],
      });
    try {
      await fs.mkdir(projectRoot);
      const host = await open(limit);
      expect(await host.sessionStateUsage()).toEqual({
        bytes: 0,
        maxBytes: limit,
        ...(perSession
          ? { perSession: true, availableBytes: expect.any(Number) }
          : {}),
      });
      let availableBytes = 4 * limit;
      const capacity = createSessionCapacityGuard({
        hosts: [
          {
            id: "home",
            host: {
              sessionStateUsage: async () => ({
                ...(await host.sessionStateUsage()),
                availableBytes,
              }),
            },
          },
        ],
        log: () => {},
        notify: async () => {},
      });
      const routes = createAssistantWorkspaceRoutes({
        projects: [{ projectId: "home", label: "Home", host }],
        authorizeProject: ownerProjectAccess({ ownerId: "owner" }),
        models: { available: [model], defaultModel: model },
      });
      const store = await openJobStore({ directory: path.join(root, "jobs") });
      let now = Date.now();
      let finish: (run: JobRun) => void;
      const runner = createJobRunner({
        store,
        operations: routes.operations,
        events: routes.events,
        ownerId: () => "owner",
        resolveModel: () => model,
        // The aggregate case exercises the hard repository cap without the guard.
        ...(perSession ? { sessionCapacityBlocked: capacity.check } : {}),
        now: () => now,
        onRunChanged: ({ run }) => {
          if (run.finishedAt !== undefined) finish(run);
        },
      });
      const schedule = async (name: string) => {
        const job = await store.create(
          {
            name,
            projectId: "home",
            prompt: "Report",
            approvalMode: "autonomous",
            enabled: true,
            schedule: { kind: "interval", everyMinutes: 15 },
          },
          now,
        );
        await runner.jobChanged(job.id);
        const done = new Promise<JobRun>((resolve) => {
          finish = resolve;
        });
        now = store.get(job.id)!.nextRunAt!;
        runner.wake();
        const run = await done;
        expect(run).toMatchObject({ trigger: "schedule", jobId: job.id });
        await store.update(job.id, { enabled: false }, now);
        return run;
      };
      let saved: JobRun;
      try {
        await runner.start();
        saved = await schedule("History");
        expect(saved.status).toBe("completed");
        content = "x".repeat(2 * limit);
        const terminal = await schedule("Large reply");
        expect(terminal).toMatchObject({
          status: "failed",
          error: "state_too_large",
          sessionId: expect.any(String),
        });
        if (perSession) {
          content = "x".repeat(3000);
          const completed = [
            await schedule("First unrelated job"),
            await schedule("Second unrelated job"),
            await schedule("Third unrelated job"),
          ];
          for (const run of completed) {
            expect(run.status).toBe("completed");
            expect(
              JSON.stringify(await host.readSession(run.sessionId!)),
            ).toContain(content);
          }
          // Their actual replies alone exceed the former aggregate cap.
          expect(completed.length * Buffer.byteLength(content)).toBeGreaterThan(
            limit,
          );
          expect((await host.sessionStateUsage()).bytes).toBeLessThan(limit);

          availableBytes = 2 * limit - 1;
          const skipped = await schedule("Low disk");
          expect(skipped).toMatchObject({
            status: "skipped",
            error: "session_capacity",
          });
          expect(skipped.sessionId).toBeUndefined();
          expect(fetch).toHaveBeenCalledTimes(5);
          availableBytes = 2 * limit;
          expect((await schedule("Disk recovered")).status).toBe("completed");
        } else {
          // Fill the remaining space without depending on a specific session encoding.
          for (let i = 0; i < 20; i++) {
            try {
              await host.createSession();
            } catch (error) {
              expect(error).toMatchObject({ code: "state_too_large" });
              break;
            }
          }
          const creation = await schedule("No room");
          expect(creation).toMatchObject({
            status: "failed",
            error: "state_too_large",
          });
          expect(creation.sessionId).toBeUndefined();
          expect(fetch).toHaveBeenCalledTimes(2);
        }
      } finally {
        await runner.close();
        await routes.close();
        await host.close();
      }
      const reopened = await open(8192);
      try {
        expect((await reopened.sessionStateUsage()).maxBytes).toBe(8192);
        await reopened.createSession();
        expect(
          JSON.stringify(await reopened.readSession(saved.sessionId!)),
        ).toContain("saved history");
      } finally {
        await reopened.close();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);
