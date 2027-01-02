import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { startAssistantService } from "./assistantService.js";
import { createFeedbackTool, MAX_DAILY_OWN_FEEDBACK } from "./feedbackTool.js";
import { openImprovementBacklog } from "./improvementBacklog.js";
import { IMPROVEMENT_REPOSITORY } from "./improvementTriage.js";
import { parseAssistantServerConfig } from "./serverConfig.js";
import {
  createTestCertificate,
  freePort,
  httpsRequest,
  sessionCookieFrom,
} from "./testSupport.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function tempDir() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feedback-tool-"));
  cleanup.push(() =>
    fs.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    }),
  );
  return directory;
}

const report = {
  tool_name: "read_file",
  feedback: "Paging stops one line early. Read a long file twice to see it.",
  observed_impact: "The last line was missed.",
  category: "bug",
};

async function setup() {
  const backlog = await openImprovementBacklog(
    path.join(await tempDir(), "backlog.json"),
  );
  let clock = 1_000_000_000;
  let enabled = true;
  const feedback = createFeedbackTool({
    backlog,
    enabled: () => enabled,
    taskFor: (projectId) =>
      projectId.startsWith("task-") ? { id: projectId.slice(5) } : undefined,
    version: "0.122.0",
    submit: async (item, at) => {
      await backlog.feedback(item, at);
    },
    now: () => clock,
  });
  const send = async (
    input: Record<string, unknown>,
    projectId = "home",
    sessionId = "chat-1",
  ) => {
    const [tool] = feedback.tools(projectId);
    const result = await tool!.execute(input, { sessionId } as never);
    return JSON.parse(String(result.modelContent)) as Record<string, unknown>;
  };
  return {
    backlog,
    feedback,
    send,
    reports: () =>
      backlog.snapshot().candidates.flatMap((candidate) => candidate.evidence),
    pass: (ms: number) => (clock += ms),
    disable: () => (enabled = false),
  };
}

describe("send_feedback", () => {
  it("records a filtered report with where it came from", async () => {
    const { feedback, send, reports } = await setup();
    // A session runner only passes on tools that need no approval.
    expect(feedback.tools("home")[0]!.authorization).toBe("none");
    await expect(
      send(
        {
          ...report,
          feedback: `${report.feedback}\nSeen in /Users/sam/Secret Client/plan.txt`,
          suggested_change: "Count the last line.",
        },
        "task-0123456789ab",
      ),
    ).resolves.toMatchObject({ status: "recorded" });
    expect(reports()).toEqual([
      expect.objectContaining({
        kind: "feedback",
        tool: "read_file",
        category: "bug",
        summary: `${report.feedback} ${report.observed_impact}`.replace(
          ". The last",
          ".\nThe last",
        ),
        suggestion: "Count the last line.",
        version: "0.122.0+assistant",
        source: {
          projectId: "task-0123456789ab",
          sessionId: "chat-1",
          taskId: "0123456789ab",
        },
      }),
    ]);
    expect(JSON.stringify(reports())).not.toMatch(/sam|Secret|Client/u);
  });

  it("asks for plain words when nothing safe is left", async () => {
    const { send, reports } = await setup();
    await expect(
      send({
        ...report,
        feedback: "/Users/sam/plan.txt",
        observed_impact: "/Users/sam/plan.txt",
      }),
    ).resolves.toMatchObject({ status: "rejected", recorded: false });
    expect(reports()).toEqual([]);
  });

  it("shows earlier reports about the same tool once before recording another", async () => {
    const { send, reports } = await setup();
    await send(report);
    const other = { ...report, feedback: "Large images are read twice." };
    await expect(send(other, "home", "chat-2")).resolves.toMatchObject({
      status: "possible_duplicate",
      recorded: false,
      earlier_reports: [
        {
          summary: expect.stringContaining("Paging stops"),
          outcome: "waiting",
        },
      ],
    });
    expect(reports()).toHaveLength(1);
    await expect(send(other, "home", "chat-2")).resolves.toMatchObject({
      status: "recorded",
    });
    // Another tool has nothing to compare with.
    await expect(
      send({ ...other, tool_name: "apply_diff" }, "home", "chat-2"),
    ).resolves.toMatchObject({ status: "recorded" });
    expect(reports()).toHaveLength(3);
  });

  it("does not let a task report the tool it is fixing", async () => {
    const { backlog, send, reports } = await setup();
    await send(report);
    const taskId = await backlog.triage(
      backlog.snapshot().candidates[0]!.id,
      () => ({ objective: "Fix it" }),
      1,
      async () => undefined,
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        send({ ...report, feedback: "It fails again." }, `task-${taskId}`),
      ).resolves.toMatchObject({ status: "rejected" });
    }
    await expect(
      send({ ...report, tool_name: "apply_diff" }, `task-${taskId}`),
    ).resolves.toMatchObject({ status: "recorded" });
    expect(reports()).toHaveLength(2);
  });

  it("stops at the daily limit, counting only its own reports", async () => {
    const { backlog, send, pass } = await setup();
    await backlog.feedback(
      {
        id: "04d89dab-952c-4188-bef5-14ca7addea78",
        tool: "agentlink",
        category: "bug",
        summary: "From VS Code",
      },
      1_000_000_000,
    );
    // At once: parallel calls must not pass the limit together.
    const results = await Promise.all(
      Array.from({ length: MAX_DAILY_OWN_FEEDBACK + 1 }, (_, index) =>
        send({ ...report, tool_name: `tool_${index}` }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([
      ...Array.from({ length: MAX_DAILY_OWN_FEEDBACK }, () => "recorded"),
      "rejected",
    ]);
    pass(24 * 60 * 60_000 + 1);
    await expect(
      send({ ...report, tool_name: "one_more" }),
    ).resolves.toMatchObject({ status: "recorded" });
  });

  it("is gone while the owner does not allow feedback triage", async () => {
    const { feedback, reports, disable } = await setup();
    const [tool] = feedback.tools("home");
    expect(feedback.instructions()).toContain("send_feedback");
    disable();
    expect(feedback.tools("home")).toEqual([]);
    expect(feedback.instructions()).toBeUndefined();
    // Turned off while a turn that already had the tool was running.
    await expect(
      tool!.execute(report, { sessionId: "chat-1" } as never),
    ).resolves.toMatchObject({ isError: true });
    expect(reports()).toEqual([]);
  });
});

it("takes a report from a running service's chat to the owner's backlog and Inbox", async () => {
  const root = await tempDir();
  await fs.mkdir(path.join(root, "project"));
  const certificate = createTestCertificate();
  await fs.writeFile(path.join(root, "server.crt"), certificate.cert);
  await fs.writeFile(path.join(root, "server.key"), certificate.key, {
    mode: 0o600,
  });
  const requests: string[] = [];
  const model = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    request.on("end", () => {
      requests.push(raw);
      const { messages } = JSON.parse(raw) as {
        messages: Array<{ role: string }>;
      };
      const delta =
        messages.at(-1)?.role === "tool"
          ? { content: "Done." }
          : {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: {
                    name: "send_feedback",
                    arguments: JSON.stringify(report),
                  },
                },
              ],
            };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({
          id: "r",
          choices: [
            {
              index: 0,
              delta,
              finish_reason: "tool_calls" in delta ? "tool_calls" : "stop",
            },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) =>
    model.listen(0, "127.0.0.1", () => resolve()),
  );
  cleanup.push(
    () => new Promise<void>((resolve) => model.close(() => resolve())),
  );
  const port = await freePort();
  const origin = `https://localhost:${port}`;
  const config = parseAssistantServerConfig(
    {
      schemaVersion: 1,
      dataRoot: "data",
      listen: { host: "127.0.0.1", port },
      publicOrigins: [origin],
      tls: { certFile: "server.crt", keyFile: "server.key" },
      sessionCapacityGuard: false,
      defaultModel: { providerId: "local", modelId: "fixture" },
      providers: [
        {
          type: "openai-compatible",
          id: "local",
          baseURL: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`,
          noAuth: true,
          allowInsecureHttp: true,
          models: [
            {
              id: "fixture",
              contextWindow: 32_768,
              maxOutputTokens: 4_096,
              supportsToolUse: true,
            },
          ],
        },
      ],
      projects: [{ id: "home", root: "project" }],
    },
    root,
  );
  const tasks = path.join(config.dataRoot, "tasks");
  await fs.mkdir(tasks, { recursive: true });
  await fs.writeFile(
    path.join(tasks, "repositories.json"),
    JSON.stringify({
      schemaVersion: 1,
      repositories: [
        {
          repository: IMPROVEMENT_REPOSITORY,
          validation: ["npm test"],
          publish: { connectionId: "398470bc28c2", grantedAt: 1 },
          triage: { grantedAt: 1 },
          updatedAt: 1,
        },
      ],
    }),
  );
  const service = await startAssistantService({ config, log: () => undefined });
  cleanup.push(() => service.close());
  const request = (requestPath: string, body?: unknown, cookie?: string) =>
    httpsRequest({
      port,
      ca: certificate.cert,
      path: requestPath,
      ...(body ? { method: "POST", body } : {}),
      headers: {
        ...(body ? { origin } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
  const { code } = service.server.store.createPairing();
  const cookie = sessionCookieFrom(
    await request("/api/auth/pairings/redeem", { code }),
  );
  void request(
    "/api/ask-agent/send",
    { text: "Read the long file" },
    cookie,
  ).catch(() => undefined);
  await expect
    .poll(
      async () => (await request("/api/improvements", undefined, cookie)).body,
      { timeout: 20_000 },
    )
    .toMatchObject({
      candidates: [
        {
          evidence: [
            {
              kind: "feedback",
              tool: "read_file",
              source: { projectId: "home", sessionId: expect.any(String) },
            },
          ],
        },
      ],
    });
  // The owner's chats are told when to use it.
  expect(requests[0]).toContain("When AgentLink itself gets in your way");
  await expect
    .poll(async () => (await request("/api/inbox", undefined, cookie)).body)
    .toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({ kind: "feedback_received" }),
      ]),
    });
});
