/** Measures and adjusts the 16-bit PCM WAV files OpenAI returns. */

/** About -40 dBFS, as a 16-bit sample. Normal clips peak well above it. */
const NEARLY_SILENT_PEAK = 328;

/** A common level for spoken audio such as podcasts. */
const SPEECH_TARGET_LUFS = -16;
/** Leaves room for peaks between samples, which are not measured. */
const MAX_PEAK_DBFS = -2;
/** Smaller differences are hard to hear and not worth a second file. */
const MIN_RAISE_DB = 3;

interface Pcm16 {
  /** A view into the WAV's bytes, not a copy. */
  samples: Buffer;
  channels: number;
  sampleRate: number;
}

export interface WavInfo {
  seconds?: number;
  /** Present only for 16-bit PCM. */
  pcm?: Pcm16;
}

export interface RaisedSpeech {
  wav: Uint8Array;
  raisedDb: number;
  fromLufs: number;
  toLufs: number;
}

export function readWav(wav: Uint8Array): WavInfo {
  const bytes = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  let byteRate = 0;
  let format: Omit<Pcm16, "samples"> | undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === "fmt " && offset + 24 <= bytes.length) {
      byteRate = bytes.readUInt32LE(offset + 16);
      if (
        bytes.readUInt16LE(offset + 8) === 1 &&
        bytes.readUInt16LE(offset + 22) === 16
      ) {
        format = {
          channels: bytes.readUInt16LE(offset + 10),
          sampleRate: bytes.readUInt32LE(offset + 12),
        };
      }
    } else if (id === "data") {
      // Streamed files can declare a placeholder size.
      const length = Math.min(size, bytes.length - offset - 8);
      return {
        ...(byteRate
          ? { seconds: Math.round((length / byteRate) * 100) / 100 }
          : {}),
        ...(format
          ? {
              pcm: {
                ...format,
                samples: bytes.subarray(
                  offset + 8,
                  offset + 8 + length - (length % 2),
                ),
              },
            }
          : {}),
      };
    }
    offset += 8 + size + (size % 2);
  }
  return {};
}

function peakOf(samples: Buffer): number {
  let peak = 0;
  for (let offset = 0; offset < samples.length; offset += 2) {
    peak = Math.max(peak, Math.abs(samples.readInt16LE(offset)));
  }
  return peak;
}

export function isNearlySilent(pcm: Pcm16): boolean {
  return peakOf(pcm.samples) < NEARLY_SILENT_PEAK;
}

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

/** The two ITU-R BS.1770 "K-weighting" filters for a sample rate. */
function kWeighting(sampleRate: number): [Biquad, Biquad] {
  let k = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  let q = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf: Biquad = [
    (vh + (vb * k) / q + k * k) / a0,
    (2 * (k * k - vh)) / a0,
    (vh - (vb * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0,
    (1 - k / q + k * k) / a0,
  ];
  k = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  q = 0.5003270373238773;
  a0 = 1 + k / q + k * k;
  const highPass: Biquad = [
    1,
    -2,
    1,
    (2 * (k * k - 1)) / a0,
    (1 - k / q + k * k) / a0,
  ];
  return [shelf, highPass];
}

const toLufs = (power: number) => -0.691 + 10 * Math.log10(power);
const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Integrated loudness (ITU-R BS.1770), which ignores pauses. Undefined when the
 * clip is shorter than one 0.4-second block, silent, or not mono or stereo.
 */
export function measureLoudness(pcm: Pcm16): number | undefined {
  const { samples, channels, sampleRate } = pcm;
  if (channels < 1 || channels > 2 || sampleRate < 8_000) return undefined;
  const [s, h] = kWeighting(sampleRate);
  const hop = Math.round(sampleRate / 10);
  const frames = Math.floor(samples.length / 2 / channels);
  // Power of each 0.1-second step, summed over channels.
  const steps = Array.from({ length: Math.floor(frames / hop) }, () => 0);
  for (let channel = 0; channel < channels; channel++) {
    let s1 = 0;
    let s2 = 0;
    let h1 = 0;
    let h2 = 0;
    for (let step = 0; step < steps.length; step++) {
      let sum = 0;
      for (let frame = step * hop; frame < (step + 1) * hop; frame++) {
        const x = samples.readInt16LE((frame * channels + channel) * 2) / 32768;
        const y = s[0] * x + s1;
        s1 = s[1] * x - s[3] * y + s2;
        s2 = s[2] * x - s[4] * y;
        const z = h[0] * y + h1;
        h1 = h[1] * y - h[3] * z + h2;
        h2 = h[2] * y - h[4] * z;
        sum += z * z;
      }
      steps[step]! += sum / hop;
    }
  }
  const blocks: number[] = [];
  for (let step = 0; step + 4 <= steps.length; step++) {
    const power = mean(steps.slice(step, step + 4));
    if (toLufs(power) > -70) blocks.push(power);
  }
  if (blocks.length === 0) return undefined;
  const gate = toLufs(mean(blocks)) - 10;
  return toLufs(mean(blocks.filter((power) => toLufs(power) > gate)));
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * Turn quiet speech up with one fixed gain, so the performance is unchanged.
 * Returns undefined when the clip is loud enough, has no headroom, or is almost
 * silent, where only noise would get louder.
 */
export function raiseQuietSpeech(
  wav: Uint8Array,
  pcm: Pcm16,
): RaisedSpeech | undefined {
  if (isNearlySilent(pcm)) return undefined;
  const loudness = measureLoudness(pcm);
  if (loudness === undefined) return undefined;
  const headroom = MAX_PEAK_DBFS - 20 * Math.log10(peakOf(pcm.samples) / 32768);
  const gainDb = Math.min(SPEECH_TARGET_LUFS - loudness, headroom);
  if (gainDb < MIN_RAISE_DB) return undefined;

  const gain = 10 ** (gainDb / 20);
  const raised = Buffer.from(wav);
  const start = pcm.samples.byteOffset - wav.byteOffset;
  for (let offset = 0; offset < pcm.samples.length; offset += 2) {
    raised.writeInt16LE(
      Math.round(pcm.samples.readInt16LE(offset) * gain),
      start + offset,
    );
  }
  return {
    wav: raised,
    raisedDb: round1(gainDb),
    fromLufs: round1(loudness),
    toLufs: round1(loudness + gainDb),
  };
}
