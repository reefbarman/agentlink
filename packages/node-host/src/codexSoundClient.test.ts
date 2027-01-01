import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import {
  getCodexVoice,
  hasCodexSoundPermission,
  listCodexVoices,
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
    const message = JSON.parse(await new Response(init.body).text());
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

  // Uses the real fetch, because the resend happens inside it.
  it("sends a submission over the network only once after HTTP 421", async () => {
    const posts: Array<{ body: string; length?: string }> = [];
    const server = createServer((req, res) => {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        posts.push({ body, length: req.headers["content-length"] });
        const message = body ? JSON.parse(body) : {};
        if (message.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: message.params.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "fake", version: "1" },
              },
            }),
          );
        } else {
          res.writeHead(
            message.method?.startsWith("notifications/") ? 202 : 421,
          );
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const request = { caption: { description: "Café door" }, seconds: 2 };
    try {
      await expect(
        runCodexSoundTask({
          auth: { bearerToken: "fake" },
          refreshAuth: async () => null,
          task: { request },
          timeoutMs: 60_000,
          fetch: (_url, init) => fetch(`http://127.0.0.1:${port}/`, init),
        }),
      ).rejects.toMatchObject({ httpStatus: 421, mayHaveSubmitted: true });
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }

    const first = posts.findIndex(({ body }) =>
      body.includes("sound.generate_audio"),
    );
    const sent = posts.slice(first);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).params.arguments).toEqual(request);
    expect(sent[0]!.length).toBe(String(Buffer.byteLength(sent[0]!.body)));
  });

  it("submits speech once through extend_audio and polls it like any clip", async () => {
    const fake = endpoint([pending, completed]);
    const request = {
      caption: { description: "Hushed narration", language: "English" },
      seconds: 3,
      voice_id: "voice_narrator",
      transcript: [{ text: "[quietly] Hello.", throughout: true as const }],
    };
    await expect(run(fake, { task: { request } })).resolves.toMatchObject({
      status: "completed",
      taskId: TASK_ID,
    });
    expect(fake.calls).toEqual([
      { name: "sound.extend_audio", arguments: request },
      { name: "sound.get_audio_result", arguments: { task_id: TASK_ID } },
    ]);
  });

  it("does not resubmit speech when the reply is lost", async () => {
    const fake = endpoint([503]);
    await expect(
      run(fake, {
        task: {
          request: {
            ...REQUEST,
            voice_id: "voice_narrator",
            transcript: [{ text: "Hello.", throughout: true }],
          },
        },
      }),
    ).rejects.toMatchObject({ mayHaveSubmitted: true });
    expect(fake.calls).toHaveLength(1);
  });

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
    const fake = endpoint([503, 401, 421, completed]);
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

describe("voice lookups", () => {
  const options = (fake: ReturnType<typeof endpoint>) => ({
    auth: { bearerToken: "first", accountId: "account" },
    refreshAuth: async () => null,
    fetch: fake.fetchImpl,
    sleep: async () => undefined,
  });
  // Shape of a live voicecaster reply.
  const catalog = {
    source: "voicecaster",
    total: 2,
    voices: [
      { voice_id: "voice_vc_1", description: "Radio host.\nLow and velvety." },
      { voice_id: "not a voice", description: "Ignored" },
      { voice_id: "voice_vc_2", description: "Gruff man in his 50s." },
    ],
  };
  const voices = [
    { voiceId: "voice_vc_1", description: "Radio host. Low and velvety." },
    { voiceId: "voice_vc_2", description: "Gruff man in his 50s." },
  ];

  it("lists the ready-made voices, retrying a failed read", async () => {
    const fake = endpoint([503, { content: [], structuredContent: catalog }]);
    await expect(listCodexVoices(options(fake))).resolves.toEqual(voices);
    expect(fake.calls.at(-1)).toEqual({
      name: "sound.list_voices",
      arguments: { source: "voicecaster" },
    });
  });

  it("reads a list sent only as JSON text", async () => {
    const fake = endpoint([
      { content: [{ type: "text", text: JSON.stringify(catalog) }] },
    ]);
    await expect(listCodexVoices(options(fake))).resolves.toEqual(voices);
  });

  it.each([{}, { voices: [{ id: "voice_vc_1" }] }])(
    "reports an unexpected list format (%j)",
    async (structuredContent) => {
      const fake = endpoint([{ content: [], structuredContent }]);
      await expect(listCodexVoices(options(fake))).rejects.toThrow(
        "unexpected format",
      );
    },
  );

  it("looks up one voice and reports a missing one", async () => {
    const fake = endpoint([
      { content: [], structuredContent: catalog.voices[2] },
      {
        isError: true,
        content: [{ type: "text", text: "Voice catalog lookup failed." }],
        structuredContent: { error_code: "NOT_FOUND" },
      },
    ]);
    await expect(getCodexVoice("voice_vc_2", options(fake))).resolves.toEqual(
      voices[1],
    );
    await expect(
      getCodexVoice("voice_missing", options(fake)),
    ).rejects.toMatchObject({
      message: "Voice catalog lookup failed.",
      mayHaveSubmitted: false,
    });
  });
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
