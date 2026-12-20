import { createWorkspaceHost } from "@agentlink/workspace-host";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

import { createJobRunner } from "./jobRunner.js";
import { openJobStore, type JobRun } from "./jobStore.js";
import {
  createAssistantWorkspaceRoutes,
  ownerProjectAccess,
} from "./workspaceRoutes.js";

// Exercise the actual file repository with a small ceiling, not simulated errors.
vi.mock("@agentlink/node-host", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@agentlink/node-host")>();
  return {
    ...original,
    createFileNodeHostPersistence(
      options: Parameters<typeof original.createFileNodeHostPersistence>[0],
    ) {
      return original.createFileNodeHostPersistence({
        ...options,
        state: { ...options.state, maxStateBytes: 4096 },
      });
    },
  };
});

it("records capacity failures both saving a scheduled turn and creating the next job's session", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "job-capacity-"));
  const model = { providerId: "fixture", modelId: "fixture-model" };
  const fetch = vi.fn(async () => {
    const content =
      fetch.mock.calls.length === 1 ? "saved history" : "x".repeat(8192);
    const chunk = {
      id: "response",
      choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const projectRoot = path.join(root, "project");
  const open = () =>
    createWorkspaceHost({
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
    const host = await open();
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
      const terminal = await schedule("Large reply");
      expect(terminal).toMatchObject({
        status: "failed",
        error: "state_too_large",
        sessionId: expect.any(String),
      });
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
    } finally {
      await runner.close();
      await routes.close();
      await host.close();
    }
    const reopened = await open();
    try {
      expect(
        JSON.stringify(await reopened.readSession(saved.sessionId!)),
      ).toContain("saved history");
    } finally {
      await reopened.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
