import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import * as path from "node:path";
import type { FeedbackDestination } from "./feedbackForwarder.js";
import type { FeedbackPayload } from "./feedbackPayload.js";

export interface FeedbackNode {
  executable: string;
  sha256: string;
}

export async function pinFeedbackNode(file: string): Promise<FeedbackNode> {
  if (!path.isAbsolute(file)) throw new Error("Select an absolute Node path");
  const executable = await fs.realpath(file);
  const stat = await fs.stat(executable);
  if (!stat.isFile() || !/^node(?:\.exe)?$/i.test(path.basename(executable)))
    throw new Error("Select a Node executable");
  await fs.access(executable, fs.constants.X_OK);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  return { executable, sha256: hash.digest("hex") };
}

// Static source only. No shell, repository modules, environment-based preload,
// or credentials in arguments. A successful exit alone is not a receipt.
export const statusLimit = 256 * 1024;
const submit = `
const https = require('node:https');
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => data += chunk);
process.stdin.on('end', () => {
  const {origin, token, ca, body} = JSON.parse(data);
  const status = Array.isArray(JSON.parse(body).ids);
  const request = https.request(new URL(status ? '/api/feedback/status' : '/api/feedback', origin), {
    method: 'POST', ca, rejectUnauthorized: true, agent: false,
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body)}
  }, response => {
    if (response.statusCode !== 200) {
      process.stdout.write(String(response.statusCode));
      response.destroy();
      return;
    }
    let text = '';
    response.setEncoding('utf8');
    response.on('data', chunk => {
      text += chunk;
      if (text.length > (status ? ${statusLimit} : 1024)) response.destroy();
    });
    response.on('end', () => {
      if (!response.complete) return;
      if (status) process.stdout.write('json:' + text);
      else if (JSON.parse(text).id === JSON.parse(body).id) process.stdout.write('ok');
    });
  });
  request.end(body);
});`;

export async function submitWithNode(
  destination: FeedbackDestination,
  payload: FeedbackPayload | { ids: string[] },
  signal: AbortSignal,
): Promise<string> {
  const { node, origin, ca, token } = destination;
  if (!node || !ca) throw new Error("No fallback configured");
  const pin = await pinFeedbackNode(node.executable);
  if (pin.executable !== node.executable || pin.sha256 !== node.sha256)
    return "changed";
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(
      pin.executable,
      ["-e", submit],
      {
        env: {},
        cwd: path.dirname(pin.executable),
        signal,
        timeout: 15000,
        maxBuffer: "ids" in payload ? statusLimit + 5 : 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) reject(new Error("Node delivery failed"));
        else resolve(stdout);
      },
    );
    child.stdin?.on("error", () => reject(new Error("Node input failed")));
    child.stdin?.end(
      JSON.stringify({ origin, ca, token, body: JSON.stringify(payload) }),
    );
  });
}
