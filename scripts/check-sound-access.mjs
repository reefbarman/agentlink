#!/usr/bin/env node
// Checks whether an AgentLink ChatGPT login can see ChatGPT's hosted sound
// tools. It only lists tools: it never calls one, so it generates no audio.
//
// The check signs in through AgentLink's own login code and keeps the result
// in memory. It does not read, replace or save AgentLink's stored accounts.
//
//   npm run build:workspaces   (once, so the login code is current)
//   node scripts/check-sound-access.mjs
//   node scripts/check-sound-access.mjs --previous-permissions
//
// --previous-permissions signs in with the permissions AgentLink requested
// before the connector ones were added, to show whether they are needed.
// The tool schemas are saved to telemetry-reports/sound-tools.json (ignored).

import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { getCodexOriginator, getCodexUserAgent } from "@agentlink/core/codex";
import { CodexOAuthManager } from "@agentlink/node-host";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { ResultSchema } from "@modelcontextprotocol/core";

const ENDPOINT = new URL("https://chatgpt.com/backend-api/ps/mcp");
const PREVIOUS_SCOPES = "openid profile email offline_access";
const MAX_PAGES = 32;
const REPORT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../telemetry-reports/sound-tools.json",
);

/** List the hosted tools. `fetchImpl` is replaceable for offline checks. */
export async function listHostedTools(credentials, fetchImpl = fetch) {
  const headers = {
    Authorization: `Bearer ${credentials.accessToken}`,
    "User-Agent": getCodexUserAgent(),
    originator: getCodexOriginator(),
  };
  if (credentials.accountId) {
    headers["ChatGPT-Account-Id"] = credentials.accountId;
  }
  const client = new Client({ name: "agentlink", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(ENDPOINT, {
    requestInit: { headers },
    // Never follow a redirect with the login attached.
    fetch: (url, init) => fetchImpl(url, { ...init, redirect: "error" }),
  });
  try {
    await client.connect(transport, { timeout: 60_000 });
    const tools = [];
    let cursor;
    for (let page = 0; page < MAX_PAGES; page++) {
      // The hosted catalog has a few tools with output schemas the SDK's
      // strict parser rejects, which would hide every tool. Read it loosely.
      const result = await client.request(
        { method: "tools/list", params: cursor ? { cursor } : {} },
        ResultSchema,
        { timeout: 60_000 },
      );
      if (!Array.isArray(result.tools)) {
        throw new Error("The server's tool list had an unexpected format");
      }
      tools.push(...result.tools);
      cursor = result.nextCursor;
      if (!cursor) return tools;
    }
    throw new Error(`Tool list did not end after ${MAX_PAGES} pages`);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** Permission names recorded in the access token, or undefined if absent. */
function grantedScopes(accessToken) {
  try {
    const claims = JSON.parse(
      Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"),
    );
    const scopes = claims.scp ?? claims.scope;
    return Array.isArray(scopes) ? scopes.join(" ") : scopes;
  } catch {
    return undefined;
  }
}

async function signIn(previousPermissions) {
  const manager = new CodexOAuthManager(() => undefined);
  const url = new URL(manager.startAuthorizationFlow());
  if (previousPermissions) url.searchParams.set("scope", PREVIOUS_SCOPES);
  console.log(`Requesting: ${url.searchParams.get("scope")}`);
  const { callback } = await manager.listenForCallback();
  if (process.platform === "darwin") spawnSync("open", [url.href]);
  console.log(
    `Complete sign-in in your browser within 5 minutes. If it did not open:\n${url.href}\n`,
  );
  return await callback;
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--previous-permissions");
  if (unknown.length > 0) {
    throw new Error(`Unknown argument: ${unknown.join(" ")}`);
  }
  const credentials = await signIn(args.length > 0);
  console.log(
    `Signed in. Granted: ${grantedScopes(credentials.accessToken) ?? "not stated in the token"}`,
  );
  const tools = await listHostedTools(credentials);
  const sound = tools.filter((tool) => tool.name.startsWith("sound."));
  console.log(
    `Hosted tools visible: ${tools.length}. Sound tools: ${sound.length}`,
  );
  for (const tool of sound) console.log(`  ${tool.name}`);
  if (sound.length === 0) {
    process.exitCode = 1;
    return;
  }
  await fs.mkdir(path.dirname(REPORT_PATH), { recursive: true });
  await fs.writeFile(REPORT_PATH, `${JSON.stringify(sound, null, 2)}\n`);
  console.log(`Schemas saved to ${path.relative(process.cwd(), REPORT_PATH)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(
      `Sound access check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
