import { beforeEach, describe, expect, it, vi } from "vitest";

const { listCodexVoices } = vi.hoisted(() => ({ listCodexVoices: vi.fn() }));
vi.mock("@agentlink/node-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agentlink/node-host")>()),
  listCodexVoices,
}));

import { CodexSoundError } from "@agentlink/node-host";

import { openAiCodexAuthManager } from "../agent/providers/codex/OpenAiCodexAuthManager.js";
import { handleListVoices } from "./listVoices.js";

const VOICES = [
  { voiceId: "voice_1", description: "A gruff man in his 50s from the Bronx." },
  { voiceId: "voice_2", description: "A bright woman in her 20s." },
  { voiceId: "voice_3", description: "A warm, low woman; Australian accent." },
];

describe("handleListVoices", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(openAiCodexAuthManager, "resolveModelAuth").mockResolvedValue({
      method: "oauth",
      bearerToken: "token",
      accountId: "account",
      canRefresh: true,
    });
    listCodexVoices.mockReset();
    listCodexVoices.mockResolvedValue(VOICES);
  });

  async function call(params: Record<string, unknown> = {}) {
    const result = await handleListVoices(params, { signal: undefined });
    const block = result.content[0]!;
    return {
      isError: result.isError === true,
      payload: JSON.parse(block.type === "text" ? block.text : "{}"),
    };
  }
  const ids = (payload: { voices: Array<{ voice_id: string }> }) =>
    payload.voices.map((voice) => voice.voice_id);

  it("puts the closest descriptions first and matches whole words", async () => {
    const { payload } = await call({ query: "Warm Australian woman" });
    expect(ids(payload)).toEqual(["voice_3", "voice_2"]);
    expect(payload).toMatchObject({ total_voices: 3, matching_voices: 2 });
    expect(ids((await call({ query: "man" })).payload)).toEqual(["voice_1"]);
  });

  it("pages through every voice without a query", async () => {
    const { payload: first } = await call({ max_results: 2 });
    expect(ids(first)).toEqual(["voice_1", "voice_2"]);
    expect(first.next_offset).toBe(2);
    const { payload: last } = await call({ max_results: 2, offset: 2 });
    expect(ids(last)).toEqual(["voice_3"]);
    expect(last).not.toHaveProperty("next_offset");
  });

  it("suggests other words when nothing matches", async () => {
    const { payload } = await call({ query: "robot" });
    expect(payload.voices).toEqual([]);
    expect(payload.hint).toContain("Try others");
  });

  it("suggests signing in again when OpenAI refuses the login", async () => {
    listCodexVoices.mockRejectedValue(
      new CodexSoundError("OpenAI returned HTTP 403", false, 403),
    );
    const { isError, payload } = await call();
    expect(isError).toBe(true);
    expect(payload.hint).toContain("Re-sign In");
  });

  it("needs a ChatGPT sign-in rather than an API key", async () => {
    vi.mocked(openAiCodexAuthManager.resolveModelAuth).mockResolvedValue({
      method: "apiKey",
      bearerToken: "key",
      canRefresh: false,
    });
    const { payload } = await call();
    expect(payload.error).toContain("ChatGPT/Codex sign-in");
    expect(listCodexVoices).not.toHaveBeenCalled();
  });
});
