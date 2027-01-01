import { describe, expect, it } from "vitest";

import { measureLoudness, raiseQuietSpeech, readWav } from "./wavAudio.js";

const RATE = 48_000;

/** Stereo 16-bit WAV: a 1 kHz tone at `dbfs`, with an optional louder click. */
function tone(dbfs: number, seconds = 2, clickDbfs?: number): Buffer {
  const frames = Math.round(RATE * seconds);
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 4, 40);
  const level = (db: number) => 32767 * 10 ** (db / 20);
  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.round(
      level(dbfs) * Math.sin((2 * Math.PI * 1000 * frame) / RATE),
    );
    wav.writeInt16LE(sample, 44 + frame * 4);
    wav.writeInt16LE(sample, 46 + frame * 4);
  }
  if (clickDbfs !== undefined) {
    wav.writeInt16LE(Math.round(level(clickDbfs)), 44 + frames * 2);
  }
  return wav;
}

const loudness = (wav: Uint8Array) => measureLoudness(readWav(wav).pcm!);
const raise = (wav: Uint8Array) => raiseQuietSpeech(wav, readWav(wav).pcm!);

describe("wavAudio", () => {
  // EBU Tech 3341: a stereo 1 kHz tone at -23 dBFS reads -23 LUFS.
  it.each([-23, -33])("measures a %i dBFS reference tone", (dbfs) => {
    expect(loudness(tone(dbfs))).toBeCloseTo(dbfs, 0);
  });

  it("ignores pauses when measuring", () => {
    const spoken = tone(-30, 2);
    const padded = Buffer.concat([spoken, Buffer.alloc(RATE * 4 * 3)]);
    padded.writeUInt32LE(padded.length - 44, 40);
    expect(loudness(padded)).toBeCloseTo(loudness(spoken)!, 0);
  });

  it("raises quiet speech to the target and leaves the original alone", () => {
    const wav = tone(-36);
    const before = Buffer.from(wav);
    const raised = raise(wav)!;
    expect(raised.toLufs).toBe(-16);
    expect(raised.raisedDb).toBeCloseTo(20, 0);
    expect(loudness(raised.wav)).toBeCloseTo(-16, 1);
    expect(raised.wav.subarray(0, 44)).toEqual(wav.subarray(0, 44));
    expect(wav.equals(before)).toBe(true);
  });

  it("stops at the peak limit instead of clipping", () => {
    const raised = raise(tone(-36, 2, -12))!;
    expect(raised.raisedDb).toBeCloseTo(10, 1);
    expect(raised.toLufs).toBeLessThan(-20);
    const { samples } = readWav(raised.wav).pcm!;
    const peak = Math.max(
      ...Array.from({ length: samples.length / 2 }, (_, index) =>
        Math.abs(samples.readInt16LE(index * 2)),
      ).filter((value) => value > 20_000),
    );
    expect(20 * Math.log10(peak / 32768)).toBeCloseTo(-2, 1);
  });

  it.each([
    ["already loud enough", tone(-18)],
    ["without headroom", tone(-36, 2, -3)],
    ["almost silent", tone(-50)],
    ["too short to measure", tone(-36, 0.3)],
  ])("leaves a clip %s", (_, wav) => {
    expect(raise(wav)).toBeUndefined();
  });
});
