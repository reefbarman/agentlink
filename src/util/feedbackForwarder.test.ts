import { randomUUID } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:https";
import { pinFeedbackNode, submitWithNode } from "./feedbackNode.js";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureBrowserGatewayLocalCertificateAuthority } from "../browser-gateway/helper/localCertificateAuthority.js";
import {
  answerFeedbackDecision,
  feedbackOrigin,
  getFeedbackDecisions,
  getFeedbackStatus,
  onFeedbackStatusChanged,
  postFeedback,
  sendableFeedback,
  startFeedbackForwarder,
} from "./feedbackForwarder.js";
import {
  appendFeedback,
  deleteFeedback,
  readFeedback,
} from "./feedbackStore.js";

const projectId = "project-1234567890abcdef";
const entry = {
  workspace: projectId,
  timestamp: "2026-12-01",
  extension_version: "dev",
  session_id: "private-session",
  tool_name: "read_file",
  feedback: "A file read was incomplete.\n/Users/sam/notes.txt",
  tool_params: "private input",
  tool_result_summary: "private result",
  category: "bug" as const,
};
const destination = {
  origin: "https://assistant.invalid",
  token: randomUUID(),
  queueId: randomUUID(),
};
let root: string;
let worker: ReturnType<typeof startFeedbackForwarder>;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "feedback-outbox-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
});
afterEach(() => {
  worker?.dispose();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("saves first, queues only new scoped IDs offline, and retries the same report after restart", async () => {
  appendFeedback(entry);
  const warn = vi.fn();
  const send = vi
    .fn<typeof postFeedback>()
    .mockRejectedValueOnce(
      Object.assign(new Error(destination.token), { code: "CERT_HAS_EXPIRED" }),
    )
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const options = {
    root,
    projectId,
    destination,
    warn,
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses: [] }),
  };
  worker = startFeedbackForwarder(options);
  await worker.flush();
  appendFeedback({ ...entry, workspace: undefined });
  appendFeedback({ ...entry, workspace: "other" });
  const report = appendFeedback(entry);
  expect(readFeedback().at(-1)?.id).toBe(report.id);
  await worker.flush();
  expect(send).toHaveBeenCalledTimes(1);
  const payload = {
    id: report.id,
    tool: "read_file",
    summary: "A file read was incomplete. /Users/sam/notes.txt",
    detail: entry.feedback,
    category: "bug",
  };
  expect(send.mock.calls[0]?.[1]).toEqual(payload);
  expect(warn).toHaveBeenCalledWith(
    "Feedback delivery pending (TLS certificate or handshake). AgentLink will retry automatically.",
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain(destination.token);
  const dir = path.join(root, destination.queueId);
  expect(fs.readdirSync(dir)).toEqual([report.id]);
  expect(fs.statSync(path.join(dir, report.id)).size).toBe(0);
  worker.dispose();
  worker = startFeedbackForwarder(options);
  await worker.flush();
  expect(fs.readdirSync(dir)).toEqual([report.id]);
  await worker.flush();
  expect(send.mock.calls.map((call) => call[1])).toEqual([
    payload,
    payload,
    payload,
  ]);
  expect(fs.readdirSync(dir)).toEqual([]);
  expect(readFeedback()).toHaveLength(4);
});

it("does not replay to a new connection or resend a deleted report", async () => {
  const send = vi.fn<typeof postFeedback>().mockResolvedValue(false);
  const options = {
    root,
    projectId,
    destination,
    warn: vi.fn(),
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses: [] }),
  };
  worker = startFeedbackForwarder(options);
  await worker.flush();
  const report = appendFeedback(entry);
  await worker.flush();
  worker.dispose();
  worker = startFeedbackForwarder({
    ...options,
    destination: {
      ...destination,
      queueId: randomUUID(),
      origin: "https://other.invalid",
    },
  });
  await worker.flush();
  worker.dispose();
  deleteFeedback({ ids: [report.id] });
  worker = startFeedbackForwarder(options);
  await worker.flush();
  expect(send).toHaveBeenCalledTimes(1);
});

it("sends only the earlier reports the user picked, from any project, and survives a restart", async () => {
  const unpicked = appendFeedback(entry);
  const earlier = appendFeedback(entry);
  const other = appendFeedback({ ...entry, workspace: "project-other" });
  appendFeedback({ ...entry, feedback: " " });
  expect(
    sendableFeedback(projectId).map(({ payload, local }) => [
      payload.id,
      local,
    ]),
  ).toEqual([
    [other.id, false],
    [earlier.id, true],
    [unpicked.id, true],
  ]);
  const send = vi
    .fn<typeof postFeedback>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const options = {
    root,
    projectId,
    destination,
    warn: vi.fn(),
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses: [] }),
  };
  worker = startFeedbackForwarder(options);
  await worker.flush();
  worker.send([earlier.id, other.id, other.id, "../../escape"]);
  await worker.flush();
  worker.dispose();
  worker.send([unpicked.id]);
  worker = startFeedbackForwarder(options);
  await worker.flush();
  const delivered = send.mock.calls.slice(1).map((call) => call[1].id);
  expect(new Set(delivered)).toEqual(new Set([earlier.id, other.id]));
  expect(delivered).toHaveLength(2);
  expect(JSON.stringify(send.mock.calls)).not.toContain("private");
  expect(fs.readdirSync(path.join(root, destination.queueId))).toEqual([]);
});

it("continues after a permanent rejection, including saves during delivery", async () => {
  const warn = vi.fn();
  const send = vi
    .fn<typeof postFeedback>()
    .mockImplementationOnce(async () => {
      appendFeedback(entry);
      return "rejected" as const;
    })
    .mockResolvedValue(true);
  worker = startFeedbackForwarder({
    root,
    projectId,
    destination,
    warn,
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses: [] }),
  });
  await worker.flush();
  appendFeedback(entry);
  await worker.flush();
  expect(send).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledOnce();
  expect(fs.readdirSync(path.join(root, destination.queueId))).toEqual([]);
});

it("only retries the unsupported constraint error via the approved Node, with TLS and matching receipt", async () => {
  const cert = await ensureBrowserGatewayLocalCertificateAuthority({
    rootDir: root,
  });
  const node = await pinFeedbackNode(process.execPath);
  const seen: string[] = [];
  const server = createServer(
    { cert: cert.certificatePem, key: cert.privateKeyPem },
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const id = JSON.parse(body).id;
      seen.push(id);
      res.end(JSON.stringify({ id: seen.length === 1 ? "other" : id }));
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const target = {
      ...destination,
      node,
      origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ca: cert.caCertificatePem,
    };
    const payload = {
      id: randomUUID(),
      tool: "agentlink",
      category: "bug" as const,
      summary: "test",
    };
    const signal = AbortSignal.timeout(15000);
    await expect(
      submitWithNode(
        { ...target, node: { ...node, sha256: "wrong" } },
        payload,
        signal,
      ),
    ).resolves.toBe("changed");
    await expect(
      submitWithNode({ ...target, ca: "invalid" }, payload, signal),
    ).rejects.toThrow();
    const send = vi
      .fn<typeof postFeedback>()
      .mockRejectedValueOnce(
        Object.assign(new Error("other"), { code: "UNSPECIFIED" }),
      )
      .mockRejectedValue(
        Object.assign(new Error("unsupported name constraint type"), {
          code: "UNSPECIFIED",
        }),
      );
    worker = startFeedbackForwarder({
      root,
      projectId,
      destination: target,
      active: () => true,
      warn: vi.fn(),
      send,
      status: async () => JSON.stringify({ statuses: [] }),
      ask: async () => "unsupported",
    });
    await worker.flush();
    const report = appendFeedback(entry);
    await worker.flush();
    expect(seen).toEqual([]);
    await worker.flush();
    expect(seen).toEqual([report.id]);
    await worker.flush();
    expect(seen).toEqual([report.id, report.id]);
    expect(fs.readdirSync(path.join(root, destination.queueId))).toEqual([]);
  } finally {
    server.close();
  }
}, 30000);

it("only permits canonical private IPv4 LAN origins for HTTP and requires consent", async () => {
  for (const host of [
    "10.0.0.1",
    "172.16.1.1",
    "172.31.0.2",
    "192.168.50.160",
  ]) {
    const origin = `http://${host}:8445`;
    expect(feedbackOrigin(origin)).toBe(origin);
  }
  for (const host of [
    "10.attacker.test",
    "192.168.1.1.example.org",
    "172.32.0.1",
    "10.1",
    "127.0.0.1",
    "169.254.169.254",
    "8.8.8.8",
    "10.0.0.2/path",
  ])
    expect(feedbackOrigin(`http://${host}`)).toBeUndefined();
  await expect(
    postFeedback(
      { ...destination, origin: "http://10.0.0.1" },
      { id: randomUUID(), tool: "agentlink", category: "bug", summary: "test" },
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow("invalid destination");
});

it("polls scoped IDs once per five minutes and clears only matching completed reports", async () => {
  const [merged, closed, declined, missing] = Array.from(
    { length: 4 },
    () => appendFeedback(entry).id,
  );
  const foreign = appendFeedback({ ...entry, workspace: "other" }).id;
  const status = vi.fn(async () =>
    JSON.stringify({
      statuses: [
        { id: merged, state: "merged" },
        { id: closed, state: "closed" },
        { id: declined, state: "declined", reason: "Not reproducible" },
      ],
    }),
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    worker = startFeedbackForwarder({
      root,
      projectId,
      destination,
      warn: vi.fn(),
      active: () => true,
      status,
    });
    await Promise.all([worker.poll(), worker.poll()]);
    await worker.poll();
    expect(status).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledWith(
      destination,
      { ids: [merged, closed, declined, missing] },
      expect.any(AbortSignal),
    );
    expect(readFeedback().map((r) => r.id)).toEqual([
      declined,
      missing,
      foreign,
    ]);
    expect(getFeedbackStatus(declined)?.reason).toBe("Not reproducible");
    vi.setSystemTime(Date.now() + 300000);
    await worker.poll();
    expect(status).toHaveBeenCalledTimes(2);
    await worker.flush();
  } finally {
    vi.useRealTimers();
  }
});

it("lists what Assistant wants decided and sends the answer back over the same connection", async () => {
  const cert = await ensureBrowserGatewayLocalCertificateAuthority({
    rootDir: root,
  });
  const waiting = {
    id: randomUUID(),
    askedAt: 7,
    kind: "feedback",
    title: "A report",
    reason: "Needs a product decision",
    question: "Which one?",
    options: ["This", "That"],
    feedbackIds: [randomUUID()],
  };
  const replies: [number, unknown][] = [
    [200, { decisions: [{ ...waiting, later: "ignored" }] }],
    [500, {}],
    [409, {}],
    // The refused answer makes it look again.
    [200, { decisions: [waiting] }],
    [200, { id: waiting.id }],
  ];
  const requests: unknown[] = [];
  const server = createServer(
    { cert: cert.certificatePem, key: cert.privateKeyPem },
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push([req.url, req.headers.authorization, JSON.parse(body)]);
      const [code, reply] = replies.shift()!;
      res.writeHead(code).end(JSON.stringify(reply));
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const onDecisions = vi.fn();
  try {
    worker = startFeedbackForwarder({
      root,
      projectId,
      destination: {
        ...destination,
        origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
        ca: cert.caCertificatePem,
      },
      warn: vi.fn(),
      active: () => true,
      status: async () => JSON.stringify({ statuses: [] }),
      onDecisions,
    });
    await worker.poll();
    expect(onDecisions).toHaveBeenLastCalledWith([waiting]);
    expect(getFeedbackDecisions()).toEqual([waiting]);
    const answer = () => answerFeedbackDecision(waiting.id, 7, "This");
    await expect(answer()).rejects.toThrow("Could not send your answer");
    await expect(answer()).rejects.toThrow("changed or was already answered");
    await vi.waitFor(() => expect(onDecisions).toHaveBeenCalledTimes(2));
    expect(getFeedbackDecisions()).toEqual([waiting]);
    await answer();
    expect(getFeedbackDecisions()).toEqual([]);
    const bearer = `Bearer ${destination.token}`;
    const sent = { id: waiting.id, askedAt: 7, answer: "This" };
    expect(requests).toEqual([
      ["/api/feedback/decisions", bearer, {}],
      ["/api/feedback/answer", bearer, sent],
      ["/api/feedback/answer", bearer, sent],
      ["/api/feedback/decisions", bearer, {}],
      ["/api/feedback/answer", bearer, sent],
    ]);
    worker.dispose();
    await expect(answer()).rejects.toThrow("forwarding is off");
  } finally {
    server.close();
    await once(server, "close");
  }
}, 20000);

it("shows no decisions from an older Assistant or a malformed reply", async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce("unsupported")
    .mockResolvedValueOnce(JSON.stringify({ decisions: [{ id: "x" }] }))
    .mockResolvedValue("unsupported");
  const onDecisions = vi.fn();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    worker = startFeedbackForwarder({
      root,
      projectId,
      destination,
      warn: vi.fn(),
      active: () => true,
      status: async () => JSON.stringify({ statuses: [] }),
      ask,
      onDecisions,
    });
    await worker.poll();
    vi.setSystemTime(Date.now() + 300000);
    await worker.poll();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(onDecisions.mock.calls).toEqual([[[]]]);
    expect(getFeedbackDecisions()).toEqual([]);
    await expect(
      answerFeedbackDecision(randomUUID(), 1, "Yes"),
    ).rejects.toThrow("did not accept the answer");
  } finally {
    vi.useRealTimers();
  }
});

it("sends other projects' reports saved elsewhere once each, and clears them, only when all projects are on", async () => {
  // Saved before this window started, or by another one: no event here.
  const foreign = appendFeedback({ ...entry, workspace: "other" }).id;
  const unsendable = appendFeedback({
    ...entry,
    workspace: "other",
    feedback: " ",
  }).id;
  const own = appendFeedback(entry).id;
  const send = vi.fn<typeof postFeedback>().mockResolvedValue(true);
  const status = vi.fn(async () =>
    JSON.stringify({ statuses: [{ id: foreign, state: "merged" }] }),
  );
  const options = {
    root,
    projectId,
    destination: { ...destination, allProjects: true as const },
    warn: vi.fn(),
    active: () => true,
    send,
    status,
  };
  worker = startFeedbackForwarder({ ...options, destination });
  await worker.flush();
  worker.dispose();
  expect(send).not.toHaveBeenCalled();

  status.mockResolvedValueOnce(JSON.stringify({ statuses: [] }));
  worker = startFeedbackForwarder(options);
  await worker.flush();
  await worker.poll();
  await worker.flush();
  worker.dispose();
  expect(send.mock.calls.map((call) => call[1].id)).toEqual([foreign]);
  expect(fs.readdirSync(path.join(root, destination.queueId))).toEqual([]);

  // Its receipt survives a restart, and the finished report is cleared.
  worker = startFeedbackForwarder(options);
  await worker.flush();
  await worker.poll();
  expect(send).toHaveBeenCalledOnce();
  expect(status).toHaveBeenLastCalledWith(
    options.destination,
    { ids: [foreign, unsendable, own] },
    expect.any(AbortSignal),
  );
  expect(readFeedback().map((report) => report.id)).toEqual([unsendable, own]);
});

it("shows which reports in scope could not be sent, at once and after a restart", async () => {
  const withheld = { ...entry, feedback: " " };
  const foreign = appendFeedback({ ...withheld, workspace: "other" }).id;
  const send = vi.fn<typeof postFeedback>().mockResolvedValue(true);
  let statuses: object[] = [];
  const options = {
    root,
    projectId,
    destination,
    warn: vi.fn(),
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses }),
    ask: async () => "unsupported",
  };
  worker = startFeedbackForwarder(options);
  await worker.flush();
  await worker.poll();
  const changed = vi.fn();
  const subscription = onFeedbackStatusChanged(changed);
  const own = appendFeedback(withheld).id;
  const sent = appendFeedback(entry).id;
  await worker.flush();
  await worker.flush();
  subscription.dispose();
  expect(changed).toHaveBeenCalledOnce();
  expect(getFeedbackStatus(own)?.state).toBe("not_sent");
  expect(getFeedbackStatus(sent)).toBeUndefined();
  expect(getFeedbackStatus(foreign)).toBeUndefined();
  expect(send.mock.calls.map((call) => call[1].id)).toEqual([sent]);
  worker.dispose();
  expect(getFeedbackStatus(own)).toBeUndefined();

  // Its queue entry is gone by now.
  worker = startFeedbackForwarder(options);
  await worker.poll();
  expect(getFeedbackStatus(own)?.state).toBe("not_sent");
  expect(getFeedbackStatus(foreign)).toBeUndefined();
  worker.dispose();

  // What Assistant says about a report it has wins.
  statuses = [{ id: own, state: "working" }];
  worker = startFeedbackForwarder(options);
  await worker.poll();
  expect(getFeedbackStatus(own)?.state).toBe("working");
  worker.dispose();

  // Assistant cannot claim it.
  statuses = [{ id: sent, state: "not_sent" }];
  worker = startFeedbackForwarder(options);
  await worker.poll();
  expect(getFeedbackStatus(sent)).toBeUndefined();
});

it("drops other projects' queued reports when all projects are turned off before delivery", async () => {
  appendFeedback({ ...entry, workspace: "other" });
  const send = vi.fn<typeof postFeedback>().mockResolvedValue(false);
  const options = {
    root,
    projectId,
    warn: vi.fn(),
    active: () => true,
    send,
    status: async () => JSON.stringify({ statuses: [] }),
  };
  worker = startFeedbackForwarder({
    ...options,
    destination: { ...destination, allProjects: true },
  });
  await worker.flush();
  worker.dispose();
  expect(send).toHaveBeenCalledOnce();
  const directory = path.join(root, destination.queueId);
  expect(fs.readdirSync(directory)).toHaveLength(1);
  worker = startFeedbackForwarder({ ...options, destination });
  await worker.flush();
  expect(send).toHaveBeenCalledOnce();
  expect(fs.readdirSync(directory)).toEqual([]);
});

it.each([403, 404])(
  "ignores a missing status endpoint (%i) and rejects an entire malformed response",
  async (code) => {
    const id = appendFeedback(entry).id;
    const cert = await ensureBrowserGatewayLocalCertificateAuthority({
      rootDir: root,
    });
    const seen: string[] = [];
    const server = createServer(
      { cert: cert.certificatePem, key: cert.privateKeyPem },
      (req, res) => {
        seen.push(req.url!);
        if (seen.length === 1) res.writeHead(code);
        res.end(
          JSON.stringify({
            statuses: [
              { id, state: "merged" },
              { id, state: "bogus" },
            ],
          }),
        );
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const warn = vi.fn();
      const options = {
        root,
        projectId,
        warn,
        active: () => true,
        destination: {
          ...destination,
          origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
          ca: cert.caCertificatePem,
        },
      };
      worker = startFeedbackForwarder(options);
      await worker.poll();
      expect(warn).not.toHaveBeenCalled();
      worker.dispose();
      worker = startFeedbackForwarder(options);
      await worker.poll();
      expect(seen).toEqual([
        "/api/feedback/status",
        "/api/feedback/decisions",
        "/api/feedback/status",
        "/api/feedback/decisions",
      ]);
      expect(warn).toHaveBeenCalledOnce();
      expect(readFeedback()[0]?.id).toBe(id);
    } finally {
      server.close();
    }
  },
);

it("requires a bare origin", () => {
  for (const input of [
    "http://example.org",
    "https://user:pass@example.org",
    "https://example.org/api",
    "https://example.org?key=1",
    "https://example.org/#fragment",
  ])
    expect(feedbackOrigin(input)).toBeUndefined();
  expect(feedbackOrigin("https://localhost:8443/")).toBe(
    "https://localhost:8443",
  );
});

it("uses verified TLS and bearer-only POST, never follows redirects, and requires a matching receipt", async () => {
  const cert = await ensureBrowserGatewayLocalCertificateAuthority({
    rootDir: root,
  });
  const payload = {
    id: randomUUID(),
    tool: "agentlink",
    category: "bug" as const,
    summary: "The reply went missing.",
  };
  const requests: unknown[] = [];
  const server = createServer(
    { cert: cert.certificatePem, key: cert.privateKeyPem },
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push([
        req.method,
        req.url,
        req.headers.authorization,
        req.headers.cookie,
        body,
      ]);
      if (requests.length === 1) res.writeHead(307, { location: "/other" });
      res.end(
        JSON.stringify({ id: requests.length === 2 ? "wrong" : payload.id }),
      );
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const target = {
      ...destination,
      origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ca: cert.caCertificatePem,
    };
    const signal = AbortSignal.timeout(5000);
    await expect(
      postFeedback({ ...target, ca: undefined }, payload, signal),
    ).rejects.toThrow();
    await expect(postFeedback(target, payload, signal)).rejects.toThrow(
      /^HTTP 307$/,
    );
    for (const expected of [false, true])
      expect(await postFeedback(target, payload, signal)).toBe(expected);
    expect(requests).toEqual(
      Array(3).fill([
        "POST",
        "/api/feedback",
        `Bearer ${destination.token}`,
        undefined,
        JSON.stringify(payload),
      ]),
    );
  } finally {
    server.close();
    await once(server, "close");
  }
}, 20000);
