import { Worker } from "node:worker_threads";

/**
 * Says where the main thread is stuck. A blocked event loop can report
 * nothing itself, so a worker thread watches a heartbeat and, when it stops,
 * asks V8 for the main thread's stack through the inspector and writes it to
 * stderr. Code that runs JavaScript (a loop, a slow regular expression) can
 * be interrupted for that; native code cannot, and is reported as such.
 *
 * It only reports. Whoever runs the process decides what to do about it.
 */

export interface StallWatchdog {
  close(): Promise<void>;
}

const DEFAULT_STALL_MS = 10_000;

/**
 * Plain JavaScript, passed as source so the server stays one bundled file.
 * It must not use `process.stderr` or `console`: a worker's go through the
 * main thread, which is the one that is stuck.
 */
const WATCHER = `
const { Session } = require("node:inspector");
const { writeSync } = require("node:fs");
const { workerData } = require("node:worker_threads");
const beats = new Int32Array(workerData.beats);
const { stallMs } = workerData;
const every = Math.min(1000, stallMs / 4);
const say = (text) => { try { writeSync(2, text + "\\n"); } catch {} };
const seconds = (ms) => (ms / 1000).toFixed(1).replace(/\\.0$/, "") + " seconds";

let last = -1;
let since = Date.now();
let ticked = Date.now();
let nextReport = stallMs;
let reported = false;
let sampling = false;

const sample = (stuck) => {
  sampling = true;
  const scripts = new Map();
  const session = new Session();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    // Also lets the main thread go on if it is paused.
    try { session.disconnect(); } catch {}
    sampling = false;
  };
  const limit = setTimeout(() => {
    say("Main thread blocked for " + seconds(stuck) + ", in native code or a system call: no JavaScript stack");
    finish();
  }, 3000);
  try {
    session.connectToMainThread();
    session.on("Debugger.scriptParsed", ({ params }) => scripts.set(params.scriptId, params.url));
    session.on("Debugger.paused", ({ params }) => {
      if (done) return;
      const frames = params.callFrames.slice(0, 30).map(({ functionName, location }) =>
        "    at " + (functionName || "<anonymous>") + " (" + (scripts.get(location.scriptId) || "<unknown>") +
        ":" + (location.lineNumber + 1) + ":" + ((location.columnNumber || 0) + 1) + ")");
      finish();
      say("Main thread blocked for " + seconds(stuck) + ", at:\\n" + frames.join("\\n"));
    });
    session.post("Debugger.enable", (error) => {
      if (done) return;
      if (error) return finish();
      session.post("Debugger.pause");
    });
  } catch (error) {
    say("Main thread blocked for " + seconds(stuck) + "; its stack could not be read: " + error.message);
    finish();
  }
};

setInterval(() => {
  const now = Date.now();
  // The whole process was stopped (a suspended machine), not just that thread.
  const slept = now - ticked > every * 3;
  ticked = now;
  const beat = Atomics.load(beats, 0);
  if (beat !== last || slept) {
    if (beat !== last && reported) {
      say("Main thread running again after " + seconds(now - since));
    }
    last = beat;
    since = now;
    nextReport = stallMs;
    reported = false;
    return;
  }
  const stuck = now - since;
  if (stuck < nextReport || sampling) return;
  // Again later, each time after twice as long: is it still in one place?
  nextReport = stuck * 2;
  reported = true;
  sample(stuck);
}, every);
`;

export function startStallWatchdog(
  options: {
    /** How long the main thread may be blocked before it is reported. */
    readonly stallMs?: number;
  } = {},
): StallWatchdog {
  const stallMs = options.stallMs ?? DEFAULT_STALL_MS;
  const beats = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const counter = new Int32Array(beats);
  const timer = setInterval(
    () => {
      Atomics.add(counter, 0, 1);
    },
    Math.min(500, stallMs / 8),
  );
  timer.unref();
  const worker = new Worker(WATCHER, {
    eval: true,
    // Not this process's flags: one of them could change how it is read.
    execArgv: [],
    workerData: { beats, stallMs },
  });
  // Diagnostics only: the process works without it.
  worker.on("error", (error) => {
    clearInterval(timer);
    console.error(`The stall watchdog stopped: ${String(error)}`);
  });
  worker.unref();
  return {
    async close() {
      clearInterval(timer);
      await worker.terminate();
    },
  };
}
