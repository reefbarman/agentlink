import { describe, expect, it, vi } from "vitest";

import {
  hasCodexSoundPermission,
  runCodexSoundTask,
  type RunCodexSoundTaskOptions,
} from "./codexSoundClient.js";

const TASK_ID = `ag_${"a".repeat(32)}`;
const WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WAVE"),
  Buffer.alloc(8),
]);
const STATE = Buffer.from("latents");
const REQUEST = { caption: { description: "Door slam" }, seconds: 2 };

type Reply = Record<string, unknown> | number | Error;

const pending = {
  content: [
    {
      type: "text",
      text: `Task ID: ${TASK_ID}\nStatus: pending\nRetry after: 5 seconds`,
    },
  ],
  structuredContent: null,
};

function link(name: string, mimeType: string, host = "sdmntprwest") {
  return {
    type: "resource_link",
    uri: `sediment://${name}`,
    name,
    mimeType,
    _meta: {
      "openai/downloadUrl": `https://${host}.oaiusercontent.com/${name}?sig=secret`,
    },
  };
}

const completed = {
  content: [
    { type: "text", text: `Task ID: ${TASK_ID}\nStatus: completed` },
    link("clip.wav", "audio/wav"),
    link("clip.dat", "application/octet-stream"),
  ],
};

/** Fake endpoint: `replies` answers tools/call in order. */
function endpoint(
  replies: Reply[],
  options: { initializeStatuses?: number[]; onCall?: () => void } = {},
) {
  const calls: Array<{ name: string; arguments: unknown }> = [];
  const downloads: Array<{ url: string; init?: RequestInit }> = [];
  const tokens: Array<string | null> = [];
  const initializeStatuses = [...(options.initializeStatuses ?? [])];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://chatgpt.com/")) {
      downloads.push({ url, init });
      return new Response(url.includes(".wav") ? WAV : STATE);
    }
    expect(init?.redirect).toBe("error");
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const message = JSON.parse(String(init.body));
    if (message.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize") {
      tokens.push(new Headers(init.headers).get("authorization"));
      const status = initializeStatuses.shift();
      if (status) return new Response("no", { status });
      return reply({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      });
    }
    calls.push(message.params);
    options.onCall?.();
    const next = replies.shift();
    if (next === undefined) throw new Error("unexpected call");
    if (next instanceof Error) throw next;
    if (typeof next === "number") return new Response("no", { status: next });
    return reply(next);
  }) as typeof fetch;
  return { fetchImpl, calls, downloads, tokens };
}

function run(
  fake: ReturnType<typeof endpoint>,
  overrides: Partial<RunCodexSoundTaskOptions> = {},
) {
  return runCodexSoundTask({
    auth: { bearerToken: "first", accountId: "account" },
    refreshAuth: async () => ({ bearerToken: "second", accountId: "account" }),
    task: { request: REQUEST },
    timeoutMs: 60_000,
    fetch: fake.fetchImpl,
    sleep: async () => undefined,
    ...overrides,
  });
}

describe("runCodexSoundTask", () => {
  it("submits once, polls the task and downloads both files without the login", async () => {
    const fake = endpoint([pending, pending, completed]);
    const events: string[] = [];
    const outcome = await run(fake, {
      onAccepted: async (id) => void events.push(`accepted ${id}`),
      onWaiting: () => events.push("waiting"),
    });

    expect(outcome).toMatchObject({ status: "completed", taskId: TASK_ID });
    expect(outcome).toHaveProperty("wav", WAV);
    expect(outcome).toHaveProperty("state", STATE);
    expect(events).toEqual([`accepted ${TASK_ID}`, "waiting", "waiting"]);
    expect(fake.calls).toEqual([
      { name: "sound.generate_audio", arguments: REQUEST },
      { name: "sound.get_audio_result", arguments: { task_id: TASK_ID } },
      { name: "sound.get_audio_result", arguments: { task_id: TASK_ID } },
    ]);
    expect(fake.downloads).toHaveLength(2);
    for (const { init } of fake.downloads) {
      expect(init?.headers).toBeUndefined();
      expect(init?.redirect).toBe("error");
    }
  });

  it.each([
    ["a server error", 503, true],
    ["a dropped connection", new Error("socket closed"), true],
    ["a rejected login", 401, false],
    ["a rate limit", 429, false],
  ])(
    "never resubmits after %s",
    async (_label, reply: number | Error, mayHaveSubmitted) => {
      const fake = endpoint([reply]);
      await expect(run(fake)).rejects.toMatchObject({
        name: "CodexSoundError",
        mayHaveSubmitted,
      });
      expect(fake.calls).toHaveLength(1);
    },
  );

  it("refreshes an expired login before submitting", async () => {
    const fake = endpoint([completed], { initializeStatuses: [401] });
    await expect(run(fake)).resolves.toMatchObject({ status: "completed" });
    expect(fake.tokens).toEqual(["Bearer first", "Bearer second"]);
    expect(fake.calls).toHaveLength(1);
  });

  it("reports that nothing was generated when it cannot connect", async () => {
    const fake = endpoint([], { initializeStatuses: [403] });
    await expect(run(fake)).rejects.toMatchObject({
      mayHaveSubmitted: false,
      httpStatus: 403,
    });
    expect(fake.calls).toEqual([]);
  });

  it("recovers a clip by task ID, retrying only the lookup", async () => {
    const fake = endpoint([503, 401, completed]);
    const onAccepted = vi.fn();
    await expect(
      run(fake, { task: { taskId: TASK_ID }, onAccepted }),
    ).resolves.toMatchObject({ status: "completed", taskId: TASK_ID });
    expect(new Set(fake.calls.map((call) => call.name))).toEqual(
      new Set(["sound.get_audio_result"]),
    );
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("returns the task ID when the wait runs out", async () => {
    const fake = endpoint([pending, pending]);
    await expect(run(fake, { timeoutMs: 6_000 })).resolves.toMatchObject({
      status: "pending",
      taskId: TASK_ID,
    });
  });

  it("keeps the task ID when stopped during the submission", async () => {
    const controller = new AbortController();
    const fake = endpoint([pending], { onCall: () => controller.abort() });
    const onAccepted = vi.fn(async () => undefined);
    await expect(
      run(fake, { signal: controller.signal, onAccepted }),
    ).resolves.toMatchObject({ status: "pending", taskId: TASK_ID });
    expect(onAccepted).toHaveBeenCalledWith(TASK_ID);
    expect(fake.calls).toHaveLength(1);
  });

  it("submits nothing when already stopped", async () => {
    const fake = endpoint([]);
    await expect(
      run(fake, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ mayHaveSubmitted: false });
    expect(fake.calls).toEqual([]);
  });

  it("reports service failures without signed links", async () => {
    const fake = endpoint([
      {
        isError: true,
        content: [
          {
            type: "text",
            text: "duration_exceeded, see https://example.com/?sig=secret",
          },
        ],
      },
    ]);
    const outcome = await run(fake);
    expect(outcome).toMatchObject({
      status: "failed",
      message: "duration_exceeded, see [link removed]",
    });
  });

  it("does not treat a failed status check as a failed clip", async () => {
    const lookupError = {
      isError: true,
      content: [{ type: "text", text: "Internal error" }],
    };
    await expect(run(endpoint([pending, lookupError]))).resolves.toMatchObject({
      status: "unknown",
      taskId: TASK_ID,
    });
    const taskFailed = {
      isError: true,
      content: [{ type: "text", text: `Task ID: ${TASK_ID}\nStatus: failed` }],
    };
    await expect(run(endpoint([pending, taskFailed]))).resolves.toMatchObject({
      status: "failed",
      taskId: TASK_ID,
    });
  });

  it.each(["evil", "sdmnt.evil"])(
    "refuses to download from an unexpected host (%s)",
    async (host) => {
      const fake = endpoint([
        {
          content: [
            { type: "text", text: `Task ID: ${TASK_ID}\nStatus: completed` },
            link("clip.wav", "audio/wav", host),
          ],
        },
      ]);
      await expect(run(fake)).resolves.toMatchObject({
        status: "download_failed",
        taskId: TASK_ID,
      });
      expect(fake.downloads).toEqual([]);
    },
  );
});

describe("hasCodexSoundPermission", () => {
  const token = (claims: unknown) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

  it("reads the permissions listed in the login token", () => {
    expect(
      hasCodexSoundPermission(token({ scp: ["api.connectors.invoke"] })),
    ).toBe(true);
    expect(hasCodexSoundPermission(token({ scope: "openid email" }))).toBe(
      false,
    );
    expect(hasCodexSoundPermission(token({}))).toBeUndefined();
    expect(hasCodexSoundPermission("opaque")).toBeUndefined();
  });
});
