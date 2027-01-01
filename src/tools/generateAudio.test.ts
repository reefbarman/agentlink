import { existsSync, realpathSync } from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getCodexVoice, runCodexSoundTask } = vi.hoisted(() => ({
  getCodexVoice: vi.fn(),
  runCodexSoundTask: vi.fn(),
}));
vi.mock("@agentlink/node-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agentlink/node-host")>()),
  getCodexVoice,
  runCodexSoundTask,
}));
vi.mock("../util/paths.js", () => ({
  resolveWorkspacePathLexically: (inputPath: string) => inputPath,
  resolveAndValidatePath: (inputPath: string) => ({
    // Follows symlinks, as the real helper does.
    absolutePath: existsSync(inputPath) ? realpathSync(inputPath) : inputPath,
    inWorkspace: !inputPath.includes("outside-workspace"),
  }),
  getRelativePath: (absolutePath: string) => absolutePath,
}));

import {
  CodexSoundError,
  type RunCodexSoundTaskOptions,
} from "@agentlink/node-host";
import type { OnApprovalRequest } from "@agentlink/protocol/inline-approval";

import { openAiCodexAuthManager } from "../agent/providers/codex/OpenAiCodexAuthManager.js";
import {
  handleGenerateAudio,
  type GenerateAudioContext,
} from "./generateAudio.js";

const TASK_ID = `ag_${"b".repeat(32)}`;

/** One second of silence: 8 kHz, 8-bit mono. */
function wav(): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt32LE(8000, 28);
  header.write("data", 36);
  header.writeUInt32LE(8000, 40);
  return Buffer.concat([header, Buffer.alloc(8000)]);
}

/** One second of 16-bit mono at 8 kHz with a single peak. */
function wav16(peak: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt32LE(16_000, 28);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(16_000, 40);
  const samples = Buffer.alloc(16_000);
  samples.writeInt16LE(peak, 8_000);
  return Buffer.concat([header, samples]);
}

/** One second of a quiet 1 kHz tone: 16-bit mono at 8 kHz. */
function quietTone(): Buffer {
  const clip = wav16(0);
  clip.writeUInt16LE(1, 22);
  clip.writeUInt32LE(8_000, 24);
  for (let index = 0; index < 8_000; index++) {
    clip.writeInt16LE(
      Math.round(600 * Math.sin((Math.PI * index) / 4)),
      44 + index * 2,
    );
  }
  return clip;
}

describe("handleGenerateAudio", () => {
  let dir: string;
  let output: string;
  let context: GenerateAudioContext;
  let onApprovalRequest: ReturnType<typeof vi.fn<OnApprovalRequest>>;
  let approved: boolean;

  beforeEach(async () => {
    dir = realpathSync(
      await fs.mkdtemp(path.join(os.tmpdir(), "generate-audio-")),
    );
    output = path.join(dir, "sfx", "door.wav");
    approved = false;
    onApprovalRequest = vi.fn<OnApprovalRequest>(async () => "accept");
    context = {
      approvalManager: {
        isBuiltInToolApproved: vi.fn(() => approved),
        approveBuiltInTool: vi.fn(() => {
          approved = true;
        }),
      } as never,
      sessionId: "session-1",
      onApprovalRequest,
      signal: undefined,
      onProgress: undefined,
    };
    vi.spyOn(openAiCodexAuthManager, "resolveModelAuth").mockResolvedValue({
      method: "oauth",
      bearerToken: "token",
      accountId: "account",
      oauthAccountPoolId: "pool",
      oauthAccountLabel: "Personal",
      canRefresh: true,
    });
    runCodexSoundTask.mockReset();
    getCodexVoice.mockReset();
    getCodexVoice.mockImplementation(async (voiceId: string) => ({
      voiceId,
      description: "Warm woman in her 40s",
    }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function call(params: Record<string, unknown> = {}) {
    const result = await handleGenerateAudio(
      {
        description: "Heavy door slam",
        duration_seconds: 1,
        output_path: output,
        ...params,
      },
      context,
    );
    const block = result.content[0]!;
    return {
      isError: result.isError === true,
      payload: JSON.parse(block.type === "text" ? block.text : "{}"),
    };
  }

  const complete = async (options: RunCodexSoundTaskOptions) => {
    if ("request" in options.task) await options.onAccepted?.(TASK_ID);
    return {
      status: "completed",
      taskId: TASK_ID,
      wav: wav(),
      state: Buffer.from("latents"),
    };
  };

  const stillPending = async (options: RunCodexSoundTaskOptions) => {
    if ("request" in options.task) await options.onAccepted?.(TASK_ID);
    return { status: "pending", taskId: TASK_ID, message: "Still going" };
  };

  it("asks with the privacy note, then saves the WAV and .dat files", async () => {
    runCodexSoundTask.mockImplementation(complete);
    const { payload } = await call({ keywords: ["wooden"], seed: 7 });

    const [request] = onApprovalRequest.mock.calls[0]!;
    expect(request.detail).toContain("Heavy door slam");
    expect(request.detail).toContain("private Sound history");
    expect(runCodexSoundTask.mock.calls[0]![0].task).toEqual({
      request: {
        caption: { description: "Heavy door slam", keywords: ["wooden"] },
        seconds: 1,
        seed: 7,
      },
    });
    expect(payload).toMatchObject({
      status: "accepted",
      path: output,
      state_path: output.replace(".wav", ".dat"),
      duration_seconds: 1,
      task_id: TASK_ID,
      show_in_chat: expect.stringContaining(`](<${output}>)`),
    });
    expect((await fs.readdir(path.dirname(output))).sort()).toEqual([
      "door.dat",
      "door.wav",
    ]);
  });

  const speech = {
    description: "Hushed narration in a small room",
    duration_seconds: 6,
    voice_id: "voice_vc_1",
    transcript: [
      { text: "[quietly] The door was open.", start: 0, end: 2.5 },
      { text: "Nobody had been home for years.", start: 3, end: 6 },
    ],
    language: "English",
  };

  it("shows the voice and the full script before generating speech", async () => {
    runCodexSoundTask.mockImplementation(complete);
    const { payload } = await call(speech);

    const [request] = onApprovalRequest.mock.calls[0]!;
    expect(request.title).toBe("Generate 6s of speech?");
    for (const text of [
      "Voice: Warm woman in her 40s",
      "voice_vc_1",
      "Language: English",
      "0s to 2.5s: [quietly] The door was open.",
      "3s to 6s: Nobody had been home for years.",
      "description and script",
    ]) {
      expect(request.detail).toContain(text);
    }
    expect(runCodexSoundTask.mock.calls[0]![0].task).toEqual({
      request: {
        caption: {
          description: "Hushed narration in a small room",
          language: "English",
        },
        seconds: 6,
        voice_id: "voice_vc_1",
        transcript: speech.transcript,
      },
    });
    expect(payload.status).toBe("accepted");
  });

  it("times a single line to fill the clip", async () => {
    runCodexSoundTask.mockImplementation(complete);
    await call({ ...speech, transcript: [{ text: "Hello." }] });
    expect(runCodexSoundTask.mock.calls[0]![0].task.request.transcript).toEqual(
      [{ text: "Hello.", start: 0, end: 6 }],
    );
  });

  // Peaks of a silent clip and a quiet but audible one from OpenAI.
  it.each([
    [-245, true],
    [-1497, false],
  ])("checks whether a clip peaking at %i is silent", async (peak, silent) => {
    runCodexSoundTask.mockResolvedValue({
      status: "completed",
      taskId: TASK_ID,
      wav: wav16(peak),
      state: Buffer.from("latents"),
    });
    const { payload } = await call();
    expect(payload).toMatchObject({ status: "accepted", duration_seconds: 1 });
    expect(payload.warning?.includes("almost silent") ?? false).toBe(silent);
  });

  const completeQuietly = async (options: RunCodexSoundTaskOptions) => ({
    ...(await complete(options)),
    wav: quietTone(),
  });

  it("raises quiet speech and keeps OpenAI's original beside it", async () => {
    runCodexSoundTask.mockImplementation(completeQuietly);
    const { payload } = await call(speech);

    const original = output.replace(".wav", ".original.wav");
    expect(onApprovalRequest.mock.calls[0]![0].detail).toContain(original);
    expect(payload).toMatchObject({
      status: "accepted",
      path: output,
      volume: { to_lufs: -16, original_path: original },
    });
    expect(payload.volume.raised_db).toBeGreaterThan(15);
    expect((await fs.readFile(original)).equals(quietTone())).toBe(true);
    expect((await fs.readFile(output)).equals(quietTone())).toBe(false);

    // The next clip avoids every name this one used.
    await fs.rm(output);
    await fs.rm(output.replace(".wav", ".dat"));
    const next = await call(speech);
    expect(next.payload.path).toBe(output.replace("door.wav", "door-1.wav"));
  });

  it("leaves the volume of other quiet sounds alone", async () => {
    runCodexSoundTask.mockImplementation(completeQuietly);
    const { payload } = await call();
    expect(payload).not.toHaveProperty("volume");
    expect((await fs.readFile(output)).equals(quietTone())).toBe(true);
    expect((await fs.readdir(path.dirname(output))).sort()).toEqual([
      "door.dat",
      "door.wav",
    ]);
  });

  it("saves only the untouched clip when the original cannot be kept", async () => {
    const original = output.replace(".wav", ".original.wav");
    runCodexSoundTask.mockImplementation(
      async (options: RunCodexSoundTaskOptions) => {
        await fs.writeFile(original, "someone else's");
        return completeQuietly(options);
      },
    );
    const { payload } = await call(speech);
    expect(payload.status).toBe("accepted");
    expect(payload).not.toHaveProperty("volume");
    expect(payload.warning).toContain("volume was left alone");
    expect((await fs.readFile(output)).equals(quietTone())).toBe(true);
    expect(await fs.readFile(original, "utf8")).toBe("someone else's");
  });

  it("raises quiet speech that is recovered later", async () => {
    runCodexSoundTask.mockImplementationOnce(stillPending);
    await call(speech);
    runCodexSoundTask.mockImplementationOnce(completeQuietly);
    const { payload } = await call({
      description: undefined,
      duration_seconds: undefined,
      task_id: TASK_ID,
    });
    expect(payload).toMatchObject({
      status: "accepted",
      path: output,
      volume: { to_lufs: -16 },
    });
  });

  it("generates nothing, and does not ask, when the voice does not exist", async () => {
    getCodexVoice.mockRejectedValue(
      new CodexSoundError("Voice catalog lookup failed.", false),
    );
    const { isError, payload } = await call(speech);
    expect(isError).toBe(true);
    expect(payload).toMatchObject({
      status: "not_generated",
      voice_id: "voice_vc_1",
    });
    expect(onApprovalRequest).not.toHaveBeenCalled();
    expect(runCodexSoundTask).not.toHaveBeenCalled();
  });

  it.each([
    [
      { voice_id: undefined },
      "voice_id is required with transcript and language",
    ],
    [{ voice_id: "nope" }, "voice_id is not valid"],
    [{ transcript: undefined }, "voice_id needs a transcript"],
    [{ transcript: [] }, "at least one line"],
    [{ transcript: [{ text: " " }] }, "line 1 needs text"],
    [{ transcript: [{ text: "A" }, { text: "B" }] }, "more than one line"],
    [{ transcript: [{ text: "A", start: 1 }] }, "both start and end"],
    [{ transcript: [{ text: "A", start: 2, end: 1 }] }, "start before end"],
    [{ transcript: [{ text: "A", start: 0, end: 7 }] }, "duration_seconds"],
    [{ language: " " }, "language must be"],
  ])("rejects speech with %j before asking", async (params, message) => {
    const { isError, payload } = await call({ ...speech, ...params });
    expect(isError).toBe(true);
    expect(payload.error).toContain(message);
    expect(getCodexVoice).not.toHaveBeenCalled();
    expect(onApprovalRequest).not.toHaveBeenCalled();
  });

  it("generates nothing when denied", async () => {
    onApprovalRequest.mockResolvedValue({
      decision: "reject",
      rejectionReason: "Too loud",
    });
    const { payload } = await call();
    expect(payload).toMatchObject({
      status: "rejected_by_user",
      reason: "Too loud",
    });
    expect(runCodexSoundTask).not.toHaveBeenCalled();
  });

  it("remembers approval for the session", async () => {
    runCodexSoundTask.mockImplementation(complete);
    onApprovalRequest.mockResolvedValue("accept-session");
    await call();
    const { payload } = await call();
    expect(onApprovalRequest).toHaveBeenCalledOnce();
    // The first clip is never overwritten.
    expect(payload.path).toBe(output.replace("door.wav", "door-1.wav"));
  });

  it("leaves a receipt for a pending clip and clears it after recovery", async () => {
    runCodexSoundTask.mockImplementationOnce(stillPending);
    const { payload } = await call();
    const receipt = output.replace(".wav", ".pending.json");
    expect(payload).toMatchObject({
      status: "pending",
      task_id: TASK_ID,
      receipt_path: receipt,
      do_not_resubmit: true,
    });
    expect(JSON.parse(await fs.readFile(receipt, "utf8"))).toMatchObject({
      task_id: TASK_ID,
      chatgpt_account: "Personal",
    });

    runCodexSoundTask.mockImplementationOnce(complete);
    const recovered = await call({
      description: undefined,
      duration_seconds: undefined,
      task_id: TASK_ID,
    });
    expect(runCodexSoundTask.mock.calls[1]![0].task).toEqual({
      taskId: TASK_ID,
    });
    expect(onApprovalRequest.mock.calls[1]![0].detail).toContain(
      "does not generate a new one",
    );
    expect(recovered.payload).toMatchObject({
      status: "accepted",
      path: output,
    });
    await expect(fs.access(receipt)).rejects.toThrow();
  });

  it("does not reuse the name of another clip that is still pending", async () => {
    runCodexSoundTask.mockImplementationOnce(stillPending);
    await call();
    runCodexSoundTask.mockImplementationOnce(complete);
    const { payload } = await call({ description: "Another sound" });
    expect(payload.path).toBe(output.replace("door.wav", "door-1.wav"));
  });

  const recovery = {
    description: undefined,
    duration_seconds: undefined,
    task_id: TASK_ID,
  };

  it("submits nothing when the receipt cannot be reserved", async () => {
    const receipt = output.replace(".wav", ".pending.json");
    onApprovalRequest.mockImplementation(async () => {
      await fs.mkdir(path.dirname(output), { recursive: true });
      await fs.writeFile(receipt, "someone else's");
      return "accept";
    });
    const { isError, payload } = await call();
    expect(isError).toBe(true);
    expect(payload.error).toContain("Nothing was generated");
    expect(runCodexSoundTask).not.toHaveBeenCalled();
    expect(await fs.readFile(receipt, "utf8")).toBe("someone else's");
  });

  it("keeps the task ID in the home folder when the receipt is replaced", async () => {
    const receipt = output.replace(".wav", ".pending.json");
    runCodexSoundTask.mockImplementationOnce(
      async (options: RunCodexSoundTaskOptions) => {
        // The name is claimed before anything is submitted.
        expect(JSON.parse(await fs.readFile(receipt, "utf8"))).toMatchObject({
          status: "submitting",
        });
        await fs.writeFile(receipt, "someone else's");
        return stillPending(options);
      },
    );
    const { payload } = await call();
    expect(payload.receipt_path).toContain("pending-audio");
    expect(
      JSON.parse(await fs.readFile(payload.receipt_path, "utf8")),
    ).toMatchObject({ task_id: TASK_ID });

    runCodexSoundTask.mockImplementationOnce(complete);
    await expect(call(recovery)).resolves.toMatchObject({
      payload: { status: "accepted" },
    });
    await expect(fs.access(payload.receipt_path)).rejects.toThrow();
    expect(await fs.readFile(receipt, "utf8")).toBe("someone else's");
  });

  it("never deletes another file that takes the receipt name", async () => {
    const receipt = output.replace(".wav", ".pending.json");
    onApprovalRequest.mockImplementation(async () => {
      await fs.mkdir(path.dirname(output), { recursive: true });
      await fs.writeFile(receipt, "someone else's");
      return "accept";
    });
    runCodexSoundTask.mockImplementationOnce(complete);
    const { payload } = await call(recovery);
    expect(payload.status).toBe("accepted");
    expect(await fs.readFile(receipt, "utf8")).toBe("someone else's");
  });

  it("keeps the receipt and task ID when a recovery lookup fails", async () => {
    runCodexSoundTask.mockImplementationOnce(stillPending);
    const { payload: first } = await call();
    runCodexSoundTask.mockRejectedValueOnce(
      new CodexSoundError("OpenAI returned HTTP 503", false, 503),
    );
    const { payload } = await call(recovery);
    expect(payload).toMatchObject({
      status: "lookup_failed",
      task_id: TASK_ID,
      receipt_path: first.receipt_path,
      do_not_resubmit: true,
    });
    await fs.access(first.receipt_path);
  });

  it("does not follow a symlink at the output name", async () => {
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.symlink(".", output);
    runCodexSoundTask.mockImplementation(complete);
    const { payload } = await call();
    expect(payload.path).toBe(output.replace("door.wav", "door-1.wav"));
    expect(await fs.readdir(dir)).toEqual(["sfx"]);
  });

  it("warns against resubmitting when the outcome is unknown", async () => {
    runCodexSoundTask.mockRejectedValue(
      new CodexSoundError("OpenAI returned HTTP 503", true, 503),
    );
    const { isError, payload } = await call();
    expect(isError).toBe(true);
    expect(payload).toMatchObject({
      status: "outcome_unknown",
      do_not_resubmit: true,
    });
    expect(payload).not.toHaveProperty("hint");
  });

  it("suggests signing in again when OpenAI refuses the login", async () => {
    runCodexSoundTask.mockRejectedValue(
      new CodexSoundError("OpenAI returned HTTP 403", false, 403),
    );
    const { payload } = await call();
    expect(payload.status).toBe("not_generated");
    expect(await fs.readdir(path.dirname(output))).toEqual([]);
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
    expect(onApprovalRequest).not.toHaveBeenCalled();
  });

  it.each([
    [{ description: " " }, "description is required"],
    [{ duration_seconds: 181 }, "duration_seconds"],
    [{ duration_seconds: undefined }, "duration_seconds"],
    [{ output_path: "door.mp3" }, ".wav file or a directory"],
    [{ output_path: "/outside-workspace/a.wav" }, "inside the workspace"],
    [{ keywords: ["1", "2", "3", "4", "5", "6"] }, "keywords"],
    [{ task_id: TASK_ID }, "cannot be combined with description"],
    [{ task_id: "nope" }, "not a valid sound task ID"],
  ])("rejects %j before asking", async (params, message) => {
    const { isError, payload } = await call(params);
    expect(isError).toBe(true);
    expect(payload.error).toContain(message);
    expect(onApprovalRequest).not.toHaveBeenCalled();
  });
});
