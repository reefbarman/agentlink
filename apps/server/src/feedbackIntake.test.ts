import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createAssistantServer } from "./assistantServer.js";
import {
  serverTasksDirectory,
  startAssistantService,
} from "./assistantService.js";
import { FEEDBACK_PATH, validateFeedbackToken } from "./feedbackIntake.js";
import { openInboxStore } from "./inboxStore.js";
import { parseAssistantServerConfig } from "./serverConfig.js";
import * as taskWorkspace from "./taskWorkspace.js";
import {
  createTestCertificate,
  createTestPushSubscriber,
  freePort,
  httpsRequest,
  plainHttpRequest,
  sessionCookieFrom,
} from "./testSupport.js";

// Include punctuation which is allowed by the native client's credential contract.
const TOKEN = `feedback!${"x".repeat(24)}`;
const authorization = `Bearer ${TOKEN}`;
const report = {
  id: "04d89dab-952c-4188-bef5-14ca7addea78",
  tool: "send.feedback_test-2",
  category: "bug",
  summary: "A simple report",
} as const;

let certificate: ReturnType<typeof createTestCertificate>;
beforeAll(() => {
  certificate = createTestCertificate();
});
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function tempDir() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "feedback-intake-"),
  );
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function startHarness(enabled = true) {
  const dataRoot = await tempDir();
  const directory = path.join(dataRoot, "inbox");
  const inbox = await openInboxStore({ directory });
  const port = await freePort();
  const origin = `https://localhost:${port}`;
  const answer = vi.fn(async () => undefined);
  const server = await createAssistantServer({
    dataRoot,
    publicOrigins: [origin],
    listen: { host: "127.0.0.1", port },
    tls: certificate,
    ...(enabled
      ? {
          feedback: {
            token: TOKEN,
            statuses: () => [],
            decisions: () => [],
            answer,
            async submit(input, now) {
              await inbox.addFeedback(input, now);
            },
          },
        }
      : {}),
  });
  cleanup.push(() => server.close());
  await server.start();
  return {
    answer,
    directory,
    inbox,
    port,
    origin,
    submit: (
      body: unknown = report,
      headers: Record<string, string> = { authorization },
    ) =>
      httpsRequest({
        port,
        ca: certificate.cert,
        method: "POST",
        path: FEEDBACK_PATH,
        body,
        headers,
      }),
  };
}

it("guards status like intake and accepts only 1–100 v4 IDs", async () => {
  const { port } = await startHarness();
  const post = async (
    ids: unknown,
    headers: Record<string, string> = { authorization },
  ) =>
    (
      await httpsRequest({
        port,
        ca: certificate.cert,
        method: "POST",
        path: "/api/feedback/status",
        headers,
        body: { ids },
      })
    ).status;
  const ids = [report.id];
  expect(await post(ids, {})).toBe(401);
  expect(await post(ids, { authorization: "Bearer wrong" })).toBe(401);
  expect(await post(ids, { authorization, cookie: "session=x" })).toBe(403);
  expect(await post(ids, { authorization, "content-type": "text/plain" })).toBe(
    415,
  );
  expect(await post(["x".repeat(49000 + 200)])).toBe(413);
  for (const invalid of [
    [],
    report.id,
    [report.id.replace("4188", "1188")],
    Array(101).fill(report.id),
  ])
    expect(await post(invalid)).toBe(400);
  expect(await post(Array.from({ length: 100 }, () => randomUUID()))).toBe(200);
});

it("guards decisions like intake and accepts only a complete answer", async () => {
  const { answer, port } = await startHarness();
  const post = (
    route: string,
    body: unknown,
    headers: Record<string, string> = { authorization },
  ) =>
    httpsRequest({
      port,
      ca: certificate.cert,
      method: "POST",
      path: `/api/feedback/${route}`,
      headers,
      body,
    });
  const valid = { id: report.id, askedAt: 7, answer: " Do this " };
  for (const [route, body] of [
    ["decisions", {}],
    ["answer", valid],
  ] as const) {
    expect((await post(route, body, {})).status).toBe(401);
    expect(
      (await post(route, body, { authorization, cookie: "session=x" })).status,
    ).toBe(403);
    expect((await post(route, { ...body, extra: 1 })).status).toBe(400);
  }
  expect(await post("decisions", {})).toMatchObject({
    status: 200,
    body: { decisions: [] },
  });
  for (const invalid of [
    { ...valid, id: "x" },
    { ...valid, askedAt: "7" },
    { ...valid, askedAt: 1.5 },
    { ...valid, answer: " " },
    { ...valid, answer: "x".repeat(1_001) },
    { id: valid.id, answer: valid.answer },
  ])
    expect((await post("answer", invalid)).status).toBe(400);
  expect(answer).not.toHaveBeenCalled();
  expect(await post("answer", valid)).toMatchObject({
    status: 200,
    body: { id: valid.id },
  });
  expect(answer).toHaveBeenCalledExactlyOnceWith(valid.id, 7, "Do this");
});

function rawSubmit(
  port: number,
  body: string,
  credential: string | string[] = authorization,
) {
  return new Promise<number>((resolve, reject) => {
    const request = https.request(
      {
        host: "127.0.0.1",
        port,
        servername: "localhost",
        ca: certificate.cert,
        method: "POST",
        path: FEEDBACK_PATH,
        agent: false,
        headers: [
          "host",
          `localhost:${port}`,
          "content-type",
          "application/json",
          "transfer-encoding",
          "chunked",
          ...[credential].flat().flatMap((value) => ["authorization", value]),
        ],
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode!));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

describe("feedback intake access", () => {
  it("is disabled by default and accepts no cleartext connection", async () => {
    const harness = await startHarness(false);
    await expect(harness.submit()).resolves.toMatchObject({ status: 404 });
    await expect(plainHttpRequest(harness.port)).rejects.toThrow();
  });

  it("rejects missing, wrong and duplicate credentials and all cookie/browser headers", async () => {
    const { submit, port, origin, inbox } = await startHarness();
    const invalidAuth: Record<string, string>[] = [
      {},
      { authorization: "Basic wrong" },
      { authorization: "Bearer wrong" },
    ];
    for (const headers of invalidAuth) {
      await expect(submit(report, headers)).resolves.toMatchObject({
        status: 401,
      });
    }
    await expect(
      rawSubmit(port, JSON.stringify(report), [authorization, authorization]),
    ).resolves.toBe(401);
    for (const [name, value] of [
      ["cookie", "anything=1"],
      ["origin", origin],
      ["origin", "null"],
      ["referer", `${origin}/`],
      ["sec-fetch-site", "same-origin"],
      ["sec-fetch-mode", "cors"],
    ] as const) {
      await expect(
        submit(report, { authorization, [name]: value }),
      ).resolves.toMatchObject({ status: 403 });
    }
    expect(inbox.list()).toEqual([]);
  });

  it("keeps the Host, forged-header, preflight and normal auth checks", async () => {
    const { submit, port, origin } = await startHarness();
    await expect(
      submit(report, { authorization, host: "other.invalid" }),
    ).resolves.toMatchObject({
      status: 421,
      body: { error: "host_not_allowed" },
    });
    await expect(
      submit(report, { authorization, "x-forwarded-proto": "https" }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: "forwarded_identity_rejected" },
    });
    const request = (
      method: string,
      route: string,
      headers: Record<string, string> = {},
    ) =>
      httpsRequest({
        port,
        ca: certificate.cert,
        method,
        path: route,
        headers: { authorization, ...headers },
      });
    await expect(
      request("OPTIONS", FEEDBACK_PATH, { origin }),
    ).resolves.toMatchObject({ status: 405 });
    await expect(request("GET", FEEDBACK_PATH)).resolves.toMatchObject({
      status: 401,
    });
    await expect(request("GET", "/api/inbox")).resolves.toMatchObject({
      status: 401,
    });
    await expect(request("POST", "/api/inbox/read")).resolves.toMatchObject({
      status: 403,
      body: { error: "origin_required" },
    });
    await expect(
      request("POST", "/api/inbox/read", { origin }),
    ).resolves.toMatchObject({ status: 401 });
  });
});

describe("feedback intake data", () => {
  it("requires the exact JSON fields and enforces UUID, tool, category and JS string limits", async () => {
    const { submit, port, inbox } = await startHarness();
    const invalid = [
      [report],
      null,
      { ...report, extra: true },
      { ...report, category: undefined },
      { ...report, id: "04d89dab-952c-1188-bef5-14ca7addea78" },
      { ...report, id: "04d89dab-952c-4188-7ef5-14ca7addea78" },
      { ...report, id: report.id + "\n" },
      { ...report, tool: "" },
      { ...report, tool: "test/path" },
      { ...report, tool: "test\n" },
      { ...report, tool: "a".repeat(65) },
      { ...report, category: "other" },
      { ...report, summary: null },
      { ...report, summary: " \t\n" },
      { ...report, summary: "😺".repeat(251) },
      { ...report, detail: "" },
      { ...report, detail: "a".repeat(4_001) },
      { ...report, suggestion: 1 },
      { ...report, suggestion: "a".repeat(2_001) },
      { ...report, version: "1.0" },
      { ...report, version: "1.0.0 and more" },
      { ...report, version: `${"1".repeat(100)}.0.0` },
    ];
    const responses = await Promise.all(invalid.map((body) => submit(body)));
    expect(responses.map(({ status }) => status)).toEqual(
      invalid.map(() => 400),
    );
    await expect(rawSubmit(port, "{malformed")).resolves.toBe(400);
    await expect(
      submit(report, { authorization, "content-type": "text/plain" }),
    ).resolves.toMatchObject({ status: 415 });
    await expect(
      submit({ ...report, summary: "a".repeat(48 * 1024) }),
    ).resolves.toMatchObject({ status: 413 });
    await expect(rawSubmit(port, "a".repeat(48 * 1024 + 1))).resolves.toBe(413);
    expect(inbox.list()).toEqual([]);

    for (const category of [
      "bug",
      "improvement",
      "feature_request",
      "uncategorized",
    ]) {
      const id = randomUUID();
      const result = await submit({
        id,
        tool: "a".repeat(64),
        category,
        summary: "😺".repeat(250),
        ...(category === "bug"
          ? {
              detail: "😺".repeat(2_000),
              suggestion: "😺".repeat(1_000),
              version: "1.135.0+dev.1797839532843.e27fb7fc",
            }
          : {}),
      });
      expect(result).toMatchObject({ status: 200, body: { id } });
      expect(result.headers["set-cookie"]).toBeUndefined();
    }
    expect(inbox.list()).toHaveLength(4);
  });

  it("does not acknowledge a concurrent retry until the Inbox write succeeds", async () => {
    const { submit, directory, inbox } = await startHarness();
    const target = path.join(directory, "inbox.json");
    // Atomic rename cannot replace a directory. Break the real write, not the handler.
    await fs.mkdir(target, { recursive: true });
    const failed = await Promise.all([submit(), submit()]);
    expect(failed.map(({ status }) => status)).toEqual([500, 500]);
    expect(inbox.list()).toEqual([]);

    await fs.rmdir(target);
    const retry = await Promise.all([submit(), submit()]);
    for (const response of retry) {
      expect(response).toMatchObject({ status: 200, body: { id: report.id } });
    }
    expect(inbox.list()).toHaveLength(1);
    const reopened = await openInboxStore({ directory });
    expect(await reopened.addFeedback(report, 2)).toBe(false);
    expect(reopened.list()).toHaveLength(1);
  });
});

it("makes feedback visible to the owner in the Inbox and backlog without granting the sender access", async () => {
  const root = await tempDir();
  const port = await freePort();
  const origin = `https://localhost:${port}`;
  const tokenFile = path.join(root, "feedback.key");
  await Promise.all([
    fs.mkdir(path.join(root, "project")),
    fs.writeFile(path.join(root, "server.crt"), certificate.cert),
    fs.writeFile(path.join(root, "server.key"), certificate.key, {
      mode: 0o600,
    }),
    fs.writeFile(tokenFile, "a".repeat(31), { mode: 0o600 }),
  ]);
  const config = parseAssistantServerConfig(
    {
      schemaVersion: 1,
      dataRoot: "data",
      feedbackToken: { file: "feedback.key" },
      listen: { host: "127.0.0.1", port },
      publicOrigins: [origin],
      tls: { certFile: "server.crt", keyFile: "server.key" },
      sessionCapacityGuard: false,
      defaultModel: { providerId: "local", modelId: "fixture" },
      providers: [
        {
          type: "openai-compatible",
          id: "local",
          baseURL: "http://127.0.0.1:9/v1",
          noAuth: true,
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
  const pushTransport = vi.fn(async () => ({ status: 201 }));
  const start = () =>
    startAssistantService({ config, log: () => undefined, pushTransport });
  await expect(start()).rejects.toThrow("feedbackToken");
  await fs.writeFile(tokenFile, `${TOKEN}\n`);
  const service = await start();
  cleanup.push(() => service.close());
  const { code } = service.server.store.createPairing();
  const request = (
    path: string,
    input: Pick<
      Parameters<typeof httpsRequest>[0],
      "method" | "body" | "headers"
    > = {},
  ) => httpsRequest({ port, ca: certificate.cert, path, ...input });
  const paired = await request("/api/auth/pairings/redeem", {
    method: "POST",
    body: { code },
    headers: { origin },
  });
  expect(paired.status).toBe(201);
  const cookie = sessionCookieFrom(paired);
  const subscriber = createTestPushSubscriber();
  await expect(
    request("/api/push/subscription", {
      method: "PUT",
      body: subscriber.subscription,
      headers: { origin, cookie },
    }),
  ).resolves.toMatchObject({ status: 200 });
  await expect(
    request(FEEDBACK_PATH, {
      method: "POST",
      body: report,
      headers: { cookie },
    }),
  ).resolves.toMatchObject({ status: 403 });
  const summary = "Literal <b>feedback</b>, not rendered markup";
  await expect(
    request(FEEDBACK_PATH, {
      method: "POST",
      body: { ...report, summary },
      headers: { authorization },
    }),
  ).resolves.toMatchObject({ status: 200, body: { id: report.id } });
  await expect(
    request("/api/inbox", { headers: { authorization } }),
  ).resolves.toMatchObject({ status: 401 });
  const inbox = await request("/api/inbox", { headers: { cookie } });
  expect(inbox).toMatchObject({
    status: 200,
    body: {
      unread: 1,
      entries: [
        {
          kind: "feedback_received",
          title: `Bug report: ${report.tool}`,
          body: summary,
        },
      ],
    },
  });
  expect((inbox.body as { entries: unknown[] }).entries).toHaveLength(1);
  await expect(
    request("/api/improvements", { headers: { authorization } }),
  ).resolves.toMatchObject({ status: 401 });
  await request(FEEDBACK_PATH, {
    method: "POST",
    headers: { authorization },
    body: {
      ...report,
      summary: "changed retry",
      detail: "What happened",
      suggestion: "Do this",
      version: "1.2.3",
    },
  });
  const backlog = await request("/api/improvements", { headers: { cookie } });
  expect(backlog.body).toMatchObject({
    candidates: [
      {
        title: summary,
        evidence: [
          {
            kind: "feedback",
            id: report.id,
            summary,
            detail: "What happened",
            suggestion: "Do this",
            version: "1.2.3",
          },
        ],
        decisions: [],
      },
    ],
  });
  expect(
    (backlog.body as { candidates: [{ evidence: unknown[] }] }).candidates[0]
      .evidence,
  ).toHaveLength(1);
  const [{ id }] = (backlog.body as { candidates: [{ id: string }] })
    .candidates;
  const reopen = (reason: unknown, headers: Record<string, string>) =>
    request(`/api/improvements/${id}/reopen`, {
      method: "POST",
      headers: { origin, ...headers },
      body: { reason },
    });
  await expect(
    reopen("Still broken", { authorization }),
  ).resolves.toMatchObject({ status: 401 });
  await expect(reopen(" ", { cookie })).resolves.toMatchObject({ status: 400 });
  await expect(reopen("Still broken", { cookie })).resolves.toMatchObject({
    status: 409,
    body: { error: "improvement_not_decided" },
  });
  const approve = `/api/improvements/${id}/approve`;
  const body = { approved: true, objective: "Owner instructions" };
  await expect(
    request(approve, {
      method: "POST",
      headers: { origin, authorization },
      body,
    }),
  ).resolves.toMatchObject({ status: 401 });
  await expect(
    request(`/api/improvements/${id}/decision`, {
      method: "POST",
      headers: { origin, cookie },
      body: { decision: "build", reason: "Reproduced" },
    }),
  ).resolves.toMatchObject({ status: 200 });
  await expect(
    request(approve, { method: "POST", headers: { origin, cookie }, body }),
  ).resolves.toMatchObject({ status: 409 });
  expect(pushTransport).not.toHaveBeenCalled();

  // Reopen the same data with tasks enabled. Stop at clone preparation: this
  // exercises the real task runner and store without ever contacting GitHub.
  await service.close();
  // One that automatic work left to the owner, its task since deleted.
  const file = path.join(serverTasksDirectory(config), "improvements.json");
  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  const asked = {
    id: randomUUID(),
    title: "Distinctive finding",
    evidence: [{ ...report, id: randomUUID(), kind: "feedback", at: 1 }],
    decisions: [
      {
        decision: "defer",
        reason: "Product decision",
        question: "Which one?",
        options: ["This", "That"],
        at: 7,
      },
    ],
    taskId: "0123456789ab",
    objective: "Check it",
  };
  // First in the file: listed after the newer one.
  stored.candidates.unshift(asked);
  await fs.writeFile(file, JSON.stringify(stored));
  const workspace = taskWorkspace.createTaskWorkspaces;
  const prepare = vi.fn().mockRejectedValue(new Error("offline fixture"));
  const stub = vi
    .spyOn(taskWorkspace, "createTaskWorkspaces")
    .mockImplementation((options) => ({ ...workspace(options), prepare }));
  cleanup.push(async () => {
    stub.mockRestore();
  });
  const restarted = await startAssistantService({
    config: { ...config, projectsRoot: path.join(root, "clones") },
    log: () => undefined,
  });
  cleanup.push(() => restarted.close());
  const withToken = (route: string, body: unknown) =>
    request(`/api/feedback/${route}`, {
      method: "POST",
      headers: { authorization },
      body,
    });
  expect((await withToken("decisions", {})).body).toEqual({
    decisions: [
      {
        id: asked.id,
        askedAt: 7,
        kind: "feedback",
        title: asked.title,
        reason: "Product decision",
        question: "Which one?",
        options: ["This", "That"],
        feedbackIds: [asked.evidence[0]!.id],
      },
    ],
  });
  const reply = { id: asked.id, askedAt: 7, answer: "This" };
  expect(await withToken("answer", reply)).toMatchObject({ status: 200 });
  expect(await withToken("answer", reply)).toMatchObject({ status: 409 });
  expect((await withToken("decisions", {})).body).toEqual({ decisions: [] });
  expect(
    (await request("/api/improvements", { headers: { cookie } })).body,
  ).toMatchObject({
    candidates: [
      {},
      { decisions: [{}, { decision: "reopen", reason: "This" }] },
    ],
  });
  const submit = (payload: unknown) =>
    request(approve, {
      method: "POST",
      headers: { origin, cookie },
      body: payload,
    });
  await expect(submit({ ...body, approved: false })).resolves.toMatchObject({
    status: 400,
  });
  await expect(
    submit({ ...body, repository: "https://example.org/other" }),
  ).resolves.toMatchObject({ status: 400 });
  const [first, second] = await Promise.all([submit(body), submit(body)]);
  expect(first.status).toBe(200);
  expect(second.body).toEqual(first.body);
  const { taskId } = first.body as { taskId: string };
  const tasks = await request("/api/tasks", { headers: { cookie } });
  expect(tasks.body).toMatchObject({
    tasks: [
      {
        id: taskId,
        objective: body.objective,
        manualPublishOnly: true,
        repository: expect.stringContaining("reefbarman/agentlink"),
      },
    ],
  });
  await expect(
    submit({ ...body, objective: "Different work" }),
  ).resolves.toMatchObject({ status: 409 });
  await expect(
    request(`/api/tasks/${taskId}`, {
      method: "DELETE",
      headers: { origin, cookie },
    }),
  ).resolves.toMatchObject({ status: 200 });
  await expect(submit(body)).resolves.toMatchObject({
    status: 200,
    body: { taskId },
  });
  expect(
    (await request("/api/tasks", { headers: { cookie } })).body,
  ).toMatchObject({ tasks: [] });

  // Its task is gone, so the owner can put it back in the queue.
  const candidate = async () =>
    (
      (await request("/api/improvements", { headers: { cookie } })).body as {
        candidates: [Record<string, unknown>];
      }
    ).candidates[0];
  expect(await candidate()).toMatchObject({ taskId, canReopen: true });
  await expect(reopen(" Still broken ", { cookie })).resolves.toMatchObject({
    status: 200,
  });
  const statuses = await request("/api/feedback/status", {
    method: "POST",
    headers: { authorization },
    body: { ids: [randomUUID(), report.id.toUpperCase()] },
  });
  expect(statuses.body).toEqual({
    statuses: [{ id: report.id, state: "waiting", reason: "Still broken" }],
  });
  const reopened = await candidate();
  expect(reopened).toMatchObject({
    decisions: [
      { decision: "build" },
      { decision: "reopen", reason: "Still broken" },
    ],
  });
  for (const key of ["taskId", "objective", "canReopen"])
    expect(reopened).not.toHaveProperty(key);
});

it("matches the client credential length and character rules", () => {
  expect(validateFeedbackToken("@".repeat(32))).toHaveLength(32);
  expect(validateFeedbackToken("x".repeat(512))).toHaveLength(512);
  for (const token of [
    "x".repeat(31),
    "x".repeat(513),
    ` ${TOKEN}`,
    `é${TOKEN}`,
  ]) {
    expect(() => validateFeedbackToken(token)).toThrow("feedbackToken");
  }
});
