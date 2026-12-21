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
  feedbackOrigin,
  postFeedback,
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
  feedback: "A file read was incomplete.\n/Users/secret/private.txt",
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

it("saves first, queues only new scoped IDs offline, and retries the same redacted report after restart", async () => {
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
    summary: "A file read was incomplete.",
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

it("requires a bare HTTPS origin", () => {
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
