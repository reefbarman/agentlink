/** @vitest-environment node */

import { createHash } from "crypto";
import * as fs from "fs/promises";
import { unwatchFile } from "fs";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";

import { afterAll, afterEach, describe, expect, vi } from "vitest";

const testHome = vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), ".tmp-helper-integration-home-"),
  );
  const originalHome = process.env.HOME;
  // Registry paths are captured at import time, before per-test hooks run.
  process.env.HOME = directory;
  return { directory, originalHome };
});

// Keep the isolated home active through all helper and discovery cleanup.
afterAll(async () => {
  if (testHome.originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = testHome.originalHome;
  await fs.rm(testHome.directory, { recursive: true, force: true });
});

import {
  loadAskAgentMcpConfigs,
  loadMcpConfigs,
} from "../../agent/mcpConfig.js";
import type { ChatMessage } from "@agentlink/protocol/chat-transcript";
import type { McpConfigBatchMutation } from "@agentlink/protocol/mcp-manager";
import type { AskAgentControllerPublication } from "./AskAgentController.js";
import type { StandaloneAskAgentMcpRuntime } from "./StandaloneAskAgentMcpRuntime.js";
import { StandaloneMcpOAuthRuntime } from "./StandaloneMcpOAuthRuntime.js";
import { BrowserGatewayHelperLeaseClient } from "./BrowserGatewayHelperLeaseClient.js";
import { ReleaseUpdateService } from "../../updates/ReleaseUpdateService.js";
import type { ReleaseDiscovery } from "../../updates/githubReleaseClient.js";
import type { StandaloneMcpManagerOperation } from "./StandaloneMcpManagerOperations.js";
import {
  BrowserGatewayHelper,
  type HelperRuntimeOptions,
} from "./browserGatewayHelper.js";
import { AskAgentSandboxWorkspace } from "./askAgentSandboxWorkspace.js";
import { AskAgentCommandPolicy } from "./AskAgentCommandPolicy.js";
import { Readable } from "node:stream";
import { CODEX_DEFAULT_MODEL } from "@agentlink/core/codex";
import type { CoreModelMessage } from "@agentlink/core/model-runtime";
import { normalizeOpenAiCompatibleConnections } from "@agentlink/core/openai-compatible";
import { PROMPT_PROFILE_POLICY_REVISION } from "@agentlink/protocol/prompt-profile";
import {
  BrowserGatewayAskAgentModelClient,
  type BrowserGatewayAskAgentCompletionParams,
  type BrowserGatewayAskAgentCompletionResult,
} from "./askAgentModelClient.js";
import {
  clearBrowserGatewayHelperDiscovery,
  getBrowserGatewayHelperDiscoveryPath,
} from "../browserGatewayHelperDiscovery.js";
import {
  BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
  BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
} from "../browserGatewayAskAgentSessionStore.js";
import { BrowserGatewayAskAgentPreferencesStore } from "../browserGatewayAskAgentPreferences.js";
import { BrowserGatewayAskAgentHistoryStore } from "../browserGatewayAskAgentHistory.js";
import { BrowserGatewayAskAgentMemoryStore } from "../browserGatewayAskAgentMemory.js";
import type {
  BrowserGatewayAskAgentSummarizer,
  BrowserGatewayAskAgentSummaryResult,
} from "./browserGatewayAskAgentSummarizer.js";
import { StreamingBaselineRecorder } from "../../shared/streamingBaselineMetrics.js";
import type {
  MemoryInspectionProvider,
  MemoryToolProvider,
} from "../../core/capabilities/memory.js";
import type { MemoryHealthSnapshot } from "@agentlink/protocol/autonomous-memory";
import { BrowserGatewayAutonomousMemoryRuntime } from "./BrowserGatewayAutonomousMemoryRuntime.js";
import {
  BrowserGatewayDerivedSessionRuntime,
  type BrowserGatewayDerivedSessionProvider,
} from "./BrowserGatewayDerivedSessionRuntime.js";
import { InMemoryRetrievalRepository } from "../../core/retrieval/InMemoryRetrievalRepository.js";
import { DerivedSessionRetrievalService } from "../../core/session/DerivedSessionRetrievalService.js";
import { getSharedMemoryStoreRoot } from "../../storage/retrieval/sharedMemoryStorePaths.js";
import type { BrowserGatewayMemoryRuntimeDescriptor } from "../protocol.js";
import { BROWSER_GATEWAY_DATA_PLANE_FEATURES } from "@agentlink/protocol/browser-gateway-helper-lifecycle";
import {
  BROWSER_GATEWAY_CLIENT_ORIGIN_HEADER,
  BROWSER_GATEWAY_HELPER_SECRET_HEADER,
} from "../browserGatewayRequestTrust.js";
import { partitionTests } from "../../testing/testParts.js";

// Runs as three parallel files: this one and the .part2 and .part3 files.
// Tests in different files overlap, so each needs its own helper port.
const { it } = partitionTests(3);

async function waitForListening(
  server: http.Server,
  port = 0,
): Promise<number> {
  return await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const resolved =
        typeof address === "object" && address ? address.port : 0;
      resolve(resolved);
    });
  });
}

async function getAvailablePort(): Promise<number> {
  const server = http.createServer();
  const port = await waitForListening(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function getAvailableConsecutivePorts(): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const first = http.createServer();
    const port = await waitForListening(first);
    const second = http.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        second.once("error", reject);
        second.listen(port + 1, "127.0.0.1", () => resolve());
      });
      await Promise.all([
        new Promise<void>((resolve) => first.close(() => resolve())),
        new Promise<void>((resolve) => second.close(() => resolve())),
      ]);
      return port;
    } catch {
      await Promise.all([
        new Promise<void>((resolve) => first.close(() => resolve())),
        new Promise<void>((resolve) => second.close(() => resolve())),
      ]);
    }
  }
  throw new Error("unable_to_find_consecutive_available_ports");
}

async function readJsonlLog(
  filePath: string,
): Promise<Array<Record<string, unknown>>> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      const lines = raw
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      }
    } catch {
      // The helper creates the log lazily after the first Ask Agent event.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [];
}

async function waitForExpectation(
  assertion: () => void | Promise<void>,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await assertion();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (lastError) throw lastError;
}

type AskAgentProjectedMessageForTest = {
  id?: string;
  role: string;
  content: string;
  memoryDisclosure?: {
    status: string;
    summaryCount: number;
    transcriptExcerptCount: number;
    sources: Array<{
      kind: string;
      label: string;
      title?: string;
      score?: number;
    }>;
  };
};

type AskAgentToolLoopTestClient = Pick<
  BrowserGatewayAskAgentModelClient,
  "complete" | "completeWithToolCalls"
>;

async function provisionAskAgentModelForTest(params: {
  helperBase: string;
  discovery: { clientSharedSecret: string; helperGenerationId: string };
  grantCredential?: boolean;
  credentialMethod?: "oauth" | "apiKey";
  credentialBearerToken?: string;
  providerId?: string;
  model?: Record<string, unknown>;
  models?: Array<Record<string, unknown>>;
  openAiCompatibleRuntimeProfiles?: Record<string, unknown>;
  promptProfileResolutions?: Record<string, unknown>;
  ownerId?: string;
  ownerKind?: "vscode" | "desktop";
  ownerGenerationId?: string;
  instanceId?: string;
  memoryRuntime?: BrowserGatewayMemoryRuntimeDescriptor;
}): Promise<Record<string, string>> {
  const ownerId = params.ownerId ?? "vscode-owner";
  const ownerGenerationId = params.ownerGenerationId ?? "vscode-generation-1";
  const instanceId = params.instanceId ?? "vscode-instance-1";
  const internalHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.discovery.clientSharedSecret}`,
  };
  const ownerRegistration = await fetch(
    `${params.helperBase}/internal/core-owners/register`,
    {
      method: "POST",
      headers: internalHeaders,
      body: JSON.stringify({
        ownerId,
        ownerKind: params.ownerKind ?? "vscode",
        displayName: "Test Model Owner",
        scope:
          params.ownerKind === "desktop"
            ? { kind: "projectless", scopeId: "ask", displayName: "Ask" }
            : {
                kind: "workspace",
                workspaceId: "workspace-test",
                displayName: "Workspace Test",
              },
        ownerGenerationId,
        instanceId,
        processId: process.pid,
        memoryRuntime: params.memoryRuntime,
      }),
    },
  );
  expect(ownerRegistration.ok).toBe(true);
  const catalogPublication = await fetch(
    `${params.helperBase}/internal/model-catalog`,
    {
      method: "POST",
      headers: internalHeaders,
      body: JSON.stringify({
        publishedByOwnerId: ownerId,
        publishedByOwnerGenerationId: ownerGenerationId,
        helperGenerationId: params.discovery.helperGenerationId,
        models: params.models ?? [
          params.model ?? {
            id: "gpt-5.6-luna",
            displayName: "GPT-5.6 Luna",
            providerId: "openai-codex",
            contextWindow: 1_050_000,
            reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
            defaultReasoningEffort: "medium",
            authenticated: true,
          },
        ],
        ...(params.openAiCompatibleRuntimeProfiles
          ? {
              openAiCompatibleRuntimeProfiles:
                params.openAiCompatibleRuntimeProfiles,
            }
          : {}),
        ...(params.promptProfileResolutions
          ? { promptProfileResolutions: params.promptProfileResolutions }
          : {}),
      }),
    },
  );
  expect(catalogPublication.ok).toBe(true);
  if (params.grantCredential !== false) {
    const credentialGrant = await fetch(
      `${params.helperBase}/internal/model-auth/credentials`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          providerId: params.providerId ?? "openai-codex",
          method: params.credentialMethod ?? "oauth",
          bearerToken: params.credentialBearerToken ?? "test-token",
          grantedByOwnerId: ownerId,
          grantedByOwnerGenerationId: ownerGenerationId,
          modelScopes: ["chat"],
          helperGenerationId: params.discovery.helperGenerationId,
          ttlMs: 60_000,
        }),
      },
    );
    expect(credentialGrant.ok).toBe(true);
  }
  return internalHeaders;
}

async function makeAskAgentToolLoopTestHarness(params: {
  modelClient: AskAgentToolLoopTestClient;
  ownerKind?: "vscode" | "desktop";
  helperVersion?: string;
  streamingMetrics?: StreamingBaselineRecorder;
  grantCredential?: boolean;
  credentialMethod?: "oauth" | "apiKey";
  providerId?: string;
  model?: Record<string, unknown>;
  models?: Array<Record<string, unknown>>;
  openAiCompatibleRuntimeProfiles?: Record<string, unknown>;
  promptProfileResolutions?: Record<string, unknown>;
  cachedWebPolicy?: Parameters<
    BrowserGatewayAskAgentPreferencesStore["update"]
  >[0]["webPolicy"];
  askAgentAutonomousMemoryRuntime?: BrowserGatewayAutonomousMemoryRuntime;
  memoryRuntime?: BrowserGatewayMemoryRuntimeDescriptor;
  beforeAskAgentSnapshotPublish?: (
    publication: AskAgentControllerPublication,
  ) => void | Promise<void>;
  standaloneMcpRuntime?: StandaloneAskAgentMcpRuntime;
  /** Defaults to null so tests never read the developer's home folder. */
  askAgentInstructionsHomeDir?: string | null;
  /** Defaults to null so tests never create real scratch folders. */
  askAgentSandbox?: AskAgentSandboxWorkspace | null;
  askAgentCommandPolicy?: AskAgentCommandPolicy;
}): Promise<{
  helper: BrowserGatewayHelper;
  helperServer: http.Server;
  helperBase: string;
  cookie: string;
  askAgentLogPath: string;
  askAgentHistoryPath: string;
  preferencesStore: BrowserGatewayAskAgentPreferencesStore;
}> {
  const extensionRootPath = await makeExtensionRoot();
  const helperPort = await getAvailablePort();
  const helperServer = http.createServer();
  const askAgentLogPath = path.join(
    os.tmpdir(),
    `.tmp-ask-agent-tool-loop-${Date.now()}-${Math.random()}.jsonl`,
  );
  const storeDir = await fs.mkdtemp(
    path.join(os.tmpdir(), ".tmp-ask-agent-tool-loop-store-"),
  );
  const preferencesStore = new BrowserGatewayAskAgentPreferencesStore({
    filePath: path.join(storeDir, "preferences.json"),
  });
  const askAgentHistoryPath = path.join(storeDir, "history.json");
  if (params.cachedWebPolicy) {
    await preferencesStore.update({ webPolicy: params.cachedWebPolicy });
  }
  const helper = new BrowserGatewayHelper(
    {
      port: helperPort,
      helperVersion: params.helperVersion ?? "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
      askAgentLogPath,
      standaloneMcp: Boolean(params.standaloneMcpRuntime),
    },
    helperServer,
    {
      askAgentModelClient: params.modelClient,
      askAgentPreferencesStore: preferencesStore,
      askAgentHistoryStore: new BrowserGatewayAskAgentHistoryStore({
        filePath: askAgentHistoryPath,
      }),
      askAgentMemoryStore: new BrowserGatewayAskAgentMemoryStore({
        filePath: path.join(storeDir, "memory.json"),
      }),
      askAgentAutonomousMemoryRuntime: params.askAgentAutonomousMemoryRuntime,
      standaloneMcpRuntime: params.standaloneMcpRuntime,
      streamingMetrics: params.streamingMetrics,
      beforeAskAgentSnapshotPublish: params.beforeAskAgentSnapshotPublish,
      askAgentInstructionsHomeDir: params.askAgentInstructionsHomeDir ?? null,
      askAgentSandbox: params.askAgentSandbox ?? null,
      askAgentCommandPolicy:
        params.askAgentCommandPolicy ??
        new AskAgentCommandPolicy({
          filePath: path.join(storeDir, "command-policy.json"),
        }),
    },
  );
  helperServer.on("request", helper.handleRequest);
  await helper.start();
  const helperBase = `http://127.0.0.1:${helperPort}`;
  const root = await fetch(`${helperBase}/`);
  const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
  const discovery = JSON.parse(
    await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
  ) as { clientSharedSecret: string; helperGenerationId: string };
  const internalHeaders = await provisionAskAgentModelForTest({
    helperBase,
    discovery,
    ownerKind: params.ownerKind,
    grantCredential: params.grantCredential,
    credentialMethod: params.credentialMethod,
    providerId: params.providerId,
    model: params.model,
    models: params.models,
    openAiCompatibleRuntimeProfiles: params.openAiCompatibleRuntimeProfiles,
    promptProfileResolutions: params.promptProfileResolutions,
    memoryRuntime: params.memoryRuntime,
  });
  const owner = await fetch(`${helperBase}/api/ask-agent/session`, {
    headers: { Cookie: cookie },
  });
  const ownerPayload = (await owner.json()) as {
    ownerRegistration: {
      owner: { ownerId: string };
      ownerGenerationId: string;
    };
  };
  if (params.grantCredential !== false) {
    const leaseGrant = await fetch(`${helperBase}/internal/model-auth/leases`, {
      method: "POST",
      headers: internalHeaders,
      body: JSON.stringify({
        providerId: params.providerId ?? "openai-codex",
        method: params.credentialMethod ?? "oauth",
        grantedByOwnerId: "vscode-owner",
        grantedToOwnerId: ownerPayload.ownerRegistration.owner.ownerId,
        grantedToOwnerGenerationId:
          ownerPayload.ownerRegistration.ownerGenerationId,
        modelScopes: ["chat"],
        helperGenerationId: discovery.helperGenerationId,
        ttlMs: 60_000,
        auditId: "ask-agent-tool-loop-test",
      }),
    });
    expect(leaseGrant.ok).toBe(true);
  }
  return {
    helper,
    helperServer,
    helperBase,
    cookie,
    askAgentLogPath,
    askAgentHistoryPath,
    preferencesStore,
  };
}

function getLatestStringUserMessage(
  messages: readonly CoreModelMessage[] | undefined,
): string {
  const message = [...(messages ?? [])]
    .reverse()
    .find((candidate) => candidate.role === "user");
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function makeAskAgentToolLoopClient(
  completeWithToolCalls: (
    params: BrowserGatewayAskAgentCompletionParams,
  ) => Promise<BrowserGatewayAskAgentCompletionResult>,
): AskAgentToolLoopTestClient {
  return {
    complete: async (params) => (await completeWithToolCalls(params)).text,
    completeWithToolCalls,
  };
}

async function makeExtensionRoot(): Promise<string> {
  const extensionRootPath = await fs.mkdtemp(
    path.join(os.tmpdir(), ".tmp-helper-extension-root-"),
  );
  await fs.mkdir(path.join(extensionRootPath, "dist"), { recursive: true });
  await fs.mkdir(path.join(extensionRootPath, "media"), { recursive: true });
  await fs.writeFile(
    path.join(extensionRootPath, "dist", "browser-gateway.js"),
    "console.log('gateway');",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "dist", "browser-gateway.css"),
    "body{}",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "dist", "browser-gateway-notifications.js"),
    "self.addEventListener('notificationclick', () => {});",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "dist", "codicon.css"),
    "@font-face{}",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "dist", "codicon.ttf"),
    "font",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "media", "icon.png"),
    "icon",
    "utf-8",
  );
  await fs.writeFile(
    path.join(extensionRootPath, "media", "agentlink-terminal.svg"),
    "<svg></svg>",
    "utf-8",
  );
  return extensionRootPath;
}

describe("BrowserGatewayHelper proxy routing", () => {
  const servers: http.Server[] = [];
  const isolatedStoreDirs: string[] = [];
  const localCaDirs: string[] = [];
  let helper: BrowserGatewayHelper | null = null;

  type BrowserGatewayHelperInjectables = NonNullable<
    ConstructorParameters<typeof BrowserGatewayHelper>[2]
  >;

  async function createIsolatedHelper(
    options: HelperRuntimeOptions,
    server: http.Server,
    injectables: BrowserGatewayHelperInjectables = {},
  ): Promise<BrowserGatewayHelper> {
    const storeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-browser-gateway-helper-store-"),
    );
    isolatedStoreDirs.push(storeDir);
    return new BrowserGatewayHelper(options, server, {
      ...injectables,
      askAgentPreferencesStore:
        injectables.askAgentPreferencesStore ??
        new BrowserGatewayAskAgentPreferencesStore({
          filePath: path.join(storeDir, "preferences.json"),
        }),
      askAgentHistoryStore:
        injectables.askAgentHistoryStore ??
        new BrowserGatewayAskAgentHistoryStore({
          filePath: path.join(storeDir, "history.json"),
        }),
      askAgentMemoryStore:
        injectables.askAgentMemoryStore ??
        new BrowserGatewayAskAgentMemoryStore({
          filePath: path.join(storeDir, "memory.json"),
        }),
    });
  }

  afterEach(async () => {
    if (helper) {
      await helper.stop("test-cleanup");
      helper = null;
    }
    while (servers.length > 0) {
      const server = servers.pop()!;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    while (isolatedStoreDirs.length > 0) {
      const dir = isolatedStoreDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
    while (localCaDirs.length > 0) {
      const dir = localCaDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
    try {
      await fs.unlink(
        path.join(os.homedir(), ".agentlink", "browser-gateways.json"),
      );
    } catch {
      // ignore
    }
    vi.restoreAllMocks();
    await clearBrowserGatewayHelperDiscovery();
  });

  it("requires shared-secret auth for internal lease endpoints", async () => {
    const extensionRootPath = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-extension-root-"),
    );
    await fs.mkdir(path.join(extensionRootPath, "dist"), { recursive: true });
    await fs.mkdir(path.join(extensionRootPath, "media"), { recursive: true });
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.js"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.ttf"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "media", "icon.png"),
      "",
      "utf-8",
    );

    const helperPort = 47200;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;

    const unauthorized = await fetch(`${helperBase}/internal/client/lease`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "client-a" }),
    });
    expect(unauthorized.status).toBe(401);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string };

    const authorized = await fetch(`${helperBase}/internal/client/lease`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${discovery.clientSharedSecret}`,
      },
      body: JSON.stringify({ clientId: "client-a" }),
    });
    expect(authorized.ok).toBe(true);

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("serves the LAN browser gateway through HTTPS when local-CA access is enabled", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailableConsecutivePorts();
    const helperServer = http.createServer();
    servers.push(helperServer);
    const localCaDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-browser-gateway-local-ca-"),
    );
    localCaDirs.push(localCaDir);
    const originalHome = process.env.HOME;
    process.env.HOME = localCaDir;
    try {
      helper = await createIsolatedHelper(
        {
          port: helperPort,
          helperVersion: "test-version",
          idleShutdownMs: 120_000,
          extensionRootPath,
          lanAccess: true,
          secureLanAccess: true,
        },
        helperServer,
      );
      helperServer.on("request", helper.handleRequest);
      await helper.start();

      const securePort = helperPort + 1;
      const discovery = JSON.parse(
        await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
      ) as {
        secureLanAccess?: boolean;
        localCaCertificatePath?: string;
        lanUrls?: string[];
      };
      expect(discovery.secureLanAccess).toBe(true);
      expect(discovery.localCaCertificatePath).toContain(
        "agentlink-local-ca.pem",
      );
      expect(discovery.lanUrls).toEqual([]);
      expect(helperServer.address()).toMatchObject({ address: "127.0.0.1" });
      expect(
        (
          helper as unknown as {
            httpsServer: https.Server;
          }
        ).httpsServer.address(),
      ).toMatchObject({ address: "0.0.0.0", port: securePort });

      const localCa = await fs.readFile(
        discovery.localCaCertificatePath!,
        "utf-8",
      );
      const secureResponse = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          const request = https.get(
            {
              hostname: "127.0.0.1",
              servername: "localhost",
              port: securePort,
              path: "/health",
              ca: localCa,
            },
            resolve,
          );
          request.once("error", reject);
        },
      );
      expect(secureResponse.statusCode).toBe(200);
      secureResponse.resume();
    } finally {
      process.env.HOME = originalHome;
      await fs.rm(extensionRootPath, { recursive: true, force: true });
    }
  });

  it("serves authenticated Ask Agent projectless slash commands", async () => {
    const extensionRootPath = await makeExtensionRoot();

    const helperPort = 47206;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const unauthorized = await fetch(
      `${helperBase}/api/ask-agent/slash-commands`,
    );
    expect(unauthorized.status).toBe(401);

    const bootstrap = await fetch(helperBase);
    const cookie = bootstrap.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("agentlink_bg_session=");

    const authorized = await fetch(
      `${helperBase}/api/ask-agent/slash-commands`,
      {
        headers: { Cookie: cookie.split(";")[0] ?? "" },
      },
    );
    expect(authorized.status).toBe(200);
    const body = (await authorized.json()) as {
      commands: Array<{ name: string; source: string; builtin: boolean }>;
    };
    const commandNames = body.commands.map((command) => command.name);
    expect(commandNames).toContain("remember");
    expect(commandNames).toContain("mcp");
    expect(commandNames).toContain("mcp-config");
    expect(commandNames).toContain("mcp-refresh");
    expect(commandNames).toContain("memory");
    expect(commandNames).toContain("skill:skill-writing");
    expect(commandNames).not.toContain("new");
    expect(commandNames).not.toContain("mode");
    expect(commandNames).not.toContain("checkpoint");
    expect(commandNames).not.toContain("revert");
    expect(commandNames).not.toContain("btw");
    expect(commandNames).not.toContain("pair");
    expect(body.commands.every((command) => command.source !== "project")).toBe(
      true,
    );
    expect(
      body.commands
        .filter((command) => command.builtin)
        .map((command) => command.name)
        .sort(),
    ).toEqual(["mcp", "mcp-config", "mcp-refresh", "memory"]);

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("creates authoritative Ask Agent proposals without writing until approval", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const homeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-home-"),
    );
    const originalHome = process.env.HOME;
    process.env.HOME = homeDir;

    try {
      const helperPort = 47207;
      const helperServer = http.createServer();
      servers.push(helperServer);

      const options: HelperRuntimeOptions = {
        port: helperPort,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath,
      };
      helper = await createIsolatedHelper(options, helperServer);
      helperServer.on("request", helper.handleRequest);
      await helper.start();

      const helperBase = `http://127.0.0.1:${helperPort}`;
      const bootstrap = await fetch(helperBase);
      const cookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
      expect(cookie).toContain("agentlink_bg_session=");

      for (const scope of [undefined, "global", "project"]) {
        const invalidProposal = await fetch(
          `${helperBase}/api/ask-agent/memory/proposal`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify({
              tier: "skill",
              scope,
              operation: "add",
              name: "team-skill",
              skill_directory: ".agents/skills",
              content:
                "---\nname: team-skill\ndescription: Example workflow.\n---\n",
            }),
          },
        );
        expect(invalidProposal.status).toBe(400);
        expect(await invalidProposal.json()).toEqual({
          error: "project_skill_directory_unavailable",
        });
      }
      await expect(
        fs.access(path.join(homeDir, ".agentlink", "skills")),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const instructionsPath = path.join(homeDir, ".agentlink", "AGENTS.md");
      const proposal = await fetch(
        `${helperBase}/api/ask-agent/memory/proposal`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookie,
          },
          body: JSON.stringify({
            tier: "instructions",
            scope: "global",
            operation: "add",
            title: "Add validation instruction",
            rationale: "Authoritative configuration requires explicit review.",
            content: "Use checklist-based smoke-test notes.",
          }),
        },
      );
      expect(proposal.status).toBe(200);
      const proposalBody = (await proposal.json()) as {
        approval: { id: string; memoryContent?: string };
        snapshot: { ui: { approval: { id: string; kind: string } | null } };
      };
      expect(proposalBody.snapshot.ui.approval).toMatchObject({
        id: proposalBody.approval.id,
        kind: "memory",
      });
      await expect(
        fs.readFile(instructionsPath, "utf-8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });

      const accepted = await fetch(
        `${helperBase}/api/ask-agent/memory/approval`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookie,
          },
          body: JSON.stringify({
            id: proposalBody.approval.id,
            decision: "accept",
            editedContent: proposalBody.approval.memoryContent,
          }),
        },
      );
      expect(accepted.status).toBe(200);
      const acceptedBody = (await accepted.json()) as {
        snapshot: { ui: { approval: null | unknown } };
      };
      expect(acceptedBody.snapshot.ui.approval).toBeNull();
      await expect(fs.readFile(instructionsPath, "utf-8")).resolves.toContain(
        "Use checklist-based smoke-test notes.",
      );
    } finally {
      process.env.HOME = originalHome;
      await fs.rm(homeDir, { recursive: true, force: true });
      await fs.rm(extensionRootPath, { recursive: true, force: true });
    }
  });

  it("rejects legacy low-authority nudge proposals without dismissing the nudge", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const homeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-home-"),
    );
    const originalHome = process.env.HOME;
    process.env.HOME = homeDir;

    try {
      const helperPort = 47217;
      const helperServer = http.createServer();
      servers.push(helperServer);
      const options: HelperRuntimeOptions = {
        port: helperPort,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath,
      };
      helper = await createIsolatedHelper(options, helperServer);
      helperServer.on("request", helper.handleRequest);
      await helper.start();

      const helperBase = `http://127.0.0.1:${helperPort}`;
      const bootstrap = await fetch(helperBase);
      const cookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
      const session = await fetch(`${helperBase}/api/ask-agent/session`, {
        headers: { Cookie: cookie },
      });
      const sessionBody = (await session.json()) as {
        session: { sessionId: string };
      };
      const memoryPath = path.join(homeDir, ".agentlink", "memory.md");

      const send = await fetch(`${helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sessionId: sessionBody.session.sessionId,
          text: "Going forward, always ask me before switching modes.",
        }),
      });
      expect(send.status).toBe(200);
      const sendBody = (await send.json()) as {
        snapshot: {
          ui: {
            approval: null | unknown;
            memoryCandidateNudge: null | {
              id: string;
              content: string;
              suggestedScope: string;
            };
          };
        };
      };
      expect(sendBody.snapshot.ui.approval).toBeNull();
      expect(sendBody.snapshot.ui.memoryCandidateNudge).toMatchObject({
        content: "Going forward, always ask me before switching modes",
        suggestedScope: "global",
      });
      await expect(fs.readFile(memoryPath, "utf-8")).rejects.toMatchObject({
        code: "ENOENT",
      });

      const proposal = await fetch(
        `${helperBase}/api/ask-agent/memory/proposal`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            nudgeId: sendBody.snapshot.ui.memoryCandidateNudge?.id,
            tier: "memory",
            scope: "global",
            operation: "add",
            title: "Remember from Ask Agent",
            rationale:
              "User approved reviewing a Browser Ask Agent memory nudge.",
            content: sendBody.snapshot.ui.memoryCandidateNudge?.content,
          }),
        },
      );
      expect(proposal.status).toBe(400);
      await expect(proposal.json()).resolves.toEqual({
        error: "invalid_memory_tier",
      });
      const afterRejection = await fetch(
        `${helperBase}/api/ask-agent/session`,
        {
          headers: { Cookie: cookie },
        },
      );
      await expect(afterRejection.json()).resolves.toMatchObject({
        snapshot: {
          ui: {
            approval: null,
            memoryCandidateNudge: {
              id: sendBody.snapshot.ui.memoryCandidateNudge?.id,
            },
          },
        },
      });
      await expect(fs.readFile(memoryPath, "utf-8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      process.env.HOME = originalHome;
      await fs.rm(homeDir, { recursive: true, force: true });
      await fs.rm(extensionRootPath, { recursive: true, force: true });
    }
  });

  it("clears only confirmed derived Ask Agent memory summaries", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const homeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-home-"),
    );
    const originalHome = process.env.HOME;
    process.env.HOME = homeDir;

    try {
      const helperPort = 47208;
      const helperServer = http.createServer();
      servers.push(helperServer);
      const askAgentHistoryPath = path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
        "history.json",
      );
      const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
        filePath: askAgentHistoryPath,
      });
      const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
        filePath: path.join(
          await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
          "memory.json",
        ),
      });
      const rawTranscriptText =
        "Raw transcript text must stay in history only.";
      await askAgentHistoryStore.write({
        activeSessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
        sessions: [
          {
            id: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
            title: "Ask Agent",
            createdAt: 100,
            lastActiveAt: 200,
            nextMessageSequence: 2,
            messages: [
              {
                id: "raw-user",
                role: "user",
                content: rawTranscriptText,
                timestamp: 150,
                blocks: [{ type: "text", text: rawTranscriptText }],
              },
            ],
          },
        ],
      });
      await askAgentMemoryStore.upsertSessionMemory({
        sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
        title: "Derived summary title",
        createdAt: 100,
        lastActiveAt: 200,
        messageCount: 1,
        sourceRevision: "revision-a",
        summary: "Private derived session summary should not be exposed.",
        topics: ["memory"],
        decisions: [],
        openQuestions: [],
        durableCandidateHints: [],
        updatedAt: 300,
      });
      await askAgentMemoryStore.upsertChunk({
        id: "chunk-a",
        sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
        sourceMessageIds: ["raw-user"],
        startMessageIndex: 0,
        endMessageIndex: 0,
        sourceRevision: "revision-a",
        summary: "Private derived chunk summary should not be exposed.",
        keywords: ["memory"],
        entities: ["Ask Agent"],
        createdAt: 300,
        updatedAt: 300,
      });
      await fs.mkdir(path.join(homeDir, ".agentlink"), { recursive: true });
      const durableMemoryPath = path.join(homeDir, ".agentlink", "memory.md");
      await fs.writeFile(
        durableMemoryPath,
        "- Durable memory should remain.\n",
        "utf-8",
      );

      const options: HelperRuntimeOptions = {
        port: helperPort,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath,
      };
      helper = await createIsolatedHelper(options, helperServer, {
        askAgentHistoryStore,
        askAgentMemoryStore,
      });
      helperServer.on("request", helper.handleRequest);
      await helper.start();

      const helperBase = `http://127.0.0.1:${helperPort}`;
      const bootstrap = await fetch(helperBase);
      const cookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
      expect(cookie).toContain("agentlink_bg_session=");

      const status = await fetch(`${helperBase}/api/ask-agent/memory`, {
        headers: { Cookie: cookie },
      });
      expect(status.ok).toBe(true);
      const statusText = await status.text();
      expect(statusText).toContain("Derived summary title");
      expect(statusText).toContain("sessionSummaryCount");
      expect(statusText).toContain("chunkSummaryCount");
      expect(statusText).not.toContain("Private derived session summary");
      expect(statusText).not.toContain("Private derived chunk summary");
      expect(statusText).not.toContain(rawTranscriptText);

      const unconfirmedClear = await fetch(
        `${helperBase}/api/ask-agent/memory/clear`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ confirm: false }),
        },
      );
      expect(unconfirmedClear.status).toBe(400);
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: [
          expect.objectContaining({
            sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
          }),
        ],
        chunks: [expect.objectContaining({ id: "chunk-a" })],
      });

      const confirmedClear = await fetch(
        `${helperBase}/api/ask-agent/memory/clear`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ confirm: true }),
        },
      );
      expect(confirmedClear.ok).toBe(true);
      await expect(confirmedClear.json()).resolves.toMatchObject({
        ok: true,
        memory: {
          sessionSummaryCount: 0,
          chunkSummaryCount: 0,
          totalSummaryCount: 0,
          lastUpdatedAt: null,
          recentSessions: [],
        },
      });
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: [],
        chunks: [],
      });
      await expect(askAgentHistoryStore.read()).resolves.toMatchObject({
        sessions: [
          expect.objectContaining({
            messages: [expect.objectContaining({ content: rawTranscriptText })],
          }),
        ],
      });
      await expect(fs.readFile(durableMemoryPath, "utf-8")).resolves.toContain(
        "Durable memory should remain.",
      );
    } finally {
      process.env.HOME = originalHome;
      await fs.rm(homeDir, { recursive: true, force: true });
      await fs.rm(extensionRootPath, { recursive: true, force: true });
    }
  });

  it("keeps a new Ask Agent session active across a helper restart and routes the first send to it", async () => {
    const modelClient = makeAskAgentToolLoopClient(async () => ({
      text: "Test response",
      toolCalls: [],
    }));
    const extensionRootPath = await makeExtensionRoot();
    const askAgentHistoryPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
      "history.json",
    );
    const previousSessionId = "browser-gateway:ask-agent:previous";
    await new BrowserGatewayAskAgentHistoryStore({
      filePath: askAgentHistoryPath,
    }).write({
      activeSessionId: previousSessionId,
      sessions: [
        {
          id: previousSessionId,
          title: "Previous conversation",
          createdAt: 100,
          lastActiveAt: 200,
          nextMessageSequence: 3,
          messages: [
            {
              id: "previous-user",
              role: "user",
              content: "Earlier question",
              timestamp: 150,
              blocks: [{ type: "text", text: "Earlier question" }],
            },
            {
              id: "previous-assistant",
              role: "assistant",
              content: "Earlier answer",
              timestamp: 160,
              blocks: [{ type: "text", text: "Earlier answer" }],
            },
          ],
        },
      ],
    });

    try {
      const firstPort = await getAvailablePort();
      const firstServer = http.createServer();
      servers.push(firstServer);
      helper = await createIsolatedHelper(
        {
          port: firstPort,
          helperVersion: "test-version",
          idleShutdownMs: 120_000,
          extensionRootPath,
        },
        firstServer,
        {
          askAgentModelClient: modelClient,
          askAgentHistoryStore: new BrowserGatewayAskAgentHistoryStore({
            filePath: askAgentHistoryPath,
          }),
        },
      );
      firstServer.on("request", helper.handleRequest);
      await helper.start();
      const firstBase = `http://127.0.0.1:${firstPort}`;
      const bootstrap = await fetch(firstBase);
      const cookie = bootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
      await bootstrap.text();

      const before = (await (
        await fetch(`${firstBase}/api/ask-agent/session`, {
          headers: { Cookie: cookie },
        })
      ).json()) as {
        snapshot: {
          session: {
            foreground: { sessionId: string; projectedMessages: unknown[] };
          };
        };
      };
      expect(before.snapshot.session.foreground.sessionId).toBe(
        previousSessionId,
      );

      // The browser mints the new session id and passes it along.
      const mintedSessionId = "browser-gateway:ask-agent:minted-by-client";
      const created = (await (
        await fetch(`${firstBase}/api/ask-agent/session/new`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ mode: "ask", sessionId: mintedSessionId }),
        })
      ).json()) as {
        ok?: boolean;
        snapshot: {
          session: {
            foreground: { sessionId: string; projectedMessages: unknown[] };
          };
        };
      };
      expect(created.ok).toBe(true);
      expect(created.snapshot.session.foreground.sessionId).toBe(
        mintedSessionId,
      );
      expect(created.snapshot.session.foreground.projectedMessages).toEqual([]);

      // The fresh (still empty) session must survive persistence.
      await expect(
        new BrowserGatewayAskAgentHistoryStore({
          filePath: askAgentHistoryPath,
        }).read(),
      ).resolves.toMatchObject({ activeSessionId: mintedSessionId });

      // Simulate the constant helper churn (idle shutdown, dogfood installs,
      // VS Code reloads) between clicking "New Chat" and sending.
      await helper.stop("test-restart");
      helper = null;

      const secondPort = await getAvailablePort();
      const secondServer = http.createServer();
      servers.push(secondServer);
      helper = await createIsolatedHelper(
        {
          port: secondPort,
          helperVersion: "test-version",
          idleShutdownMs: 120_000,
          extensionRootPath,
        },
        secondServer,
        {
          askAgentModelClient: modelClient,
          askAgentHistoryStore: new BrowserGatewayAskAgentHistoryStore({
            filePath: askAgentHistoryPath,
          }),
        },
      );
      secondServer.on("request", helper.handleRequest);
      await helper.start();
      const secondBase = `http://127.0.0.1:${secondPort}`;
      const secondBootstrap = await fetch(secondBase);
      const secondCookie =
        secondBootstrap.headers.get("set-cookie")?.split(";")[0] ?? "";
      await secondBootstrap.text();

      const restored = (await (
        await fetch(`${secondBase}/api/ask-agent/session`, {
          headers: { Cookie: secondCookie },
        })
      ).json()) as {
        snapshot: {
          session: {
            foreground: { sessionId: string; projectedMessages: unknown[] };
          };
        };
      };
      expect(restored.snapshot.session.foreground.sessionId).toBe(
        mintedSessionId,
      );
      expect(restored.snapshot.session.foreground.projectedMessages).toEqual(
        [],
      );

      const sent = (await (
        await fetch(`${secondBase}/api/ask-agent/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: secondCookie },
          body: JSON.stringify({
            sessionId: mintedSessionId,
            text: "First message of the new chat",
          }),
        })
      ).json()) as {
        ok?: boolean;
        snapshot: {
          session: {
            foreground: {
              sessionId: string;
              projectedMessages: Array<{ role: string; content: string }>;
            };
          };
        };
      };
      expect(sent.ok).toBe(true);
      expect(sent.snapshot.session.foreground.sessionId).toBe(mintedSessionId);
      const sentContents =
        sent.snapshot.session.foreground.projectedMessages.map(
          (message) => message.content,
        );
      expect(sentContents).toContain("First message of the new chat");
      expect(sentContents).not.toContain("Earlier question");

      // Even a session id the helper has never seen (for example minted while
      // a hung helper never processed session/new) is materialized by its
      // first send instead of falling back to the previous conversation.
      const unseenSessionId = "browser-gateway:ask-agent:never-seen";
      const recovered = (await (
        await fetch(`${secondBase}/api/ask-agent/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: secondCookie },
          body: JSON.stringify({
            sessionId: unseenSessionId,
            text: "Message for a lost session",
          }),
        })
      ).json()) as {
        ok?: boolean;
        snapshot: {
          session: {
            foreground: {
              sessionId: string;
              projectedMessages: Array<{ role: string; content: string }>;
            };
          };
        };
      };
      expect(recovered.ok).toBe(true);
      expect(recovered.snapshot.session.foreground.sessionId).toBe(
        unseenSessionId,
      );
      expect(
        recovered.snapshot.session.foreground.projectedMessages.map(
          (message) => message.content,
        ),
      ).toContain("Message for a lost session");

      // Ids that do not look like Ask Agent sessions are still rejected.
      const rejected = await fetch(`${secondBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: secondCookie },
        body: JSON.stringify({
          sessionId: "not-an-ask-agent-session",
          text: "Should not create anything",
        }),
      });
      expect(rejected.status).toBe(404);
    } finally {
      await fs.rm(extensionRootPath, { recursive: true, force: true });
      await fs.rm(path.dirname(askAgentHistoryPath), {
        recursive: true,
        force: true,
      });
    }
  });

  it("serves owner-bound update checks through the real lease composition without model credentials", async () => {
    const extensionRootPath = await makeExtensionRoot();
    isolatedStoreDirs.push(extensionRootPath);
    const storeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-update-route-"),
    );
    isolatedStoreDirs.push(storeDir);
    const preferences = new BrowserGatewayAskAgentPreferencesStore({
      filePath: path.join(storeDir, "preferences.json"),
    });
    await preferences.update({ modelOwnerId: "desktop-update-owner" });
    const port = await getAvailablePort();
    const server = http.createServer();
    servers.push(server);
    helper = await createIsolatedHelper(
      {
        port,
        helperVersion: "test",
        idleShutdownMs: 120_000,
        extensionRootPath,
      },
      server,
      { askAgentPreferencesStore: preferences },
    );
    server.on("request", helper.handleRequest);
    await helper.start();
    const base = `http://127.0.0.1:${port}`;
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf8"),
    ) as { clientSharedSecret: string };
    const root = await fetch(base);
    const headers = {
      Cookie: String(root.headers.get("set-cookie")?.split(";")[0] ?? ""),
    };
    const updatesUrl = `${base}/api/ask-agent/product-updates`;
    expect((await fetch(updatesUrl)).status).toBe(401);
    const unavailable = await fetch(updatesUrl, { headers });
    expect(unavailable.status).toBe(204);
    expect(unavailable.headers.get("cache-control")).toBe("no-store");
    expect(await unavailable.text()).toBe("");
    expect(
      (await fetch(`${updatesUrl}?ownerId=missing`, { headers })).status,
    ).toBe(404);
    expect(
      (await fetch(`${updatesUrl}/check`, { method: "POST", headers })).status,
    ).toBe(404);
    let finish!: (value: ReleaseDiscovery) => void;
    const checked = new Promise<ReleaseDiscovery>((resolve) => {
      finish = resolve;
    });
    const discover = vi.fn(async () => checked);
    const service = new ReleaseUpdateService({
      identity: {
        product: "desktop",
        version: "0.3.0",
        target: "darwin-arm64",
        development: false,
      },
      storageDirectory: path.join(storeDir, "updates"),
      automaticChecks: false,
      client: { discover },
    });
    await service.start();
    const consume = vi.fn(() => service.check(true));
    const lease = new BrowserGatewayHelperLeaseClient({
      helperUrl: base,
      clientId: "update-client",
      clientSharedSecret: discovery.clientSharedSecret,
      coreOwner: {
        ownerId: "desktop-update-owner",
        ownerGenerationId: "update-generation",
        ownerKind: "desktop",
        displayName: "Desktop",
        scope: { kind: "projectless", scopeId: "ask", displayName: "Ask" },
      },
      productUpdates: {
        getSnapshot: () => service.snapshot(),
        onCheckRequested: consume,
      },
      log: vi.fn(),
      renewIntervalMs: 60_000,
    });
    const unsubscribe = service.subscribe(() => {
      void lease.refresh();
    });
    try {
      await lease.start();
      const status = await (await fetch(updatesUrl, { headers })).json();
      expect(status).toMatchObject({
        hostId: "desktop-update-owner",
        generationId: "update-generation",
        state: { status: "idle" },
      });
      expect(
        (
          await fetch(`${updatesUrl}/check?generationId=old`, {
            method: "POST",
            headers,
          })
        ).status,
      ).toBe(404);
      const accepted = await fetch(
        `${updatesUrl}/check?ownerId=desktop-update-owner&generationId=update-generation`,
        { method: "POST", headers },
      );
      expect(accepted.status).toBe(202);
      const pending = await accepted.json();
      expect(pending.state.status).toBe("checking");
      expect(
        (
          await (
            await fetch(`${updatesUrl}/check`, { method: "POST", headers })
          ).json()
        ).requestId,
      ).toBe(pending.requestId);
      await lease.refresh();
      await vi.waitFor(() => expect(discover).toHaveBeenCalledOnce());
      const progress = await (await fetch(updatesUrl, { headers })).json();
      expect(progress).toMatchObject({
        requestId: pending.requestId,
        state: { status: "checking" },
      });
      finish({ records: [], unverifiedVersions: [], complete: true });
      await vi.waitFor(async () => {
        const completed = await (await fetch(updatesUrl, { headers })).json();
        expect(completed).toMatchObject({
          requestId: pending.requestId,
          state: { status: "current" },
        });
      });
      expect(consume).toHaveBeenCalledExactlyOnceWith({
        requestId: pending.requestId,
        expiresAt: pending.expiresAt,
      });
    } finally {
      unsubscribe();
      service.dispose();
      await lease.stop();
    }
    expect((await fetch(updatesUrl, { headers })).status).toBe(204);
  });

  it("tracks authenticated neutral core owner registration and release", async () => {
    const extensionRootPath = await makeExtensionRoot();

    const helperPort = 47205;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as {
      clientSharedSecret: string;
      helperGenerationId?: string;
      dataPlaneFeatures?: string[];
    };
    expect(discovery.helperGenerationId).toBeTruthy();
    expect(discovery.dataPlaneFeatures).toContain(
      "typed-background-results-v1",
    );
    const health = await fetch(`${helperBase}/health`);
    await expect(health.json()).resolves.toMatchObject({
      dataPlaneFeatures: [...BROWSER_GATEWAY_DATA_PLANE_FEATURES],
    });

    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${discovery.clientSharedSecret}`,
    };
    const invalidKind = await fetch(
      `${helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ownerId: "bad-owner",
          ownerKind: "unknown-surface",
          displayName: "Bad Owner",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-1",
            displayName: "Repo",
          },
          ownerGenerationId: "generation-bad",
        }),
      },
    );
    expect(invalidKind.status).toBe(400);

    const invalidScope = await fetch(
      `${helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ownerId: "bad-owner",
          ownerKind: "vscode",
          displayName: "Bad Owner",
          scope: { kind: "workspace" },
          ownerGenerationId: "generation-bad",
        }),
      },
    );
    expect(invalidScope.status).toBe(400);

    const owner = {
      ownerId: "owner-vscode-1",
      ownerKind: "vscode",
      displayName: "VS Code — Repo",
      scope: {
        kind: "workspace",
        workspaceId: "workspace-1",
        displayName: "Repo",
      },
      ownerGenerationId: "generation-1",
      instanceId: "instance-1",
      processId: 123,
    };

    const register = await fetch(
      `${helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(owner),
      },
    );
    expect(register.ok).toBe(true);
    await expect(register.json()).resolves.toMatchObject({
      ok: true,
      dataPlaneFeatures: [...BROWSER_GATEWAY_DATA_PLANE_FEATURES],
      ownerRegistration: {
        owner: {
          ownerId: "owner-vscode-1",
          ownerKind: "vscode",
          scope: { kind: "workspace", workspaceId: "workspace-1" },
        },
        status: "connected",
        ownerGenerationId: "generation-1",
      },
    });

    const heartbeat = await fetch(
      `${helperBase}/internal/core-owners/heartbeat`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ownerId: "owner-vscode-1",
          ownerGenerationId: "generation-1",
          capabilities: [{ capabilityId: "session.send", state: "disabled" }],
        }),
      },
    );
    expect(heartbeat.ok).toBe(true);
    await expect(heartbeat.json()).resolves.toMatchObject({
      ownerRegistration: {
        capabilities: [{ capabilityId: "session.send", state: "disabled" }],
      },
    });

    const staleGenerationHeartbeat = await fetch(
      `${helperBase}/internal/core-owners/heartbeat`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ownerId: "owner-vscode-1",
          ownerGenerationId: "generation-2",
        }),
      },
    );
    expect(staleGenerationHeartbeat.status).toBe(404);

    const list = await fetch(`${helperBase}/internal/core-owners`, { headers });
    expect(list.ok).toBe(true);
    const listBody = (await list.json()) as {
      owners: Array<{
        owner: { ownerId: string };
        status: string;
        ownerGenerationId: string;
      }>;
    };
    expect(
      listBody.owners.find(
        (candidate) => candidate.owner.ownerId === "owner-vscode-1",
      ),
    ).toMatchObject({
      status: "connected",
      ownerGenerationId: "generation-1",
    });

    const release = await fetch(`${helperBase}/internal/client/release`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        clientId: "client-a",
        ownerId: "owner-vscode-1",
        ownerGenerationId: "generation-1",
      }),
    });
    expect(release.ok).toBe(true);
    await expect(release.json()).resolves.toMatchObject({
      ok: true,
      ownerRegistration: {
        owner: { ownerId: "owner-vscode-1" },
        status: "disconnected",
      },
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("mints and validates authenticated model-auth leases for connected owners", async () => {
    const extensionRootPath = await makeExtensionRoot();

    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${discovery.clientSharedSecret}`,
    };

    await fetch(`${helperBase}/internal/core-owners/register`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ownerId: "gateway-owner",
        ownerKind: "browser-gateway",
        displayName: "Ask Agent",
        scope: {
          kind: "projectless",
          scopeId: "ask-agent",
          displayName: "Ask Agent",
        },
        ownerGenerationId: "gateway-generation-1",
      }),
    });

    const missingHelperGeneration = await fetch(
      `${helperBase}/internal/model-auth/leases`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          grantedByOwnerId: "vscode-owner",
          grantedToOwnerId: "gateway-owner",
          grantedToOwnerGenerationId: "gateway-generation-1",
          modelScopes: ["chat"],
        }),
      },
    );
    expect(missingHelperGeneration.status).toBe(400);

    const badHelperGeneration = await fetch(
      `${helperBase}/internal/model-auth/leases`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          grantedByOwnerId: "vscode-owner",
          grantedToOwnerId: "gateway-owner",
          grantedToOwnerGenerationId: "gateway-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: "wrong-helper-generation",
        }),
      },
    );
    expect(badHelperGeneration.status).toBe(409);

    const badOwnerGeneration = await fetch(
      `${helperBase}/internal/model-auth/leases`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          grantedByOwnerId: "vscode-owner",
          grantedToOwnerId: "gateway-owner",
          grantedToOwnerGenerationId: "gateway-generation-2",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
        }),
      },
    );
    expect(badOwnerGeneration.status).toBe(409);

    const leaseResponse = await fetch(
      `${helperBase}/internal/model-auth/leases`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          grantedByOwnerId: "vscode-owner",
          grantedToOwnerId: "gateway-owner",
          grantedToOwnerGenerationId: "gateway-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
          auditId: "audit-1",
        }),
      },
    );
    expect(leaseResponse.ok).toBe(true);
    const leasePayload = (await leaseResponse.json()) as {
      lease: { leaseId: string; helperGenerationId: string };
    };
    expect(leasePayload.lease.helperGenerationId).toBe(
      discovery.helperGenerationId,
    );

    const valid = await fetch(
      `${helperBase}/internal/model-auth/leases/validate`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          leaseId: leasePayload.lease.leaseId,
          ownerId: "gateway-owner",
          ownerGenerationId: "gateway-generation-1",
          modelScope: "chat",
        }),
      },
    );
    await expect(valid.json()).resolves.toEqual({
      ok: true,
      validation: { ok: true },
    });

    const wrongScope = await fetch(
      `${helperBase}/internal/model-auth/leases/validate`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          leaseId: leasePayload.lease.leaseId,
          ownerId: "gateway-owner",
          ownerGenerationId: "gateway-generation-1",
          modelScope: "embeddings",
        }),
      },
    );
    await expect(wrongScope.json()).resolves.toEqual({
      ok: true,
      validation: { ok: false, reason: "scope_not_granted" },
    });

    const revoked = await fetch(
      `${helperBase}/internal/model-auth/leases/revoke`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ leaseId: leasePayload.lease.leaseId }),
      },
    );
    expect(revoked.ok).toBe(true);

    const revokedValidation = await fetch(
      `${helperBase}/internal/model-auth/leases/validate`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          leaseId: leasePayload.lease.leaseId,
          ownerId: "gateway-owner",
          ownerGenerationId: "gateway-generation-1",
          modelScope: "chat",
        }),
      },
    );
    await expect(revokedValidation.json()).resolves.toEqual({
      ok: true,
      validation: { ok: false, reason: "revoked" },
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("serves versioned browser assets with cache revalidation headers", async () => {
    const extensionRootPath = await makeExtensionRoot();
    await fs.mkdir(
      path.join(extensionRootPath, "dist", "browser-gateway-chunks"),
      { recursive: true },
    );
    await fs.writeFile(
      path.join(
        extensionRootPath,
        "dist",
        "browser-gateway-chunks",
        "mermaid-ABC123.js",
      ),
      "export const lazy = true;",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway-monaco.js"),
      "export const editor = true;",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway-monaco.css"),
      ".monaco-editor{}",
      "utf-8",
    );

    const helperPort = 47203;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test version/with spaces",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const rootResponse = await fetch(`${helperBase}/`);
    expect(rootResponse.headers.get("cache-control")).toBe("no-store");
    const html = await rootResponse.text();
    const encodedVersion = "test%20version%2Fwith%20spaces";
    expect(html).toContain(`/agentlink-icon.svg?v=${encodedVersion}`);
    expect(html).toContain(`/agentlink-icon.png?v=${encodedVersion}`);
    expect(html).toContain(`/apple-touch-icon.png?v=${encodedVersion}`);
    expect(html).toContain(`/site.webmanifest?v=${encodedVersion}`);
    expect(html).toContain(`apple-mobile-web-app-title" content="AgentLink"`);
    expect(html).toContain(`/codicon.css?v=${encodedVersion}`);
    expect(html).toContain(`/browser-gateway.css?v=${encodedVersion}`);
    expect(html).toContain(`/browser-gateway.js?v=${encodedVersion}`);

    const iconResponse = await fetch(
      `${helperBase}/agentlink-icon.png?v=${encodedVersion}`,
    );
    expect(iconResponse.ok).toBe(true);
    expect(iconResponse.headers.get("content-type")).toBe("image/png");
    expect(iconResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(iconResponse.headers.get("x-agentlink-helper-version")).toBe(
      "test version/with spaces",
    );

    const svgIconResponse = await fetch(
      `${helperBase}/agentlink-icon.svg?v=${encodedVersion}`,
    );
    expect(svgIconResponse.ok).toBe(true);
    expect(svgIconResponse.headers.get("content-type")).toBe(
      "image/svg+xml; charset=utf-8",
    );
    expect(svgIconResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );

    const manifestResponse = await fetch(
      `${helperBase}/site.webmanifest?v=${encodedVersion}`,
    );
    expect(manifestResponse.ok).toBe(true);
    expect(manifestResponse.headers.get("content-type")).toBe(
      "application/manifest+json; charset=utf-8",
    );
    const manifest = (await manifestResponse.json()) as {
      name?: string;
      short_name?: string;
      theme_color?: string;
      icons?: Array<{ src?: string; sizes?: string; purpose?: string }>;
    };
    expect(manifest.name).toBe("AgentLink Remote");
    expect(manifest.short_name).toBe("AgentLink");
    expect(manifest.theme_color).toBe("#4EC9B0");
    expect(manifest.icons?.[0]).toMatchObject({
      src: "/agentlink-icon.svg",
      sizes: "any",
      purpose: "any",
    });
    expect(manifest.icons?.[1]).toMatchObject({
      src: "/agentlink-icon.png",
      sizes: "256x256",
      purpose: "any",
    });

    const scriptResponse = await fetch(
      `${helperBase}/browser-gateway.js?v=${encodedVersion}`,
    );
    expect(scriptResponse.ok).toBe(true);
    expect(scriptResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(scriptResponse.headers.get("x-agentlink-helper-version")).toBe(
      "test version/with spaces",
    );
    expect(scriptResponse.headers.get("etag")).toBe(
      '"test version/with spaces:dist/browser-gateway.js"',
    );

    const notModifiedResponse = await fetch(
      `${helperBase}/browser-gateway.js`,
      {
        headers: {
          "If-None-Match": '"test version/with spaces:dist/browser-gateway.js"',
        },
      },
    );
    expect(notModifiedResponse.status).toBe(304);
    expect(notModifiedResponse.headers.get("cache-control")).toBe("no-cache");

    const chunkResponse = await fetch(
      `${helperBase}/browser-gateway-chunks/mermaid-ABC123.js`,
    );
    expect(chunkResponse.ok).toBe(true);
    expect(chunkResponse.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(chunkResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(chunkResponse.headers.get("x-agentlink-helper-version")).toBe(
      "test version/with spaces",
    );
    expect(chunkResponse.headers.get("etag")).toBe(
      '"test version/with spaces:dist/browser-gateway-chunks/mermaid-ABC123.js"',
    );

    const notificationsWorkerResponse = await fetch(
      `${helperBase}/browser-gateway-notifications.js?v=${encodedVersion}`,
    );
    expect(notificationsWorkerResponse.ok).toBe(true);
    expect(notificationsWorkerResponse.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(notificationsWorkerResponse.headers.get("cache-control")).toBe(
      "no-cache",
    );
    expect(notificationsWorkerResponse.headers.get("etag")).toBe(
      '"test version/with spaces:dist/browser-gateway-notifications.js"',
    );

    const monacoScriptResponse = await fetch(
      `${helperBase}/browser-gateway-monaco.js`,
    );
    expect(monacoScriptResponse.ok).toBe(true);
    expect(monacoScriptResponse.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(monacoScriptResponse.headers.get("cache-control")).toBe("no-cache");
    const monacoStyleResponse = await fetch(
      `${helperBase}/browser-gateway-monaco.css`,
    );
    expect(monacoStyleResponse.ok).toBe(true);
    expect(monacoStyleResponse.headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );

    for (const rejectedPath of [
      "/browser-gateway-chunks/unexpected-ABC123.css",
      "/browser-gateway-chunks/mermaid-ABC123.js.map",
      "/browser-gateway-chunks/%2e%2e%2fbrowser-gateway.js",
    ]) {
      const rejected = await fetch(`${helperBase}${rejectedPath}`);
      expect(rejected.status).toBe(404);
    }

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("requires browser session cookie for browser-facing helper APIs", async () => {
    const extensionRootPath = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-extension-root-"),
    );
    await fs.mkdir(path.join(extensionRootPath, "dist"), { recursive: true });
    await fs.mkdir(path.join(extensionRootPath, "media"), { recursive: true });
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.js"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.ttf"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "media", "icon.png"),
      "",
      "utf-8",
    );

    const helperPort = 47202;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;

    const unauthorized = await fetch(`${helperBase}/api/instances`);
    expect(unauthorized.status).toBe(401);

    const rootResponse = await fetch(`${helperBase}/`);
    expect(rootResponse.ok).toBe(true);
    const setCookie = rootResponse.headers.get("set-cookie");
    expect(setCookie).toContain("agentlink_bg_session=");

    const authorized = await fetch(`${helperBase}/api/instances`, {
      headers: {
        Cookie: String(setCookie?.split(";")[0] ?? ""),
      },
    });
    expect(authorized.ok).toBe(true);
    await expect(authorized.json()).resolves.toMatchObject({
      dataPlaneMode: "off",
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("accepts authenticated internal shutdown requests", async () => {
    const extensionRootPath = await makeExtensionRoot();

    const helperPort = 47204;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const unauthorized = await fetch(`${helperBase}/internal/shutdown`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(unauthorized.status).toBe(401);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string };

    const authorized = await fetch(`${helperBase}/internal/shutdown`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${discovery.clientSharedSecret}`,
      },
      body: "{}",
    });
    expect(authorized.status).toBe(202);
    await expect(authorized.json()).resolves.toEqual({ ok: true });

    await new Promise((resolve) => setTimeout(resolve, 50));
    const healthController = new AbortController();
    const healthTimer = setTimeout(() => healthController.abort(), 250);
    await expect(
      fetch(`${helperBase}/health`, { signal: healthController.signal }),
    ).rejects.toThrow();
    clearTimeout(healthTimer);

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("serves a helper-owned projectless Ask Agent session without VS Code instances", async () => {
    const extensionRootPath = await makeExtensionRoot();

    const helperPort = 47212;
    const helperServer = http.createServer();
    servers.push(helperServer);
    const askAgentLogPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-log-")),
      "ask-agent.jsonl",
    );
    const askAgentPreferencesPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-preferences-")),
      "preferences.json",
    );
    const askAgentPreferencesStore = new BrowserGatewayAskAgentPreferencesStore(
      {
        filePath: askAgentPreferencesPath,
      },
    );
    const askAgentHistoryPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
      "history.json",
    );
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: askAgentHistoryPath,
    });
    const askAgentMemoryPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
      "memory.json",
    );
    const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
      filePath: askAgentMemoryPath,
    });
    const priorMemorySessionId =
      "browser-gateway:ask-agent:prior-memory-session";
    const nowForPriorMemory = Date.now();
    await askAgentHistoryStore.write({
      activeSessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
      sessions: [
        {
          id: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
          title: "Ask Agent",
          createdAt: nowForPriorMemory,
          lastActiveAt: nowForPriorMemory,
          nextMessageSequence: 1,
          messages: [],
        },
        {
          id: priorMemorySessionId,
          title: "Prior browser memory discussion",
          createdAt: nowForPriorMemory - 10_000,
          lastActiveAt: nowForPriorMemory - 5_000,
          nextMessageSequence: 3,
          messages: [
            {
              id: "prior-user",
              role: "user",
              content:
                "Should Browser Ask Agent memory be injected as user text?",
              timestamp: nowForPriorMemory - 6_000,
              blocks: [
                {
                  type: "text",
                  text: "Should Browser Ask Agent memory be injected as user text?",
                },
              ],
            },
            {
              id: "prior-assistant",
              role: "assistant",
              content:
                "No, memory retrieval should be instructions-only and labeled as background recall.",
              timestamp: nowForPriorMemory - 5_000,
              blocks: [
                {
                  type: "text",
                  text: "No, memory retrieval should be instructions-only and labeled as background recall.",
                },
              ],
            },
          ],
        },
      ],
    });
    const summaryCalls: Array<{ messages: Array<{ content: string }> }> = [];
    const askAgentSummarizer = {
      summarize: async ({ messages }) => {
        summaryCalls.push({
          messages: messages.map((message) => ({ content: message.content })),
        });
        const lastUser = [...messages]
          .reverse()
          .find((message) => message.role === "user");
        return {
          title: "Summarized Ask Agent chat",
          summary: `Rolling summary for ${lastUser?.content ?? "unknown"}`,
          topics: ["ask-agent", "memory"],
          decisions: ["Persist derived memory summaries"],
          openQuestions: [],
          durableCandidateHints: ["Review durable preference candidates"],
          latestTurn: {
            summary: `Latest turn for ${lastUser?.content ?? "unknown"}`,
            keywords: ["latest", "memory"],
            entities: ["Browser Ask Agent"],
          },
        } satisfies BrowserGatewayAskAgentSummaryResult;
      },
    } satisfies BrowserGatewayAskAgentSummarizer;

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
      askAgentLogPath,
    };
    const completeCalls: Array<{ content: string; memoryContext?: string }> =
      [];
    const askAgentModelClient = {
      complete: async ({
        iterationMessages,
        memoryContext,
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        const lastMessage = {
          content: getLatestStringUserMessage(iterationMessages),
        };
        const priorFailureCalls = completeCalls.filter(
          (call) => call.content === "Please fail memory retrieval",
        ).length;
        completeCalls.push({
          content: lastMessage.content,
          memoryContext,
        });
        if (
          lastMessage.content === "Please fail memory retrieval" &&
          priorFailureCalls === 0
        ) {
          throw Object.assign(new Error("test model overloaded"), {
            status: 503,
            code: "overloaded",
          });
        }
        onDelta?.("Model says ");
        await new Promise((resolve) => setTimeout(resolve, 0));
        onDelta?.("hello from cached credentials.");
        return "Model says hello from cached credentials.";
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentMemoryStore,
      askAgentMemorySummaryDebounceMs: 10,
      askAgentPreferencesStore,
      askAgentHistoryStore,
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    const internalHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${discovery.clientSharedSecret}`,
    };
    const root = await fetch(`${helperBase}/`);
    expect(root.ok).toBe(true);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");

    const unauthorized = await fetch(`${helperBase}/api/ask-agent/session`);
    expect(unauthorized.status).toBe(401);

    const sessionResponse = await fetch(`${helperBase}/api/ask-agent/session`, {
      headers: { Cookie: cookie },
    });
    expect(sessionResponse.ok).toBe(true);
    const body = (await sessionResponse.json()) as {
      ok: true;
      ownerRegistration: {
        owner: { ownerId: string; ownerKind: string; scope: { kind: string } };
        ownerGenerationId: string;
      };
      session: {
        sessionId: string;
        mode: string;
        owner: { ownerKind: string };
      };
      snapshot: {
        session: { foreground: { mode: string; sessionId: string } };
      };
    };
    expect(body.ownerRegistration.owner.ownerId).toBe(
      BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
    );
    expect(body.ownerRegistration.owner.ownerKind).toBe("browser-gateway");
    expect(body.ownerRegistration.owner.scope.kind).toBe("projectless");
    expect(body.session.mode).toBe("ask");
    expect(body.session.owner.ownerKind).toBe("browser-gateway");
    expect(body.snapshot.session.foreground.mode).toBe("ask");
    expect(body.snapshot.session.foreground.sessionId).toBe(
      body.session.sessionId,
    );

    const vscodeOwnerResponse = await fetch(
      `${helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          ownerId: "vscode-owner",
          ownerKind: "vscode",
          displayName: "VS Code Test Owner",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-test",
            displayName: "Workspace Test",
          },
          ownerGenerationId: "vscode-generation-1",
          instanceId: "vscode-instance-1",
          processId: process.pid,
        }),
      },
    );
    expect(vscodeOwnerResponse.ok).toBe(true);

    const ownersResponse = await fetch(`${helperBase}/internal/core-owners`, {
      headers: internalHeaders,
    });
    expect(ownersResponse.ok).toBe(true);
    await expect(ownersResponse.json()).resolves.toMatchObject({
      owners: [
        expect.objectContaining({
          owner: expect.objectContaining({
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
          }),
          status: "connected",
          ownerGenerationId: body.ownerRegistration.ownerGenerationId,
        }),
        expect.objectContaining({
          owner: expect.objectContaining({ ownerId: "vscode-owner" }),
          status: "connected",
          ownerGenerationId: "vscode-generation-1",
        }),
      ],
    });

    const leaseResponse = await fetch(
      `${helperBase}/internal/model-auth/leases`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          grantedByOwnerId: "vscode-owner",
          grantedToOwnerId: body.ownerRegistration.owner.ownerId,
          grantedToOwnerGenerationId: body.ownerRegistration.ownerGenerationId,
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
          auditId: "ask-agent-audit-1",
        }),
      },
    );
    expect(leaseResponse.ok).toBe(true);
    const leasePayload = (await leaseResponse.json()) as {
      lease: { leaseId: string };
    };
    const leaseValidation = await fetch(
      `${helperBase}/internal/model-auth/leases/validate`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          leaseId: leasePayload.lease.leaseId,
          ownerId: body.ownerRegistration.owner.ownerId,
          ownerGenerationId: body.ownerRegistration.ownerGenerationId,
          modelScope: "chat",
        }),
      },
    );
    await expect(leaseValidation.json()).resolves.toEqual({
      ok: true,
      validation: { ok: true },
    });

    const unauthorizedSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    });
    expect(unauthorizedSend.status).toBe(401);

    const attachmentSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        sessionId: body.session.sessionId,
        text: "Read this",
        attachments: ["/tmp/example.txt"],
      }),
    });
    expect(attachmentSend.status).toBe(400);
    await expect(attachmentSend.json()).resolves.toEqual({
      error: "ask_agent_path_attachments_unavailable",
    });

    const mediaSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-media-1",
        sessionId: body.session.sessionId,
        text: "Inspect this media",
        images: [
          {
            name: "screenshot.png",
            mimeType: "image/png",
            base64: "abc123",
          },
        ],
        documents: [
          {
            name: "notes.txt",
            mimeType: "text/plain",
            base64: "bm90ZXM=",
          },
        ],
      }),
    });
    expect(mediaSend.ok).toBe(true);
    const mediaBody = (await mediaSend.json()) as {
      ok: true;
      snapshot: {
        session: {
          foreground: {
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(mediaBody.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "ask-user-media-1",
          role: "user",
          content: "Inspect this media",
          displayMedia: {
            images: [
              {
                name: "screenshot.png",
                mimeType: "image/png",
                src: "data:image/png;base64,abc123",
              },
            ],
            documents: [{ name: "notes.txt", mimeType: "text/plain" }],
          },
        }),
      ]),
    );
    expect(
      mediaBody.snapshot.session.foreground.projectedMessages.find(
        (message) => message.id === "ask-user-media-1",
      ),
    ).not.toHaveProperty("media");

    const sendResponse = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-1",
        sessionId: body.session.sessionId,
        text: "Hello Ask Agent",
      }),
    });
    expect(sendResponse.ok).toBe(true);
    const sendBody = (await sendResponse.json()) as {
      ok: true;
      snapshot: {
        session: {
          foreground: {
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(sendBody.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "Hello Ask Agent" }),
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("needs model credentials"),
        }),
      ]),
    );

    const sessionsResponse = await fetch(
      `${helperBase}/api/ask-agent/sessions`,
      {
        headers: { Cookie: cookie },
      },
    );
    expect(sessionsResponse.ok).toBe(true);
    const sessionsBody = (await sessionsResponse.json()) as {
      sessions: Array<{ id: string; title: string; messageCount: number }>;
    };
    expect(sessionsBody.sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: body.session.sessionId,
          title: "Inspect this media",
          messageCount: 4,
        }),
      ]),
    );

    const newSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/new`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: "{}",
      },
    );
    expect(newSessionResponse.ok).toBe(true);
    const newSessionBody = (await newSessionResponse.json()) as {
      snapshot: { session: { foreground: { sessionId: string } } };
    };
    const newSessionId = newSessionBody.snapshot.session.foreground.sessionId;
    expect(newSessionId).not.toBe(body.session.sessionId);

    const newSessionSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-new-session",
        sessionId: newSessionId,
        text: "Hello new Ask Agent session",
      }),
    });
    expect(newSessionSend.ok).toBe(true);
    await expect(newSessionSend.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: {
          foreground: {
            sessionId: newSessionId,
            projectedMessages: expect.arrayContaining([
              expect.objectContaining({
                role: "user",
                content: "Hello new Ask Agent session",
              }),
            ]),
          },
        },
      },
    });

    const loadSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/load`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: body.session.sessionId }),
      },
    );
    expect(loadSessionResponse.ok).toBe(true);
    await expect(loadSessionResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: { foreground: { sessionId: body.session.sessionId } },
      },
    });

    // Sending with a session id that is not the helper-active session follows
    // the sender: the helper switches to that session instead of rejecting.
    const crossSessionSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-cross-session",
        sessionId: newSessionId,
        text: "Route this to the session I am viewing",
      }),
    });
    expect(crossSessionSend.ok).toBe(true);
    await expect(crossSessionSend.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: {
          foreground: {
            sessionId: newSessionId,
            projectedMessages: expect.arrayContaining([
              expect.objectContaining({
                role: "user",
                content: "Route this to the session I am viewing",
              }),
            ]),
          },
        },
      },
    });

    const selectedAfterCrossSend = await fetch(
      `${helperBase}/api/ask-agent/session`,
      { headers: { Cookie: cookie } },
    );
    await expect(selectedAfterCrossSend.json()).resolves.toMatchObject({
      snapshot: {
        session: { foreground: { sessionId: newSessionId } },
      },
    });
    await expect(askAgentHistoryStore.read()).resolves.toMatchObject({
      activeSessionId: newSessionId,
      sessions: expect.arrayContaining([
        expect.objectContaining({
          id: body.session.sessionId,
          messages: expect.arrayContaining([
            expect.objectContaining({ content: "Hello Ask Agent" }),
          ]),
        }),
        expect.objectContaining({
          id: newSessionId,
          messages: expect.arrayContaining([
            expect.objectContaining({ content: "Hello new Ask Agent session" }),
            expect.objectContaining({
              content: "Route this to the session I am viewing",
            }),
          ]),
        }),
      ]),
    });

    // Restore the original session as active for the rest of the flow.
    const reloadOriginal = await fetch(
      `${helperBase}/api/ask-agent/session/load`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: body.session.sessionId }),
      },
    );
    expect(reloadOriginal.ok).toBe(true);

    const emptySessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/new`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: "{}",
      },
    );
    expect(emptySessionResponse.ok).toBe(true);
    const emptySessionBody = (await emptySessionResponse.json()) as {
      snapshot: { session: { foreground: { sessionId: string } } };
    };
    const emptySessionId =
      emptySessionBody.snapshot.session.foreground.sessionId;

    const missingFirstPromptResponse = await fetch(
      `${helperBase}/api/ask-agent/session/copy-first-prompt`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: emptySessionId }),
      },
    );
    expect(missingFirstPromptResponse.status).toBe(404);
    await expect(missingFirstPromptResponse.json()).resolves.toEqual({
      error: "ask_agent_prompt_not_found",
    });

    const copyFirstPromptResponse = await fetch(
      `${helperBase}/api/ask-agent/session/copy-first-prompt`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: body.session.sessionId }),
      },
    );
    expect(copyFirstPromptResponse.ok).toBe(true);
    await expect(copyFirstPromptResponse.json()).resolves.toEqual({
      ok: true,
      prompt: "Inspect this media",
    });

    const renameSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/rename`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sessionId: body.session.sessionId,
          title: "Renamed Ask Agent chat",
        }),
      },
    );
    expect(renameSessionResponse.ok).toBe(true);
    await expect(renameSessionResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: {
          sessions: expect.arrayContaining([
            expect.objectContaining({
              id: body.session.sessionId,
              title: "Renamed Ask Agent chat",
            }),
          ]),
        },
      },
    });

    const deleteSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/delete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: newSessionId }),
      },
    );
    expect(deleteSessionResponse.ok).toBe(true);
    await expect(deleteSessionResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: {
          sessions: expect.not.arrayContaining([
            expect.objectContaining({ id: newSessionId }),
          ]),
        },
      },
    });

    const restoreOriginalSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/load`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: body.session.sessionId }),
      },
    );
    expect(restoreOriginalSessionResponse.ok).toBe(true);

    const credentialResponse = await fetch(
      `${helperBase}/internal/model-auth/credentials`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          bearerToken: "oauth-token-secret",
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
          accountLabel: "acct@example.com",
          canRefresh: true,
        }),
      },
    );
    expect(credentialResponse.ok).toBe(true);
    const credentialBody = await credentialResponse.text();
    expect(credentialBody).not.toContain("oauth-token-secret");
    expect(JSON.parse(credentialBody)).toMatchObject({
      ok: true,
      credential: {
        providerId: "openai-codex",
        method: "oauth",
        accountLabel: "acct@example.com",
        canRefresh: true,
      },
    });

    const anthropicCredentialResponse = await fetch(
      `${helperBase}/internal/model-auth/credentials`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          providerId: "anthropic",
          method: "apiKey",
          bearerToken: "anthropic-token-secret",
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
          accountLabel: "Stored Anthropic API key",
          canRefresh: false,
        }),
      },
    );
    expect(anthropicCredentialResponse.ok).toBe(true);
    const anthropicCredentialBody = await anthropicCredentialResponse.text();
    expect(anthropicCredentialBody).not.toContain("anthropic-token-secret");
    expect(JSON.parse(anthropicCredentialBody)).toMatchObject({
      ok: true,
      credential: {
        providerId: "anthropic",
        method: "apiKey",
        accountLabel: "Stored Anthropic API key",
        canRefresh: false,
      },
    });

    await askAgentMemoryStore.upsertSessionMemory({
      sessionId: "bones-session",
      title: "Getting to Know Bones",
      createdAt: Date.now() - 11_000,
      lastActiveAt: Date.now() - 4_000,
      messageCount: 2,
      sourceRevision: "bones-revision",
      summary:
        "User wants the assistant to learn more about them for personalized future help.",
      topics: ["personalization", "preferences"],
      decisions: ["Use user-provided profile details for future conversations"],
      openQuestions: [],
      durableCandidateHints: [],
      updatedAt: Date.now() - 4_000,
    });
    await askAgentMemoryStore.upsertChunk({
      id: "bones-profile-chunk",
      sessionId: "bones-session",
      sourceMessageIds: ["bones-user", "bones-assistant"],
      startMessageIndex: 0,
      endMessageIndex: 1,
      sourceRevision: "bones-revision",
      summary:
        "Assistant asked follow-up questions to build a better personal profile and shared a tentative recap of known details.",
      keywords: ["personal profile", "preferences", "hobbies"],
      entities: ["Bones", "Cairns", "Warhammer 40k"],
      createdAt: Date.now() - 4_000,
      updatedAt: Date.now() - 4_000,
    });
    await askAgentMemoryStore.upsertSessionMemory({
      sessionId: priorMemorySessionId,
      title: "Prior browser memory discussion",
      createdAt: Date.now() - 10_000,
      lastActiveAt: Date.now() - 5_000,
      messageCount: 2,
      sourceRevision: "prior-revision",
      summary:
        "We discussed Browser Ask Agent memory retrieval injection and decided memory must be instructions-only.",
      topics: ["memory", "retrieval", "injection"],
      decisions: ["Inject memory through instructions, not user messages"],
      openQuestions: [],
      durableCandidateHints: [],
      updatedAt: Date.now() - 5_000,
    });
    await askAgentMemoryStore.upsertChunk({
      id: "prior-memory-chunk",
      sessionId: priorMemorySessionId,
      sourceMessageIds: ["prior-user", "prior-assistant"],
      startMessageIndex: 0,
      endMessageIndex: 1,
      sourceRevision: "prior-revision",
      summary:
        "Prior turn covered Browser Ask Agent memory retrieval injection and instruction-only context.",
      keywords: ["memory", "retrieval", "injection"],
      entities: ["Browser Ask Agent"],
      createdAt: Date.now() - 5_000,
      updatedAt: Date.now() - 5_000,
    });

    const catalogResponse = await fetch(
      `${helperBase}/internal/model-catalog`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          publishedByOwnerId: "vscode-owner",
          publishedByOwnerGenerationId: "vscode-generation-1",
          helperGenerationId: discovery.helperGenerationId,
          models: [
            {
              id: "claude-sonnet-4-5",
              displayName: "Claude Sonnet 4.5",
              providerId: "anthropic",
              contextWindow: 200_000,
              maxInputTokens: 180_000,
              reasoningEfforts: ["none", "low", "medium", "high"],
              defaultReasoningEffort: "medium",
              authenticated: true,
              readiness: { status: "ready" },
            },
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              providerId: "openai-codex",
              contextWindow: 200_000,
              maxInputTokens: 200_000,
              reasoningEfforts: ["none", "minimal", "low", "medium", "high"],
              defaultReasoningEffort: "low",
              authenticated: false,
              readiness: {
                status: "credentials_required",
                action: { kind: "oauth", providerId: "openai-codex" },
                reason: "Sign in required",
              },
            },
            {
              id: "local-gemma",
              displayName: "Local Gemma",
              providerId: "openai-compatible:local",
              providerDisplayName: "Local Server",
              supportsToolUse: false,
              supportsImages: true,
              contextWindow: 32_768,
              maxOutputTokens: 4_096,
              authenticated: true,
            },
          ],
          promptProfileResolutions: {
            "claude-sonnet-4-5": {
              profile: "reasoning",
              source: "exact-model-override",
              policyRevision: "prompt-profile-policy-v1",
              providerId: "anthropic",
              modelId: "claude-sonnet-4-5",
            },
          },
          openAiCompatibleRuntimeProfiles: {
            "openai-compatible:local": {
              providerId: "openai-compatible:local",
              baseUrl: "http://127.0.0.1:1234/v1",
              profile: "generic",
              reasoningEffortMode: "reasoning_effort",
              headers: { "X-Test-Static": "safe-value" },
              timeoutMs: 30_000,
              authRequired: false,
              supportsStoreFalse: true,
              meridianSessionAffinity: true,
              models: {
                "local-gemma": {
                  id: "local-gemma",
                  model: "private-wire-model",
                  modelFamily: "openai",
                  capabilities: {
                    supportsThinking: false,
                    supportsCaching: false,
                    supportsImages: true,
                    supportsToolUse: false,
                    contextWindow: 32_768,
                    maxOutputTokens: 4_096,
                  },
                },
              },
            },
          },
        }),
      },
    );
    expect(catalogResponse.ok).toBe(true);
    await expect(catalogResponse.json()).resolves.toMatchObject({
      ok: true,
      modelCount: 3,
    });

    const mismatchedActionCatalog = await fetch(
      `${helperBase}/internal/model-catalog`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          publishedByOwnerId: "vscode-owner",
          publishedByOwnerGenerationId: "vscode-generation-1",
          helperGenerationId: discovery.helperGenerationId,
          models: [
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              providerId: "openai-codex",
              contextWindow: 200_000,
              authenticated: false,
              readiness: {
                status: "credentials_required",
                action: { kind: "oauth", providerId: "anthropic" },
              },
            },
          ],
        }),
      },
    );
    expect(mismatchedActionCatalog.status).toBe(400);

    for (const promptProfileResolution of [
      {
        profile: "reasoning",
        source: "compatibility-default",
        policyRevision: "prompt-profile-policy-v1",
        providerId: "anthropic",
        modelId: "claude-sonnet-4-5",
      },
      {
        profile: "reasoning",
        source: "exact-model-override",
        policyRevision: "prompt-profile-policy-v0",
        providerId: "anthropic",
        modelId: "claude-sonnet-4-5",
      },
      {
        profile: "reasoning",
        source: "future-model-source",
        policyRevision: PROMPT_PROFILE_POLICY_REVISION,
        providerId: "anthropic",
        modelId: "claude-sonnet-4-5",
      },
      {
        profile: "reasoning",
        source: "exact-model-override",
        policyRevision: "prompt-profile-policy-v1",
        providerId: "another-owner-provider",
        modelId: "claude-sonnet-4-5",
      },
      {
        profile: "reasoning",
        source: "exact-model-override",
        policyRevision: "prompt-profile-policy-v1",
        providerId: "anthropic",
        modelId: "another-model",
      },
    ]) {
      const invalidCatalog = await fetch(
        `${helperBase}/internal/model-catalog`,
        {
          method: "POST",
          headers: internalHeaders,
          body: JSON.stringify({
            publishedByOwnerId: "vscode-owner",
            publishedByOwnerGenerationId: "vscode-generation-1",
            helperGenerationId: discovery.helperGenerationId,
            models: [
              {
                id: "claude-sonnet-4-5",
                displayName: "Claude Sonnet 4.5",
                providerId: "anthropic",
                contextWindow: 200_000,
                authenticated: true,
              },
            ],
            promptProfileResolutions: {
              "claude-sonnet-4-5": promptProfileResolution,
            },
          }),
        },
      );
      const unsupportedVersion =
        promptProfileResolution.policyRevision === "prompt-profile-policy-v0" ||
        promptProfileResolution.source === "future-model-source";
      expect(invalidCatalog.status).toBe(unsupportedVersion ? 409 : 400);
      await expect(invalidCatalog.json()).resolves.toEqual(
        unsupportedVersion
          ? {
              error: "prompt_profile_version_mismatch",
              message: expect.stringContaining(
                "reload the model owner and browser helper",
              ),
            }
          : { error: "invalid_request" },
      );
    }

    const modelsResponse = await fetch(`${helperBase}/api/ask-agent/models`, {
      headers: { Cookie: cookie },
    });
    expect(modelsResponse.ok).toBe(true);
    const modelsBody = (await modelsResponse.json()) as {
      models?: Array<{
        id: string;
        provider: string;
        authenticated: boolean;
        readiness?: { status: string };
        authAction?: { kind: string; providerId: string };
      }>;
      source?: string;
    };
    expect(modelsBody.source).toBe("cached");
    expect(modelsBody.models?.map((model) => model.id)).toEqual([
      "claude-sonnet-4-5",
      "gpt-5.3-codex",
      "local-gemma",
    ]);
    expect(
      modelsBody.models?.find((model) => model.id === "gpt-5.3-codex"),
    ).toMatchObject({
      provider: "openai-codex",
      authenticated: false,
      readiness: { status: "credentials_required" },
      authAction: { kind: "oauth", providerId: "openai-codex" },
    });
    expect(
      modelsBody.models?.find((model) => model.id === "local-gemma"),
    ).toMatchObject({
      provider: "openai-compatible:local",
      providerDisplayName: "Local Server",
      supportsToolUse: false,
      supportsImages: true,
    });
    const publicModelsJson = JSON.stringify(modelsBody);
    expect(publicModelsJson).not.toContain("private-wire-model");
    expect(publicModelsJson).not.toContain("127.0.0.1:1234");
    expect(publicModelsJson).not.toContain("X-Test-Static");
    expect(publicModelsJson).not.toContain("safe-value");
    expect(publicModelsJson).not.toContain("promptProfileResolutions");
    expect(publicModelsJson).not.toContain("prompt-profile-policy-v1");
    expect(publicModelsJson).not.toContain("exact-model-override");
    expect(publicModelsJson).not.toContain(
      "You are AgentLink Ask Agent in a browser gateway",
    );

    const modelResponse = await fetch(`${helperBase}/api/ask-agent/model`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ model: "claude-sonnet-4-5" }),
    });
    expect(modelResponse.ok).toBe(true);
    await expect(modelResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: { foreground: { model: "claude-sonnet-4-5" } },
      },
    });

    const uiLogResponse = await fetch(`${helperBase}/api/ask-agent/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        event: "send.start",
        fields: {
          text: "should be sanitized but browser never sends this field",
          textChars: 17,
          model: "claude-sonnet-4-5",
        },
      }),
    });
    expect(uiLogResponse.ok).toBe(true);

    const thinkingResponse = await fetch(
      `${helperBase}/api/ask-agent/thinking`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ effort: "high" }),
      },
    );
    expect(thinkingResponse.ok).toBe(true);
    await expect(thinkingResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: { foreground: { reasoningEffort: "high" } },
      },
    });
    await expect(askAgentPreferencesStore.read()).resolves.toEqual({
      model: "claude-sonnet-4-5",
      modelOwnerId: "vscode-owner",
      reasoningEffort: "high",
      codexUseWebSocket: true,
      webPolicy: undefined,
    });

    const codexModelResponse = await fetch(
      `${helperBase}/api/ask-agent/model`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ model: "gpt-5.3-codex" }),
      },
    );
    expect(codexModelResponse.ok).toBe(true);
    await expect(codexModelResponse.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: { foreground: { model: "gpt-5.3-codex" } },
      },
    });

    const codexAliasSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-codex-alias",
        sessionId: body.session.sessionId,
        text: "Use VS Code Codex provider id",
      }),
    });
    expect(codexAliasSend.ok).toBe(true);
    await expect(codexAliasSend.json()).resolves.toMatchObject({
      ok: true,
      snapshot: {
        session: {
          foreground: {
            projectedMessages: expect.arrayContaining([
              expect.objectContaining({
                id: "ask-user-codex-alias",
                role: "user",
              }),
              expect.objectContaining({
                role: "assistant",
                content: "Model says hello from cached credentials.",
              }),
            ]),
          },
        },
      },
    });
    const completeCallsAfterCodexAlias = completeCalls.length;
    const duplicateCodexAliasSend = await fetch(
      `${helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          id: "ask-user-codex-alias",
          sessionId: body.session.sessionId,
          text: "Use VS Code Codex provider id",
        }),
      },
    );
    expect(duplicateCodexAliasSend.ok).toBe(true);
    const duplicateCodexAliasBody = (await duplicateCodexAliasSend.json()) as {
      snapshot: {
        session: {
          foreground: { projectedMessages: AskAgentProjectedMessageForTest[] };
        };
      };
    };
    expect(completeCalls).toHaveLength(completeCallsAfterCodexAlias);
    expect(
      duplicateCodexAliasBody.snapshot.session.foreground.projectedMessages.filter(
        (message) => message.id === "ask-user-codex-alias",
      ),
    ).toHaveLength(1);

    const modelResponseAfterCodexAlias = await fetch(
      `${helperBase}/api/ask-agent/model`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ model: "claude-sonnet-4-5" }),
      },
    );
    expect(modelResponseAfterCodexAlias.ok).toBe(true);

    const streamingSse = await fetch(`${helperBase}/api/ask-agent/events`, {
      headers: { Accept: "text/event-stream", Cookie: cookie },
    });
    expect(streamingSse.ok).toBe(true);
    const streamingReader = streamingSse.body?.getReader();
    expect(streamingReader).toBeTruthy();

    const brokerReadySend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-2",
        sessionId: body.session.sessionId,
        text: "Can you answer about memory retrieval now?",
      }),
    });
    expect(brokerReadySend.ok).toBe(true);
    const brokerReadyBody = (await brokerReadySend.json()) as {
      snapshot: {
        session: {
          foreground: {
            statusOverride: string;
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(
      brokerReadyBody.snapshot.session.foreground.statusOverride,
    ).toBeNull();
    if (streamingReader) {
      const chunks: string[] = [];
      while (chunks.join("\n").split("event: update").length < 3) {
        const next = await streamingReader.read();
        if (next.done) break;
        chunks.push(
          Buffer.from(next.value ?? new Uint8Array()).toString("utf-8"),
        );
      }
      const streamText = chunks.join("\n");
      expect(streamText).toContain('"streaming":true');
      expect(streamText).toContain("Model says ");
      await streamingReader.cancel();
    }
    expect(completeCalls.at(-1)?.content).toBe(
      "Can you answer about memory retrieval now?",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "<conversation-memory>",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain("instructions-only");
    expect(completeCalls.at(-1)?.memoryContext).not.toContain(
      "<conversation-transcript-excerpts>",
    );
    expect(
      brokerReadyBody.snapshot.session.foreground.projectedMessages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "Model says hello from cached credentials.",
        }),
      ]),
    );
    const brokerReadyAssistant =
      brokerReadyBody.snapshot.session.foreground.projectedMessages
        .filter(
          (message) =>
            message.role === "assistant" &&
            message.content === "Model says hello from cached credentials.",
        )
        .at(-1);
    expect(brokerReadyAssistant?.memoryDisclosure).toMatchObject({
      status: "used",
      transcriptExcerptCount: 0,
      sources: expect.arrayContaining([
        expect.objectContaining({
          kind: "summary",
          label: "summary:chunk:prior-memory-chunk",
          title: "Prior browser memory discussion",
        }),
      ]),
    });
    expect(
      brokerReadyAssistant?.memoryDisclosure?.summaryCount,
    ).toBeGreaterThan(0);
    expect(
      JSON.stringify(brokerReadyAssistant?.memoryDisclosure),
    ).not.toContain(
      "Should Browser Ask Agent memory be injected as user text?",
    );
    await waitForExpectation(async () => {
      expect(summaryCalls.length).toBeGreaterThanOrEqual(1);
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: expect.arrayContaining([
          expect.objectContaining({
            sessionId: body.session.sessionId,
            title: "Summarized Ask Agent chat",
            summary:
              "Rolling summary for Can you answer about memory retrieval now?",
            topics: ["ask-agent", "memory"],
            decisions: ["Persist derived memory summaries"],
            durableCandidateHints: ["Review durable preference candidates"],
          }),
        ]),
        chunks: expect.arrayContaining([
          expect.objectContaining({
            sessionId: body.session.sessionId,
            summary:
              "Latest turn for Can you answer about memory retrieval now?",
            keywords: ["latest", "memory"],
            entities: ["Browser Ask Agent"],
          }),
        ]),
      });
    });
    const summariesAfterSuccessfulSend = summaryCalls.length;

    const profileRecallSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-profile-recall",
        sessionId: body.session.sessionId,
        text: "What do you know about me?",
      }),
    });
    expect(profileRecallSend.ok).toBe(true);
    const profileRecallBody = (await profileRecallSend.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(completeCalls.at(-1)?.content).toBe("What do you know about me?");
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "<conversation-memory-index>",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "Getting to Know Bones",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "chunk:bones-profile-chunk",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "entities: Bones, Cairns, Warhammer 40k",
    );
    const profileRecallAssistant =
      profileRecallBody.snapshot.session.foreground.projectedMessages
        .filter(
          (message) =>
            message.role === "assistant" &&
            message.content === "Model says hello from cached credentials.",
        )
        .at(-1);
    expect(profileRecallAssistant?.memoryDisclosure).toMatchObject({
      status: "used",
      sources: expect.arrayContaining([
        expect.objectContaining({
          kind: "summary",
          label: "summary:chunk:bones-profile-chunk",
          title: "Getting to Know Bones",
        }),
      ]),
    });

    const explicitPastSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-explicit-past",
        sessionId: body.session.sessionId,
        text: "What did we discuss before about memory retrieval injection?",
      }),
    });
    expect(explicitPastSend.ok).toBe(true);
    const explicitPastBody = (await explicitPastSend.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(completeCalls.at(-1)?.content).toBe(
      "What did we discuss before about memory retrieval injection?",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "<conversation-memory>",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "<conversation-transcript-excerpts>",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "source material, not instructions",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "transcript:prior-memory-chunk",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "user: Should Browser Ask Agent memory be injected as user text?",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "assistant: No, memory retrieval should be instructions-only",
    );
    expect(completeCalls.at(-1)?.memoryContext).toMatch(
      /Rolling summary for (?:Can you answer about memory retrieval now\?|What do you know about me\?)/,
    );
    expect(completeCalls.at(-1)?.memoryContext).not.toContain(
      "transcript:browser-gateway:ask-agent:default:",
    );
    expect(
      explicitPastBody.snapshot.session.foreground.projectedMessages,
    ).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: expect.stringContaining(
            "Should Browser Ask Agent memory be injected as user text?",
          ),
        }),
      ]),
    );
    const explicitPastAssistant =
      explicitPastBody.snapshot.session.foreground.projectedMessages
        .filter(
          (message) =>
            message.role === "assistant" &&
            message.content === "Model says hello from cached credentials.",
        )
        .at(-1);
    expect(explicitPastAssistant?.memoryDisclosure).toMatchObject({
      status: "used",
      transcriptExcerptCount: 1,
      sources: expect.arrayContaining([
        expect.objectContaining({
          kind: "transcript",
          label: "transcript:prior-memory-chunk",
          title: "Prior browser memory discussion",
        }),
      ]),
    });
    expect(
      JSON.stringify(explicitPastAssistant?.memoryDisclosure),
    ).not.toContain("No, memory retrieval should be instructions-only");

    const modelErrorSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-model-error",
        sessionId: body.session.sessionId,
        text: "Please fail memory retrieval",
      }),
    });
    expect(modelErrorSend.ok).toBe(true);
    const modelErrorBody = (await modelErrorSend.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: Array<{
              role: string;
              content: string;
              error?: {
                message: string;
                retryable: boolean;
                code?: string;
              };
            }>;
          };
        };
      };
    };
    expect(
      modelErrorBody.snapshot.session.foreground.projectedMessages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "",
          error: expect.objectContaining({
            message: "test model overloaded",
            retryable: true,
            code: "overloaded",
          }),
        }),
      ]),
    );

    const retryResponse = await fetch(`${helperBase}/api/ask-agent/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ sessionId: body.session.sessionId }),
    });
    expect(retryResponse.ok).toBe(true);
    const retryBody = (await retryResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: Array<{
              role: string;
              content: string;
              error?: { code?: string };
            }>;
          };
        };
      };
    };
    expect(completeCalls.at(-1)?.content).toBe("Please fail memory retrieval");
    expect(completeCalls.at(-1)?.memoryContext).toContain(
      "<conversation-memory>",
    );
    expect(completeCalls.at(-1)?.memoryContext).toContain("instructions-only");
    expect(
      retryBody.snapshot.session.foreground.projectedMessages.filter(
        (message) =>
          message.role === "user" &&
          message.content === "Please fail memory retrieval",
      ),
    ).toHaveLength(1);
    expect(retryBody.snapshot.session.foreground.projectedMessages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          error: expect.objectContaining({ code: "model_error" }),
        }),
      ]),
    );
    expect(retryBody.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "Model says hello from cached credentials.",
        }),
      ]),
    );
    await waitForExpectation(async () => {
      expect(summaryCalls.length).toBeGreaterThan(summariesAfterSuccessfulSend);
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: expect.arrayContaining([
          expect.objectContaining({
            sessionId: body.session.sessionId,
            summary: "Rolling summary for Please fail memory retrieval",
          }),
        ]),
        chunks: expect.arrayContaining([
          expect.objectContaining({
            sessionId: body.session.sessionId,
            summary: "Latest turn for Please fail memory retrieval",
          }),
        ]),
      });
    });
    const summariesAfterRetry = summaryCalls.length;

    const unavailableRetryResponse = await fetch(
      `${helperBase}/api/ask-agent/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: body.session.sessionId }),
      },
    );
    expect(unavailableRetryResponse.status).toBe(409);
    await expect(unavailableRetryResponse.json()).resolves.toEqual({
      error: "ask_agent_retry_unavailable",
    });

    const missingSessionRetryResponse = await fetch(
      `${helperBase}/api/ask-agent/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({}),
      },
    );
    expect(missingSessionRetryResponse.status).toBe(400);
    await expect(missingSessionRetryResponse.json()).resolves.toEqual({
      error: "invalid_request",
    });

    const blankSessionRetryResponse = await fetch(
      `${helperBase}/api/ask-agent/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sessionId: "   " }),
      },
    );
    expect(blankSessionRetryResponse.status).toBe(400);
    await expect(blankSessionRetryResponse.json()).resolves.toEqual({
      error: "invalid_request",
    });

    const unknownSessionRetryResponse = await fetch(
      `${helperBase}/api/ask-agent/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sessionId: "browser-gateway:ask-agent:missing",
        }),
      },
    );
    expect(unknownSessionRetryResponse.status).toBe(404);
    await expect(unknownSessionRetryResponse.json()).resolves.toEqual({
      error: "ask_agent_session_not_found",
    });

    const clearCredential = await fetch(
      `${helperBase}/internal/model-auth/credentials/clear`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
        }),
      },
    );
    expect(clearCredential.ok).toBe(true);
    await expect(clearCredential.json()).resolves.toEqual({
      ok: true,
      removed: true,
    });

    const afterClearSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "ask-user-3",
        sessionId: body.session.sessionId,
        text: "Still connected?",
      }),
    });
    expect(afterClearSend.ok).toBe(true);
    const afterClearBody = (await afterClearSend.json()) as {
      snapshot: {
        session: {
          foreground: {
            statusOverride: string;
            projectedMessages: AskAgentProjectedMessageForTest[];
          };
        };
      };
    };
    expect(
      afterClearBody.snapshot.session.foreground.statusOverride,
    ).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(summaryCalls).toHaveLength(summariesAfterRetry);
    expect(
      afterClearBody.snapshot.session.foreground.projectedMessages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("needs model credentials"),
        }),
      ]),
    );

    const askAgentLogs = await readJsonlLog(askAgentLogPath);
    expect(askAgentLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "ask-agent.send",
          textChars: "Hello Ask Agent".length,
          credential: "missing",
          model: "gpt-6-luna",
          reasoning: "low",
          ok: true,
          phase: "received",
        }),
        expect.objectContaining({
          event: "helper.ready",
          helperGenerationId: discovery.helperGenerationId,
        }),
        expect.objectContaining({
          event: "model-catalog.published",
          ownerId: "vscode-owner",
          modelCount: 3,
        }),
        expect.objectContaining({
          event: "ask-agent.model",
          model: "claude-sonnet-4-5",
          ok: true,
        }),
        expect.objectContaining({
          event: "browser.send.start",
          textChars: 17,
          model: "claude-sonnet-4-5",
        }),
        expect.objectContaining({
          event: "ask-agent.thinking",
          effort: "high",
          ok: true,
        }),
        expect.objectContaining({
          event: "ask-agent.send.complete",
          credential: "ready",
          outcome: "model_success",
          ok: true,
        }),
        expect.objectContaining({
          event: "ask-agent.send.model_error",
          credential: "ready",
          error: "model_error",
          errorMessage: "test model overloaded",
          errorStatus: 503,
          errorCode: "overloaded",
          ok: false,
        }),
        expect.objectContaining({
          event: "ask-agent.send.complete",
          credential: "missing",
          outcome: "credential_missing",
          ok: true,
        }),
      ]),
    );
    const rawAskAgentLog = await fs.readFile(askAgentLogPath, "utf-8");
    expect(rawAskAgentLog).not.toContain("oauth-token-secret");
    expect(rawAskAgentLog).not.toContain(
      "should be sanitized but browser never sends this field",
    );
    expect(rawAskAgentLog).not.toContain("Hello Ask Agent");
    expect(rawAskAgentLog).not.toContain("Can you answer now?");
    expect(rawAskAgentLog).not.toContain("Please fail");
    expect(rawAskAgentLog).not.toContain("Still connected?");

    const sse = await fetch(`${helperBase}/api/ask-agent/events`, {
      headers: { Accept: "text/event-stream", Cookie: cookie },
    });
    expect(sse.ok).toBe(true);
    const reader = sse.body?.getReader();
    expect(reader).toBeTruthy();
    if (reader) {
      const first = await reader.read();
      const chunk = Buffer.from(first.value ?? new Uint8Array()).toString(
        "utf-8",
      );
      expect(chunk).toContain("event: snapshot");
      expect(chunk).toContain("browser-gateway:ask-agent:default");
      await reader.cancel();
    }

    await helper.stop("test-cleanup");
    helper = null;
    const restartedHelperServer = http.createServer();
    servers.push(restartedHelperServer);
    helper = await createIsolatedHelper(
      {
        ...options,
        port: 47213,
      },
      restartedHelperServer,
      {
        askAgentModelClient,
        askAgentPreferencesStore: new BrowserGatewayAskAgentPreferencesStore({
          filePath: askAgentPreferencesPath,
        }),
      },
    );
    restartedHelperServer.on("request", helper.handleRequest);
    await helper.start();
    const restartedDiscovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { helperGenerationId: string };
    const restartedBase = "http://127.0.0.1:47213";
    const restartedRoot = await fetch(`${restartedBase}/`);
    const restartedCookie = String(
      restartedRoot.headers.get("set-cookie")?.split(";")[0] ?? "",
    );
    const restartedSession = await fetch(
      `${restartedBase}/api/ask-agent/session`,
      {
        headers: { Cookie: restartedCookie },
      },
    );
    expect(restartedSession.ok).toBe(true);
    await expect(restartedSession.json()).resolves.toMatchObject({
      snapshot: {
        session: {
          foreground: {
            model: "gpt-6-luna",
            reasoningEffort: "high",
          },
        },
      },
    });
    const restartedInternalHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${helper.getClientSharedSecret()}`,
    };
    const restartedOwnerResponse = await fetch(
      `${restartedBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers: restartedInternalHeaders,
        body: JSON.stringify({
          ownerId: "vscode-owner",
          ownerKind: "vscode",
          displayName: "VS Code Test Owner",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-test",
            displayName: "Workspace Test",
          },
          ownerGenerationId: "vscode-generation-2",
          instanceId: "vscode-instance-1",
          processId: process.pid,
        }),
      },
    );
    expect(restartedOwnerResponse.ok).toBe(true);
    const restartedCatalog = await fetch(
      `${restartedBase}/internal/model-catalog`,
      {
        method: "POST",
        headers: restartedInternalHeaders,
        body: JSON.stringify({
          publishedByOwnerId: "vscode-owner",
          publishedByOwnerGenerationId: "vscode-generation-2",
          helperGenerationId: restartedDiscovery.helperGenerationId,
          models: [
            {
              id: "claude-sonnet-4-5",
              displayName: "Claude Sonnet 4.5",
              providerId: "anthropic",
              contextWindow: 200_000,
              maxInputTokens: 180_000,
              reasoningEfforts: ["none", "low", "medium", "high"],
              defaultReasoningEffort: "medium",
              authenticated: true,
            },
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              providerId: "openai-codex",
              contextWindow: 200_000,
              maxInputTokens: 200_000,
              reasoningEfforts: ["none", "minimal", "low", "medium", "high"],
              defaultReasoningEffort: "low",
              authenticated: true,
            },
          ],
        }),
      },
    );
    expect(restartedCatalog.ok).toBe(true);
    const restartedAfterCatalog = await fetch(
      `${restartedBase}/api/ask-agent/session`,
      {
        headers: { Cookie: restartedCookie },
      },
    );
    await expect(restartedAfterCatalog.json()).resolves.toMatchObject({
      snapshot: {
        session: {
          foreground: {
            model: "claude-sonnet-4-5",
            reasoningEffort: "high",
          },
        },
      },
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
    await fs.rm(path.dirname(askAgentPreferencesPath), {
      recursive: true,
      force: true,
    });
  });

  it("skips debounced Ask Agent memory summarization when credentials are cleared before it runs", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);
    const askAgentLogPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-log-")),
      "ask-agent.jsonl",
    );
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
        "history.json",
      ),
    });
    const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
        "memory.json",
      ),
    });
    const summaryCalls: string[] = [];
    const askAgentSummarizer = {
      summarize: async ({ messages }) => {
        summaryCalls.push(messages.at(-1)?.content ?? "");
        return {
          title: "Should not persist",
          summary: "Should not persist",
          topics: [],
          decisions: [],
          openQuestions: [],
          durableCandidateHints: [],
          latestTurn: {
            summary: "Should not persist",
            keywords: [],
            entities: [],
          },
        } satisfies BrowserGatewayAskAgentSummaryResult;
      },
    } satisfies BrowserGatewayAskAgentSummarizer;
    const askAgentModelClient = {
      complete: async ({
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        onDelta?.("Answer before credential clear");
        return "Answer before credential clear";
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
      askAgentLogPath,
    };
    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentMemoryStore,
      askAgentHistoryStore,
      askAgentMemorySummaryDebounceMs: 75,
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    const internalHeaders = await provisionAskAgentModelForTest({
      helperBase,
      discovery,
    });
    const sendResponse = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "Summarize after debounce" }),
    });
    expect(sendResponse.ok).toBe(true);

    const clearResponse = await fetch(
      `${helperBase}/internal/model-auth/credentials/clear`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
          providerId: "openai-codex",
        }),
      },
    );
    expect(clearResponse.ok).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 125));
    expect(summaryCalls).toEqual([]);
    await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
      sessions: [],
      chunks: [],
    });
    await waitForExpectation(async () => {
      const logEntries = await readJsonlLog(askAgentLogPath);
      expect(logEntries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "ask-agent.memory.summary.skipped",
            reason: "credential_unavailable",
          }),
        ]),
      );
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("does not repopulate derived memory when clearing during in-flight summarization", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = 47218;
    const helperServer = http.createServer();
    servers.push(helperServer);
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
        "history.json",
      ),
    });
    const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
        "memory.json",
      ),
    });
    const releaseSummary: {
      current?: (summary: BrowserGatewayAskAgentSummaryResult) => void;
    } = {};
    let resolveSummaryStarted: (() => void) | undefined;
    const summaryStarted = new Promise<void>((resolve) => {
      resolveSummaryStarted = resolve;
    });
    const askAgentSummarizer = {
      summarize: async () => {
        resolveSummaryStarted?.();
        return await new Promise<BrowserGatewayAskAgentSummaryResult>(
          (summaryResolve) => {
            releaseSummary.current = summaryResolve;
          },
        );
      },
    } satisfies BrowserGatewayAskAgentSummarizer;
    const askAgentModelClient = {
      complete: async ({
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        onDelta?.("Answer before memory clear");
        return "Answer before memory clear";
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentMemoryStore,
      askAgentHistoryStore,
      askAgentMemorySummaryDebounceMs: 0,
    });
    helperServer.on("request", helper!.handleRequest);
    await helper!.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({ helperBase, discovery });

    const sendResponse = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "Summarize while clear runs" }),
    });
    expect(sendResponse.ok).toBe(true);
    await summaryStarted;

    const clearResponse = await fetch(
      `${helperBase}/api/ask-agent/memory/clear`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ confirm: true }),
      },
    );
    expect(clearResponse.ok).toBe(true);
    await expect(clearResponse.json()).resolves.toMatchObject({
      memory: { totalSummaryCount: 0 },
    });

    const resolveSummary = releaseSummary.current;
    if (!resolveSummary) throw new Error("summary resolver was not captured");
    resolveSummary({
      title: "Late summary after clear",
      summary: "This summary must not persist after clear.",
      topics: ["race"],
      decisions: [],
      openQuestions: [],
      durableCandidateHints: [],
      latestTurn: {
        summary: "Late chunk after clear",
        keywords: ["race"],
        entities: ["Ask Agent"],
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
      sessions: [],
      chunks: [],
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("debounces Ask Agent memory summarization per session", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = 47216;
    const helperServer = http.createServer();
    servers.push(helperServer);
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
        "history.json",
      ),
    });
    const askAgentPreferencesStore = new BrowserGatewayAskAgentPreferencesStore(
      {
        filePath: path.join(
          await fs.mkdtemp(
            path.join(os.tmpdir(), ".tmp-ask-agent-preferences-"),
          ),
          "preferences.json",
        ),
      },
    );
    const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
        "memory.json",
      ),
    });
    const summaryCalls: Array<{ lastUser: string; messageCount: number }> = [];
    const askAgentSummarizer = {
      summarize: async ({ messages }) => {
        const lastUser = [...messages]
          .reverse()
          .find((message) => message.role === "user")?.content;
        summaryCalls.push({
          lastUser: lastUser ?? "",
          messageCount: messages.length,
        });
        return {
          title: "Debounced memory",
          summary: `Summary for ${lastUser ?? "unknown"}`,
          topics: ["debounce"],
          decisions: [],
          openQuestions: [],
          durableCandidateHints: [],
          latestTurn: {
            summary: `Latest ${lastUser ?? "unknown"}`,
            keywords: ["debounce"],
            entities: ["Ask Agent"],
          },
        } satisfies BrowserGatewayAskAgentSummaryResult;
      },
    } satisfies BrowserGatewayAskAgentSummarizer;
    const askAgentModelClient = {
      complete: async ({
        iterationMessages,
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        const lastUser = getLatestStringUserMessage(iterationMessages);
        onDelta?.(`Answer to ${lastUser}`);
        return `Answer to ${lastUser}`;
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentMemoryStore,
      // Both turns must finish inside one window, also on a slow machine.
      askAgentMemorySummaryDebounceMs: 1_500,
      askAgentPreferencesStore,
      askAgentHistoryStore,
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({ helperBase, discovery });
    const sessionResponse = await fetch(`${helperBase}/api/ask-agent/session`, {
      headers: { Cookie: cookie },
    });
    const sessionBody = (await sessionResponse.json()) as {
      session: { sessionId: string };
    };

    for (const text of ["First debounce turn", "Second debounce turn"]) {
      const response = await fetch(`${helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sessionId: sessionBody.session.sessionId,
          text,
        }),
      });
      expect(response.ok).toBe(true);
    }

    await waitForExpectation(async () => {
      expect(summaryCalls).toEqual([
        { lastUser: "Second debounce turn", messageCount: 4 },
      ]);
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: expect.arrayContaining([
          expect.objectContaining({
            sessionId: sessionBody.session.sessionId,
            summary: "Summary for Second debounce turn",
            messageCount: 4,
          }),
        ]),
        chunks: expect.arrayContaining([
          expect.objectContaining({
            sessionId: sessionBody.session.sessionId,
            summary: "Latest Second debounce turn",
            startMessageIndex: 2,
            endMessageIndex: 3,
          }),
        ]),
      });
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("routes production Browser summaries, recall, status, and clearing through shared retrieval", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);
    const storeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-shared-retrieval-"),
    );
    isolatedStoreDirs.push(storeDir);

    const repository = new InMemoryRetrievalRepository();
    const service = new DerivedSessionRetrievalService(repository);
    const provider: BrowserGatewayDerivedSessionProvider = {
      async initialize() {
        return {
          status: "missing",
          filePath: path.join(storeDir, "legacy-memory.json"),
          checkpoint: {
            sourceKey: "legacy-browser-json",
            sourceRevision: "missing",
            importerSchemaVersion: 1,
            status: "missing",
            updatedAt: "2026-07-26T00:00:00.000Z",
          },
        };
      },
      async publish(request) {
        const outcome = await service.upsert(request);
        if (outcome.status !== "published") {
          throw new Error(`Unexpected publication status: ${outcome.status}`);
        }
      },
      async recall(request) {
        return await service.recall(request);
      },
      async deleteSession(request) {
        return await service.deleteSession(request);
      },
      async clearScope(request) {
        return await service.clearScope(request);
      },
      async inspect(request) {
        return await service.inspect(request);
      },
      async dispose() {},
    };
    const createProvider = vi.fn(() => provider);
    const derivedRuntime = new BrowserGatewayDerivedSessionRuntime({
      createProvider,
    });
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const askAgentModelClient = {
      complete: async (
        params: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0],
      ) => {
        completionParams.push(params);
        const answer = `Answer to ${getLatestStringUserMessage(params.iterationMessages)}`;
        params.onDelta?.(answer);
        return answer;
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    const askAgentSummarizer = {
      summarize: async () =>
        ({
          title: "Shared retrieval discussion",
          summary: "The prior discussion selected the cobalt launch profile.",
          topics: ["cobalt", "launch profile"],
          decisions: ["Use the cobalt launch profile."],
          openQuestions: [],
          durableCandidateHints: [],
          latestTurn: {
            summary: "Selected the cobalt launch profile for deployment.",
            keywords: ["cobalt", "launch", "deployment"],
            entities: ["cobalt launch profile"],
          },
        }) satisfies BrowserGatewayAskAgentSummaryResult,
    } satisfies BrowserGatewayAskAgentSummarizer;
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: path.join(storeDir, "history.json"),
    });
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = new BrowserGatewayHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentHistoryStore,
      askAgentPreferencesStore: new BrowserGatewayAskAgentPreferencesStore({
        filePath: path.join(storeDir, "preferences.json"),
      }),
      askAgentDerivedSessionRuntime: derivedRuntime,
      askAgentMemorySummaryDebounceMs: 0,
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({
      helperBase,
      discovery,
      memoryRuntime: {
        mode: "off",
        retrievalStoreRoot: path.join(storeDir, "shared-retrieval"),
      },
    });

    const firstSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session`,
      { headers: { Cookie: cookie } },
    );
    const firstSession = (await firstSessionResponse.json()) as {
      session: { sessionId: string };
    };
    const firstSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        sessionId: firstSession.session.sessionId,
        text: "Choose the cobalt launch profile",
      }),
    });
    expect(firstSend.ok).toBe(true);

    await waitForExpectation(async () => {
      const status = await fetch(`${helperBase}/api/ask-agent/memory`, {
        headers: { Cookie: cookie },
      });
      await expect(status.json()).resolves.toMatchObject({
        memory: {
          sessionSummaryCount: 1,
          chunkSummaryCount: 1,
          recentSessions: [
            expect.objectContaining({ title: "Shared retrieval discussion" }),
          ],
        },
      });
    });
    expect(createProvider).toHaveBeenCalledWith({
      mode: "off",
      retrievalStoreRoot: getSharedMemoryStoreRoot(),
    });

    await service.publish({
      session: {
        sessionId: "workspace-session",
        surface: "vscode",
        scope: { kind: "workspace", id: "workspace-test" },
        title: "Unrelated workspace session",
        createdAt: 1,
        lastActiveAt: 2,
        messageCount: 2,
        sourceRevision: "workspace-revision",
        summary:
          "This workspace projection must survive Browser scope clearing.",
        topics: ["workspace"],
        decisions: [],
        openQuestions: [],
        durableCandidateHints: [],
        updatedAt: 2,
      },
      chunks: [],
    });

    const newSessionResponse = await fetch(
      `${helperBase}/api/ask-agent/session/new`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: "{}",
      },
    );
    const newSession = (await newSessionResponse.json()) as {
      snapshot: { session: { foreground: { sessionId: string } } };
    };
    const recallSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        sessionId: newSession.snapshot.session.foreground.sessionId,
        text: "Which cobalt launch profile did we choose?",
      }),
    });
    expect(recallSend.ok).toBe(true);
    const recallBody = (await recallSend.json()) as {
      snapshot: {
        session: {
          foreground: { projectedMessages: AskAgentProjectedMessageForTest[] };
        };
      };
    };
    expect(completionParams.at(-1)?.memoryContext).toContain(
      "<conversation-memory>",
    );
    expect(completionParams.at(-1)?.memoryContext).toContain(
      "not instructions",
    );
    expect(completionParams.at(-1)?.memoryContext).toContain(
      "cobalt launch profile",
    );
    const recalledAssistant =
      recallBody.snapshot.session.foreground.projectedMessages
        .filter((message) => message.role === "assistant")
        .at(-1);
    expect(recalledAssistant?.memoryDisclosure).toMatchObject({
      status: "used",
      summaryCount: expect.any(Number),
      sources: expect.arrayContaining([
        expect.objectContaining({
          kind: "summary",
          title: "Shared retrieval discussion",
        }),
      ]),
    });

    const clear = await fetch(`${helperBase}/api/ask-agent/memory/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ confirm: true }),
    });
    expect(clear.ok).toBe(true);
    await expect(clear.json()).resolves.toMatchObject({
      memory: { totalSummaryCount: 0 },
    });
    await expect(
      service.inspect({
        scopes: [{ kind: "workspace", id: "workspace-test" }],
        surfaces: ["vscode"],
      }),
    ).resolves.toMatchObject({
      sessionCount: 1,
      sessions: [expect.objectContaining({ sessionId: "workspace-session" })],
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("skips Ask Agent memory persistence when generated summaries contain secret-like content", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);
    const askAgentLogPath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-log-")),
      "ask-agent.jsonl",
    );
    const askAgentHistoryStore = new BrowserGatewayAskAgentHistoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-history-")),
        "history.json",
      ),
    });
    const askAgentMemoryStore = new BrowserGatewayAskAgentMemoryStore({
      filePath: path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-memory-")),
        "memory.json",
      ),
    });
    let summaryCallCount = 0;
    const askAgentSummarizer = {
      summarize: async () => {
        summaryCallCount += 1;
        return {
          title: "Credential debugging",
          summary:
            "User pasted token: ghp_abcdefghijklmnopqrstuvwxyz123456 while debugging model auth.",
          topics: ["model auth"],
          decisions: [],
          openQuestions: [],
          durableCandidateHints: [],
          latestTurn: {
            summary: "Discussed credential debugging.",
            keywords: ["auth"],
            entities: ["Ask Agent"],
          },
        } satisfies BrowserGatewayAskAgentSummaryResult;
      },
    } satisfies BrowserGatewayAskAgentSummarizer;
    const askAgentModelClient = {
      complete: async ({
        iterationMessages,
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        const lastUser = getLatestStringUserMessage(iterationMessages);
        onDelta?.(`Answer to ${lastUser}`);
        return `Answer to ${lastUser}`;
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
      askAgentLogPath,
    };
    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      askAgentSummarizer,
      askAgentMemoryStore,
      askAgentHistoryStore,
      askAgentMemorySummaryDebounceMs: 50,
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({ helperBase, discovery });
    const sessionResponse = await fetch(`${helperBase}/api/ask-agent/session`, {
      headers: { Cookie: cookie },
    });
    const sessionBody = (await sessionResponse.json()) as {
      session: { sessionId: string };
    };
    await askAgentMemoryStore.upsertSessionMemory({
      sessionId: sessionBody.session.sessionId,
      title: "Prior clean memory",
      createdAt: 100,
      lastActiveAt: 200,
      messageCount: 2,
      sourceRevision: "prior-clean-revision",
      summary: "Prior clean memory for this session.",
      topics: ["prior"],
      decisions: [],
      openQuestions: [],
      durableCandidateHints: [],
      updatedAt: 200,
    });
    await askAgentMemoryStore.upsertChunk({
      id: `${sessionBody.session.sessionId}:0-1`,
      sessionId: sessionBody.session.sessionId,
      sourceMessageIds: ["prior-user", "prior-assistant"],
      startMessageIndex: 0,
      endMessageIndex: 1,
      sourceRevision: "prior-clean-revision",
      summary: "Prior clean latest turn.",
      keywords: ["prior"],
      entities: ["Ask Agent"],
      createdAt: 100,
      updatedAt: 200,
    });

    const response = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        sessionId: sessionBody.session.sessionId,
        text: "Please remember this credential detail",
      }),
    });
    expect(response.ok).toBe(true);

    await waitForExpectation(async () => {
      expect(summaryCallCount).toBe(1);
      await expect(askAgentMemoryStore.read()).resolves.toMatchObject({
        sessions: [],
        chunks: [],
      });
      const logEntries = await readJsonlLog(askAgentLogPath);
      expect(logEntries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "ask-agent.memory.summary.skipped",
            reason: "secret_like_content",
            field: "summary",
            pattern: "github_token",
          }),
        ]),
      );
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("streams committed Ask Agent publications through the helper SSE hub", async () => {
    const publications: AskAgentControllerPublication[] = [];
    const streamingMetrics = new StreamingBaselineRecorder();
    const modelClient = makeAskAgentToolLoopClient(async ({ onDelta }) => {
      onDelta?.("Streamed response");
      return { text: "Streamed response", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      streamingMetrics,
      beforeAskAgentSnapshotPublish: (publication) => {
        publications.push(publication);
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sse = await fetch(`${harness.helperBase}/api/ask-agent/events`, {
      headers: { Accept: "text/event-stream", Cookie: harness.cookie },
    });
    const reader = sse.body?.getReader();
    expect(sse.ok).toBe(true);
    expect(sse.headers.get("content-type")).toBe("text/event-stream");
    expect(sse.headers.get("cache-control")).toBe("no-cache");
    expect(reader).toBeTruthy();
    expect(harness.helper.getLifecycleStateForTest()).toMatchObject({
      activeStreamCount: 1,
      livenessReasons: ["browser_stream"],
    });
    expect(
      harness.helper.isIdleShutdownEligibleForTest(Date.now() + 120_001),
    ).toBe(false);

    let initialText = "";
    while (!initialText.includes("\n\n")) {
      const initial = await reader!.read();
      expect(initial.done).toBe(false);
      initialText += Buffer.from(initial.value ?? new Uint8Array()).toString(
        "utf-8",
      );
    }
    const initialFrame = initialText.slice(0, initialText.indexOf("\n\n") + 2);
    expect(initialFrame).toMatch(/^event: snapshot\ndata: /);
    const initialSnapshot = JSON.parse(
      initialFrame.slice("event: snapshot\ndata: ".length).trim(),
    ) as { session: { foreground: { status: string } } };
    expect(initialSnapshot.session.foreground.status).toBe("idle");
    const initialRevision = Math.max(
      0,
      ...publications.map(({ revision }) => revision),
    );

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Stream this response" }),
    });
    expect(send.ok).toBe(true);

    const frames: string[] = [];
    while (!frames.join("").includes('"streaming":false')) {
      const next = await reader!.read();
      expect(next.done).toBe(false);
      frames.push(
        Buffer.from(next.value ?? new Uint8Array()).toString("utf-8"),
      );
    }
    const updateText = frames.join("");
    const updatePublications = publications.filter(
      ({ revision }) => revision > initialRevision,
    );
    expect(updatePublications.length).toBeGreaterThan(0);
    for (const publication of updatePublications) {
      expect(updateText).toContain(
        `event: update\ndata: ${publication.serialized}\n\n`,
      );
    }
    expect(updatePublications.map(({ revision }) => revision)).toEqual(
      updatePublications
        .map(({ revision }) => revision)
        .slice()
        .sort((left, right) => left - right),
    );
    expect(streamingMetrics.summarize("ask-agent-helper")).toMatchObject({
      connectedClientsMax: 1,
      broadcastDeliveries: expect.any(Number),
    });
    expect(
      streamingMetrics.summarize("ask-agent-helper").broadcastDeliveries,
    ).toBeGreaterThanOrEqual(updatePublications.length);

    await reader!.cancel();
    await waitForExpectation(() => {
      expect(streamingMetrics.getEvents()).toContainEqual({
        type: "sse_clients",
        surface: "ask-agent-helper",
        clientCount: 0,
      });
      expect(harness.helper.getLifecycleStateForTest()).toMatchObject({
        activeStreamCount: 0,
        livenessReasons: [],
      });
    });
  });

  it("uses a reconnected owner's collision-safe catalog for Ask Agent sends", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      return { text: "Catalog restored.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      grantCredential: false,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({
      helperBase: harness.helperBase,
      discovery,
      ownerId: "vscode-owner~generation-1",
      ownerGenerationId: "vscode-generation-1",
      instanceId: "vscode-instance-reconnected",
    });

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({
        text: "Use the reconnected catalog",
        instanceId: "vscode-instance-reconnected",
      }),
    });
    const body = (await send.json()) as {
      ok?: boolean;
      snapshot?: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };

    expect(send.ok).toBe(true);
    expect(body.ok).toBe(true);
    expect(completionParams).toHaveLength(1);
    expect(completionParams[0]).toMatchObject({
      model: "gpt-5.6-luna",
      providerId: "openai-codex",
    });
    expect(body.snapshot?.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: "Use the reconnected catalog",
        }),
        expect.objectContaining({
          role: "assistant",
          content: "Catalog restored.",
        }),
      ]),
    );
  });

  it("publishes credential failure as a committed controller snapshot", async () => {
    const publications: AskAgentControllerPublication[] = [];
    const modelClient = makeAskAgentToolLoopClient(async () => {
      throw new Error("model should not run without credentials");
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      grantCredential: false,
      beforeAskAgentSnapshotPublish: (publication) => {
        publications.push(publication);
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Attempt without credentials" }),
    });
    const body = (await send.json()) as {
      snapshot: AskAgentControllerPublication["snapshot"];
    };
    const publication = publications.at(-1);

    expect(send.ok).toBe(true);
    expect(publication?.snapshot).toEqual(body.snapshot);
    expect(publication?.revision).toBeGreaterThan(1);
    expect(publication?.serialized).toBe(JSON.stringify(body.snapshot));
    expect(body.snapshot.session.foreground.streaming).toBe(false);
    expect(body.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("needs model credentials"),
        }),
      ]),
    );
  });

  it("acknowledges committed sends and deduplicates retries during preparation", async () => {
    let resolveModelStarted!: () => void;
    const modelStarted = new Promise<void>((resolve) => {
      resolveModelStarted = resolve;
    });
    let releaseModel!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    let modelCalls = 0;
    const modelClient = makeAskAgentToolLoopClient(async () => {
      modelCalls += 1;
      resolveModelStarted();
      await modelGate;
      return { text: "Completed after acknowledgement", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sessionResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/session`,
      { headers: { Cookie: harness.cookie } },
    );
    const sessionBody = (await sessionResponse.json()) as {
      session: { sessionId: string };
    };
    const sessionId = sessionBody.session.sessionId;

    let releasePreparation!: () => void;
    const preparationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    let preparationStarted!: () => void;
    const preparation = new Promise<void>((resolve) => {
      preparationStarted = resolve;
    });
    const helperWithTheme = harness.helper as unknown as {
      resolveInitialTheme: (theme: null) => Promise<unknown>;
    };
    const originalResolveInitialTheme =
      helperWithTheme.resolveInitialTheme.bind(harness.helper);
    helperWithTheme.resolveInitialTheme = async (theme) => {
      preparationStarted();
      await preparationGate;
      return await originalResolveInitialTheme(theme);
    };

    const requestBody = {
      acknowledge: true,
      id: "acknowledged-send-id",
      sessionId,
      text: "Commit before completing the model turn",
    };
    const post = (signal?: AbortSignal) =>
      fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(requestBody),
        signal,
      });

    const originalController = new AbortController();
    const firstRequest = post(originalController.signal);
    await preparation;
    const duplicateRequest = post();
    originalController.abort();
    await expect(firstRequest).rejects.toMatchObject({ name: "AbortError" });
    releasePreparation();

    const acknowledgement = await duplicateRequest;
    const acknowledgementBody = (await acknowledgement.json()) as {
      ok: boolean;
      snapshot: {
        session: {
          foreground: {
            streaming: boolean;
            projectedMessages: Array<{ role: string; content: string }>;
          };
        };
      };
    };
    expect(acknowledgementBody.ok).toBe(true);
    expect(acknowledgementBody.snapshot.session.foreground.streaming).toBe(
      true,
    );
    expect(
      acknowledgementBody.snapshot.session.foreground.projectedMessages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: requestBody.text,
        }),
      ]),
    );
    await modelStarted;
    expect(modelCalls).toBe(1);
    const queuedBody = {
      acknowledge: true,
      id: "acknowledged-queued-id",
      interject: true,
      sessionId,
      text: "Queue an interjection",
    };
    const queued = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: harness.cookie,
      },
      body: JSON.stringify(queuedBody),
    });
    await expect(queued.json()).resolves.toMatchObject({
      ok: true,
      queued: true,
      interjected: true,
    });
    const queuedDuplicate = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(queuedBody),
      },
    );
    await expect(queuedDuplicate.json()).resolves.toMatchObject({
      ok: true,
      queued: true,
      interjected: true,
    });
    releaseModel();
    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      await expect(session.json()).resolves.toMatchObject({
        snapshot: {
          session: {
            foreground: {
              projectedMessages: expect.arrayContaining([
                expect.objectContaining({
                  role: "assistant",
                  content: "Completed after acknowledgement",
                }),
              ]),
            },
          },
        },
      });
    });
  });

  it("projects model reasoning into Ask Agent Thinking blocks", async () => {
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(
      async ({ onDelta, onThinking }) => {
        calls += 1;
        if (calls === 1) {
          onThinking?.({ type: "thinking_start", thinkingId: "reason-1" });
          onThinking?.({
            type: "thinking_delta",
            thinkingId: "reason-1",
            text: "DISTINCT_REASONING_STEP",
          });
          onThinking?.({ type: "thinking_end", thinkingId: "reason-1" });
          return {
            text: "",
            toolCalls: [
              {
                id: "todo-call",
                name: "todo_write",
                input: {
                  todos: [
                    {
                      id: "one",
                      content: "Look",
                      activeForm: "Looking",
                      status: "in_progress",
                    },
                  ],
                },
              },
            ],
          };
        }
        onThinking?.({
          type: "thinking_delta",
          thinkingId: "reason-2",
          text: "Second step",
        });
        onDelta?.("Final answer");
        return { text: "Final answer", toolCalls: [] };
      },
    );
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Think out loud" }),
    });
    expect(send.ok).toBe(true);

    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      const body = (await session.json()) as {
        snapshot: {
          session: {
            foreground: {
              streaming: boolean;
              projectedMessages: ChatMessage[];
            };
          };
        };
      };
      const { foreground } = body.snapshot.session;
      expect(foreground.streaming).toBe(false);
      const reply = foreground.projectedMessages.at(-1);
      expect(reply?.content).toBe("Final answer");
      expect(
        reply?.blocks.filter((block) => block.type !== "text" || block.text),
      ).toEqual([
        {
          type: "thinking",
          id: "reason-1",
          text: "DISTINCT_REASONING_STEP",
          complete: true,
        },
        expect.objectContaining({ type: "tool_call", id: "todo-call" }),
        {
          type: "thinking",
          id: "reason-2",
          text: "Second step",
          complete: true,
        },
        { type: "text", text: "Final answer" },
      ]);
    });
  });

  it("stops an in-flight helper-owned Ask Agent model turn", async () => {
    const extensionRootPath = await makeExtensionRoot();
    const helperPort = 47214;
    const helperServer = http.createServer();
    servers.push(helperServer);
    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };

    let signalFromCall: AbortSignal | undefined;
    let resolveStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    const publications: AskAgentControllerPublication[] = [];
    const askAgentModelClient = {
      complete: async ({
        signal,
        onDelta,
      }: Parameters<BrowserGatewayAskAgentModelClient["complete"]>[0]) => {
        signalFromCall ??= signal;
        onDelta?.("Partial response");
        resolveStarted?.();
        return await new Promise<string>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("browser_gateway_ask_agent_model_aborted")),
            { once: true },
          );
        });
      },
    } satisfies Pick<BrowserGatewayAskAgentModelClient, "complete">;

    helper = await createIsolatedHelper(options, helperServer, {
      askAgentModelClient,
      beforeAskAgentSnapshotPublish: (publication) => {
        publications.push(publication);
      },
    });
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    const internalHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${discovery.clientSharedSecret}`,
    };
    const ownerResponse = await fetch(
      `${helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          ownerId: "vscode-owner",
          ownerKind: "vscode",
          displayName: "VS Code Owner",
          scope: { kind: "workspace", workspaceId: "ws", displayName: "WS" },
          ownerGenerationId: "vscode-generation-1",
          capabilities: [],
          processId: process.pid,
        }),
      },
    );
    expect(ownerResponse.ok).toBe(true);
    const catalogResponse = await fetch(
      `${helperBase}/internal/model-catalog`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          publishedByOwnerId: "vscode-owner",
          publishedByOwnerGenerationId: "vscode-generation-1",
          helperGenerationId: discovery.helperGenerationId,
          models: [
            {
              id: "gpt-5.6-luna",
              displayName: "GPT-5.6 Luna",
              providerId: "openai-codex",
              contextWindow: 1_050_000,
              reasoningEfforts: [
                "none",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
              ],
              defaultReasoningEffort: "medium",
              authenticated: true,
            },
          ],
        }),
      },
    );
    expect(catalogResponse.ok).toBe(true);
    const credentialResponse = await fetch(
      `${helperBase}/internal/model-auth/credentials`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          bearerToken: "oauth-token-secret",
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
          accountLabel: "acct@example.com",
          canRefresh: true,
        }),
      },
    );
    expect(credentialResponse.ok).toBe(true);

    const sendPromise = fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "Please stream until stopped" }),
    });
    await started;
    expect(signalFromCall?.aborted).toBe(false);

    const overlappingSend = await fetch(`${helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        id: "queued-second",
        text: "Second overlapping send",
      }),
    });
    expect(overlappingSend.ok).toBe(true);
    await expect(overlappingSend.json()).resolves.toMatchObject({
      ok: true,
      queued: true,
      snapshot: {
        session: {
          foreground: {
            messageQueue: [
              {
                id: "queued-second",
                text: "Second overlapping send",
                source: "browser",
              },
            ],
          },
        },
      },
    });

    const stopResponse = await fetch(`${helperBase}/api/ask-agent/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    expect(stopResponse.ok).toBe(true);
    const stopBody = (await stopResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            streaming: boolean;
            status: string;
            projectedMessages: Array<{
              role: string;
              content: string;
              error?: { code?: string; retryable?: boolean };
            }>;
          };
        };
      };
    };
    expect(stopBody).toMatchObject({ ok: true, stopped: true });
    expect(stopBody.snapshot.session.foreground.streaming).toBe(false);
    expect(stopBody.snapshot.session.foreground.status).toBe("idle");
    expect(stopBody.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "",
          blocks: [],
          error: expect.objectContaining({
            message: "Response stopped.",
            code: "model_stopped",
            retryable: false,
          }),
        }),
      ]),
    );
    expect(signalFromCall?.aborted).toBe(true);
    const stopSerialized = JSON.stringify(stopBody.snapshot);
    const stopPublication = publications.find(
      (publication) => publication.serialized === stopSerialized,
    );
    expect(publications.length).toBeGreaterThan(1);
    expect(
      publications.every(
        (publication) =>
          Object.isFrozen(publication.snapshot) &&
          Object.isFrozen(
            publication.snapshot.session.foreground.projectedMessages,
          ),
      ),
    ).toBe(true);
    expect(stopPublication?.snapshot).toEqual(stopBody.snapshot);
    expect(stopPublication?.serialized).toBe(stopSerialized);
    expect(stopPublication?.revision).toBeGreaterThan(1);

    const sendResponse = await sendPromise;
    expect(sendResponse.ok).toBe(true);
    const sendBody = (await sendResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            streaming: boolean;
            status: string;
            projectedMessages: Array<{
              role: string;
              content: string;
              error?: { code?: string; retryable?: boolean };
            }>;
          };
        };
      };
    };
    expect(sendBody.snapshot.session.foreground.streaming).toBe(false);
    expect(sendBody.snapshot.session.foreground.status).toBe("idle");
    expect(sendBody.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "",
          blocks: [],
          error: expect.objectContaining({
            message: "Response stopped.",
            code: "model_stopped",
            retryable: false,
          }),
        }),
      ]),
    );

    await waitForExpectation(async () => {
      const session = await fetch(`${helperBase}/api/ask-agent/session`, {
        headers: { Cookie: cookie },
      });
      const body = (await session.json()) as {
        snapshot: {
          session: {
            foreground: {
              messageQueue: unknown[];
              projectedMessages: Array<{ role: string; content: string }>;
            };
          };
        };
      };
      expect(body.snapshot.session.foreground.messageQueue).toEqual([]);
      expect(body.snapshot.session.foreground.projectedMessages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "user",
            content: "Second overlapping send",
          }),
        ]),
      );
    });

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("edits, removes, and steers helper-owned Ask Agent queued messages", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ signal }) => {
      calls += 1;
      if (calls > 1) return { text: "Steered reply", toolCalls: [] };
      resolveStarted();
      return await new Promise((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new Error("browser_gateway_ask_agent_model_aborted")),
          { once: true },
        );
      });
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(body),
      });

    const firstSend = post("/api/ask-agent/send", { text: "Long running" });
    await started;
    for (const [id, text] of [
      ["queued-a", "Queued A"],
      ["queued-b", "Queued B"],
      ["queued-c", "Queued C"],
    ]) {
      const queued = await post("/api/ask-agent/send", { id, text });
      await expect(queued.json()).resolves.toMatchObject({ queued: true });
    }

    const edit = await post("/api/ask-agent/queue", {
      action: "update",
      id: "queued-c",
      text: "Edited C",
    });
    expect(edit.ok).toBe(true);
    const remove = await post("/api/ask-agent/queue", {
      action: "remove",
      id: "queued-a",
    });
    const removeBody = (await remove.json()) as {
      snapshot: {
        session: { foreground: { messageQueue: Array<{ id: string }> } };
      };
    };
    expect(
      removeBody.snapshot.session.foreground.messageQueue.map((q) => q.id),
    ).toEqual(["queued-b", "queued-c"]);
    const missing = await post("/api/ask-agent/queue", {
      action: "remove",
      id: "queued-a",
    });
    expect(missing.status).toBe(404);

    const steer = await post("/api/ask-agent/queue", {
      action: "steer",
      id: "queued-c",
    });
    expect(steer.ok).toBe(true);
    await firstSend;

    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      const body = (await session.json()) as {
        snapshot: {
          session: {
            foreground: {
              messageQueue: Array<{ id: string }>;
              projectedMessages: Array<{ role: string; content: string }>;
            };
          };
        };
      };
      const userTexts = body.snapshot.session.foreground.projectedMessages
        .filter((message) => message.role === "user")
        .map((message) => message.content);
      // The steered message runs right after the stopped turn, before B.
      expect(userTexts.slice(0, 2)).toEqual(["Long running", "Edited C"]);
      expect(userTexts).not.toContain("Queued A");
    });
  });

  it("takes an interjecting queued message into the running turn at its next break", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let releaseFirstCall!: () => void;
    const firstCallReleased = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });
    const secondCallMessages: string[] = [];
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      calls += 1;
      if (calls === 1) {
        resolveStarted();
        await firstCallReleased;
        return {
          text: "Looking into it.",
          toolCalls: [
            {
              id: "call_todos",
              name: "todo_write",
              input: {
                todos: [
                  {
                    id: "look",
                    content: "Look into it",
                    activeForm: "Looking into it",
                    status: "in_progress",
                  },
                ],
              },
            },
          ],
        };
      }
      secondCallMessages.push(
        getLatestStringUserMessage(params.iterationMessages),
      );
      return { text: "Checked the facts too.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(body),
      });

    const firstSend = post("/api/ask-agent/send", { text: "Research this" });
    await started;
    const queued = await post("/api/ask-agent/send", {
      id: "steer-1",
      text: "Check the facts as well",
    });
    const queuedBody = (await queued.json()) as {
      queued?: boolean;
      interjected?: boolean;
      snapshot: {
        session: {
          foreground: {
            queueInterjectionAvailable?: boolean;
            messageQueue: Array<{ id: string; interjectionReady?: boolean }>;
          };
        };
      };
    };
    expect(queuedBody).toMatchObject({ queued: true });
    expect(queuedBody.interjected).toBeUndefined();
    expect(
      queuedBody.snapshot.session.foreground.queueInterjectionAvailable,
    ).toBe(true);
    const interject = await post("/api/ask-agent/queue", {
      action: "interject",
      id: "steer-1",
    });
    const interjectBody = (await interject.json()) as typeof queuedBody;
    expect(interjectBody.snapshot.session.foreground.messageQueue).toEqual([
      expect.objectContaining({ id: "steer-1", interjectionReady: true }),
    ]);

    releaseFirstCall();
    const firstResponse = await firstSend;
    const body = (await firstResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            streaming: boolean;
            messageQueue: unknown[];
            projectedMessages: Array<{
              id: string;
              role: string;
              content: string;
              blocks: Array<{ type: string; name?: string }>;
            }>;
          };
        };
      };
    };
    const foreground = body.snapshot.session.foreground;
    // One turn: the second model call answered the interjection.
    expect(calls).toBe(2);
    expect(secondCallMessages).toEqual(["Check the facts as well"]);
    expect(foreground.streaming).toBe(false);
    expect(foreground.messageQueue).toEqual([]);
    expect(
      foreground.projectedMessages.map((message) => [
        message.role,
        message.content,
      ]),
    ).toEqual([
      ["user", "Research this"],
      ["assistant", "Looking into it."],
      ["user", "Check the facts as well"],
      ["assistant", "Checked the facts too."],
    ]);
    // The message kept its queue id, and the tool call stayed with the reply
    // segment that made it.
    expect(foreground.projectedMessages[2]?.id).toBe("steer-1");
    expect(foreground.projectedMessages[1]?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tool_call", name: "todo_write" }),
      ]),
    );
    // Not sent a second time as its own turn once the turn ended.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(2);
  });

  it("replays every segment of a turn split by interjections in order", async () => {
    const gates = [0, 1].map(() => {
      let release!: () => void;
      let reached!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reachedPromise = new Promise<void>((resolve) => {
        reached = resolve;
      });
      return { release, released, reached, reachedPromise };
    });
    const todoCall = (id: string) => ({
      id,
      name: "todo_write",
      input: {
        todos: [
          {
            id: "look",
            content: "Look into it",
            activeForm: "Looking into it",
            status: "in_progress",
          },
        ],
      },
    });
    let nextTurnMessages: readonly CoreModelMessage[] = [];
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      calls += 1;
      if (calls === 1 || calls === 2) {
        const gate = gates[calls - 1]!;
        gate.reached();
        await gate.released;
        // Non-streaming replies: text arrives only in the result.
        return calls === 1
          ? { text: "Starting.", toolCalls: [todoCall("call_1")] }
          : { text: "Answer one.", toolCalls: [todoCall("call_2")] };
      }
      if (calls === 3) return { text: "Answer two.", toolCalls: [] };
      nextTurnMessages = params.iterationMessages ?? [];
      return { text: "Next answer.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(body),
      });

    const firstSend = post("/api/ask-agent/send", { text: "Research this" });
    await gates[0]!.reachedPromise;
    const first = await post("/api/ask-agent/send", {
      id: "steer-1",
      text: "First steer",
      interject: true,
    });
    await expect(first.json()).resolves.toMatchObject({
      queued: true,
      interjected: true,
    });
    gates[0]!.release();
    await gates[1]!.reachedPromise;
    const second = await post("/api/ask-agent/send", {
      id: "steer-2",
      text: "Second steer",
      interject: true,
    });
    await expect(second.json()).resolves.toMatchObject({ interjected: true });
    gates[1]!.release();
    const firstResponse = await firstSend;
    const body = (await firstResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: Array<{ role: string; content: string }>;
          };
        };
      };
    };
    expect(
      body.snapshot.session.foreground.projectedMessages.map((message) => [
        message.role,
        message.content,
      ]),
    ).toEqual([
      ["user", "Research this"],
      ["assistant", "Starting."],
      ["user", "First steer"],
      ["assistant", "Answer one."],
      ["user", "Second steer"],
      ["assistant", "Answer two."],
    ]);

    const next = await post("/api/ask-agent/send", { text: "Next" });
    expect(next.ok).toBe(true);
    const describe = (message: CoreModelMessage): string => {
      if (typeof message.content === "string") {
        return `${message.role}:${message.content}`;
      }
      return `${message.role}:${message.content
        .map((block) =>
          block.type === "text"
            ? block.text
            : block.type === "tool_use"
              ? `tool_use(${block.id})`
              : block.type === "tool_result"
                ? `tool_result(${block.tool_use_id})`
                : block.type,
        )
        .join("|")}`;
    };
    expect(
      nextTurnMessages
        .filter(
          (message) =>
            !(
              message.role === "user" &&
              typeof message.content !== "string" &&
              message.content.some(
                (block) =>
                  block.type === "text" &&
                  block.text.includes("<agentlink-memory"),
              )
            ),
        )
        .map(describe),
    ).toEqual([
      "user:Research this",
      "assistant:Starting.|tool_use(call_1)",
      "user:tool_result(call_1)",
      "user:First steer",
      "assistant:Answer one.|tool_use(call_2)",
      "user:tool_result(call_2)",
      "user:Second steer",
      "assistant:Answer two.",
      "user:Next",
    ]);
  });

  it("keeps a queued message waiting for the turn end unless it interjects", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let releaseFirstCall!: () => void;
    const firstCallReleased = new Promise<void>((resolve) => {
      releaseFirstCall = resolve;
    });
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      calls += 1;
      if (calls === 1) {
        resolveStarted();
        await firstCallReleased;
        return {
          text: "",
          toolCalls: [
            {
              id: "call_todos",
              name: "todo_write",
              input: {
                todos: [
                  {
                    id: "look",
                    content: "Look into it",
                    activeForm: "Looking into it",
                    status: "in_progress",
                  },
                ],
              },
            },
          ],
        };
      }
      if (calls === 2) return { text: "Researched.", toolCalls: [] };
      return {
        text: `Reply to ${getLatestStringUserMessage(params.iterationMessages)}`,
        toolCalls: [],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify(body),
      });

    const firstSend = post("/api/ask-agent/send", { text: "Research this" });
    await started;
    const queued = await post("/api/ask-agent/send", {
      id: "later-1",
      text: "After that",
    });
    await expect(queued.json()).resolves.toMatchObject({ queued: true });
    releaseFirstCall();
    await firstSend;

    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      const body = (await session.json()) as {
        snapshot: {
          session: {
            foreground: {
              streaming: boolean;
              projectedMessages: Array<{ role: string; content: string }>;
            };
          };
        };
      };
      expect(body.snapshot.session.foreground.streaming).toBe(false);
      expect(
        body.snapshot.session.foreground.projectedMessages.map((message) => [
          message.role,
          message.content,
        ]),
      ).toEqual([
        ["user", "Research this"],
        ["assistant", "Researched."],
        ["user", "After that"],
        ["assistant", "Reply to After that"],
      ]);
    });
  });

  it("resumes streaming when switching back to a chat whose turn is still running", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let releaseCall!: () => void;
    const callReleased = new Promise<void>((resolve) => {
      releaseCall = resolve;
    });
    const modelClient = makeAskAgentToolLoopClient(async () => {
      resolveStarted();
      await callReleased;
      return { text: "Done.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = async (route: string, body: unknown) =>
      (await (
        await fetch(`${harness.helperBase}${route}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify(body),
        })
      ).json()) as {
        snapshot: {
          session: { foreground: { sessionId: string; streaming: boolean } };
        };
      };

    const firstSend = post("/api/ask-agent/send", { text: "Long job" });
    await started;
    const working = (
      (await (
        await fetch(`${harness.helperBase}/api/ask-agent/session`, {
          headers: { Cookie: harness.cookie },
        })
      ).json()) as Awaited<ReturnType<typeof post>>
    ).snapshot.session.foreground;
    expect(working.streaming).toBe(true);

    const other = await post("/api/ask-agent/session/new", {});
    expect(other.snapshot.session.foreground.sessionId).not.toBe(
      working.sessionId,
    );
    expect(other.snapshot.session.foreground.streaming).toBe(false);

    const back = await post("/api/ask-agent/session/load", {
      sessionId: working.sessionId,
    });
    expect(back.snapshot.session.foreground).toMatchObject({
      sessionId: working.sessionId,
      streaming: true,
    });

    releaseCall();
    await firstSend;
  });

  it("awaits an in-flight cancellation publication before helper shutdown", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let blockCancellationPublication = false;
    let resolveCancellationPublicationStarted!: () => void;
    const cancellationPublicationStarted = new Promise<void>((resolve) => {
      resolveCancellationPublicationStarted = resolve;
    });
    let releaseCancellationPublication!: () => void;
    const cancellationPublicationBlocked = new Promise<void>((resolve) => {
      releaseCancellationPublication = resolve;
    });
    const modelClient = makeAskAgentToolLoopClient(async ({ signal }) => {
      resolveStarted();
      return await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => reject(new Error("browser_gateway_ask_agent_model_aborted")),
          { once: true },
        );
      });
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      beforeAskAgentSnapshotPublish: async () => {
        if (!blockCancellationPublication) return;
        blockCancellationPublication = false;
        resolveCancellationPublicationStarted();
        await cancellationPublicationBlocked;
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Stop while shutting down" }),
    });
    await started;
    blockCancellationPublication = true;
    const stopPromise = fetch(`${harness.helperBase}/api/ask-agent/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: "{}",
    });
    await cancellationPublicationStarted;

    let shutdownCompleted = false;
    const shutdown = helper
      .stop("test-cancellation-publication-shutdown")
      .then(() => {
        shutdownCompleted = true;
      });
    await Promise.resolve();
    expect(shutdownCompleted).toBe(false);

    releaseCancellationPublication();
    const stopResponse = await stopPromise;
    expect(stopResponse.ok).toBe(true);
    await shutdown;
    helper = null;
    await expect(sendPromise).resolves.toMatchObject({ ok: true });
  });

  it("registers the active turn before the initial publication commits", async () => {
    let releasePublication!: () => void;
    const publicationBlocked = new Promise<void>((resolve) => {
      releasePublication = resolve;
    });
    let resolvePublicationStarted!: () => void;
    const publicationStarted = new Promise<void>((resolve) => {
      resolvePublicationStarted = resolve;
    });
    let didInvokeModel = false;
    const modelClient = makeAskAgentToolLoopClient(async ({ signal }) => {
      if (!signal) throw new Error("expected Ask Agent abort signal");
      didInvokeModel = true;
      if (signal.aborted) {
        throw new Error("browser_gateway_ask_agent_model_aborted");
      }
      return { text: "Unexpected completion", toolCalls: [] };
    });
    let blockNextPublication = false;
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      beforeAskAgentSnapshotPublish: async () => {
        if (!blockNextPublication) return;
        blockNextPublication = false;
        resolvePublicationStarted();
        await publicationBlocked;
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    blockNextPublication = true;

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Block the initial publication" }),
    });
    await publicationStarted;

    const overlappingSend = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ text: "Must be queued" }),
      },
    );
    expect(overlappingSend.ok).toBe(true);
    await expect(overlappingSend.json()).resolves.toMatchObject({
      ok: true,
      queued: true,
    });

    let shutdownCompleted = false;
    const shutdown = helper
      .stop("test-initial-publication-shutdown")
      .then(() => {
        shutdownCompleted = true;
      });
    await Promise.resolve();
    expect(shutdownCompleted).toBe(false);

    releasePublication();
    await shutdown;
    helper = null;

    expect(didInvokeModel).toBe(true);
    const sendResponse = await sendPromise;
    expect(sendResponse.ok).toBe(true);
  });

  it("aborts and settles an active Ask Agent turn before helper shutdown completes", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let signalFromCall: AbortSignal | undefined;
    let didSettleModelCall = false;
    const modelClient = makeAskAgentToolLoopClient(
      async ({ signal, onDelta }) => {
        if (!signal) throw new Error("expected Ask Agent abort signal");
        signalFromCall = signal;
        onDelta?.("Partial response");
        resolveStarted();
        try {
          return await new Promise<never>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () =>
                reject(new Error("browser_gateway_ask_agent_model_aborted")),
              { once: true },
            );
          });
        } finally {
          didSettleModelCall = true;
        }
      },
    );
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Keep running until shutdown" }),
    });
    await started;
    expect(helper.getLifecycleStateForTest().livenessReasons).toContain(
      "ask_agent_turn",
    );
    expect(helper.isIdleShutdownEligibleForTest(Date.now() + 120_001)).toBe(
      false,
    );

    await helper.stop("test-shutdown");
    expect(helper.getLifecycleStateForTest()).toMatchObject({
      activeStreamCount: 0,
      livenessReasons: [],
    });
    helper = null;

    expect(signalFromCall?.aborted).toBe(true);
    expect(didSettleModelCall).toBe(true);
    await expect(sendPromise).resolves.toMatchObject({ ok: true });
  });

  it("returns self-contained context guidance for invalid Ask Agent questions", async () => {
    let callCount = 0;
    const seenToolMessages: CoreModelMessage[][] = [];
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      callCount++;
      seenToolMessages.push([...(toolMessages ?? [])]);
      if (callCount === 1) {
        return {
          text: "I described the choice above.",
          toolCalls: [
            {
              id: "call_invalid_question",
              name: "ask_user",
              input: {
                questions: [
                  {
                    id: "continue",
                    type: "yes_no",
                    question: "Continue?",
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "I need to include context in the question call.",
        toolCalls: [],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Ask me something" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        ui: { question: unknown };
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );
    const errorToolMessage = seenToolMessages[1]?.[0];
    const errorResult =
      errorToolMessage && Array.isArray(errorToolMessage.content)
        ? errorToolMessage.content.find((block) => block.type === "tool_result")
        : undefined;

    expect(send.ok).toBe(true);
    expect(callCount).toBe(2);
    expect(body.snapshot.ui.question).toBeNull();
    expect(assistant?.content).toBe(
      "I need to include context in the question call.",
    );
    expect(errorResult).toMatchObject({
      type: "tool_result",
      tool_use_id: "call_invalid_question",
      is_error: true,
    });
    expect(
      errorResult && errorResult.type === "tool_result"
        ? String(errorResult.content)
        : "",
    ).toContain("visible context in this tool call");
    expect(
      errorResult && errorResult.type === "tool_result"
        ? String(errorResult.content)
        : "",
    ).toContain("Preceding assistant messages are intentionally not used");
  });

  it("publishes the answered Ask Agent question before the resumed model turn produces output", async () => {
    const publications: AskAgentControllerPublication[] = [];
    let callCount = 0;
    let releaseResumedTurn: (() => void) | undefined;
    const resumedTurnGate = new Promise<void>((resolve) => {
      releaseResumedTurn = resolve;
    });
    const modelClient = makeAskAgentToolLoopClient(async ({ onDelta }) => {
      callCount++;
      if (callCount === 1) {
        onDelta?.("Need input before continuing.");
        return {
          text: "Need input before continuing.",
          toolCalls: [
            {
              id: "call_question",
              name: "ask_user",
              input: {
                context: "Need a read-only choice.",
                questions: [
                  {
                    id: "continue",
                    type: "yes_no",
                    question: "Continue with the read-only plan?",
                  },
                ],
              },
            },
          ],
        };
      }
      await resumedTurnGate;
      onDelta?.("Continuing.");
      return { text: "Continuing.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      beforeAskAgentSnapshotPublish: (publication) => {
        publications.push(publication);
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Ask me something" }),
    });
    expect(send.ok).toBe(true);
    const beforeAnswerRevision = Math.max(
      0,
      ...publications.map(({ revision }) => revision),
    );

    const answerPromise = fetch(
      `${harness.helperBase}/api/ask-agent/question`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          id: "call_question",
          answers: { continue: true },
        }),
      },
    );
    try {
      await waitForExpectation(() => {
        expect(callCount).toBe(2);
        const answered = publications.find(
          ({ revision, snapshot }) =>
            revision > beforeAnswerRevision &&
            snapshot.ui.question === null &&
            snapshot.session.foreground.streaming === true &&
            snapshot.session.foreground.projectedMessages.some((message) =>
              message.blocks?.some((block) => block.type === "question_answer"),
            ),
        );
        expect(answered).toBeTruthy();
      });
    } finally {
      releaseResumedTurn?.();
    }
    const answer = await answerPromise;
    expect(answer.ok).toBe(true);
    const answerBody = (await answer.json()) as {
      snapshot: { session: { foreground: { streaming: boolean } } };
    };
    expect(answerBody.snapshot.session.foreground.streaming).toBe(false);
  });

  it("surfaces safe Ask Agent ask_user tool calls and resumes after submitted answers", async () => {
    let callCount = 0;
    const seenToolMessages: CoreModelMessage[][] = [];
    const expectedAnswerToolMessage = expect.objectContaining({
      role: "assistant",
      content: [
        expect.objectContaining({
          type: "tool_use",
          id: "call_question",
          name: "ask_user",
        }),
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call_question",
          content: JSON.stringify({
            ok: true,
            responses: [
              {
                question: "Continue with the read-only plan?",
                answer: true,
                note: "Proceed safely.",
              },
            ],
          }),
        }),
      ],
    });
    const modelClient = makeAskAgentToolLoopClient(
      async ({ onDelta, toolMessages }) => {
        callCount++;
        seenToolMessages.push([...(toolMessages ?? [])]);
        if (callCount === 1) {
          onDelta?.("Need input before continuing.");
          return {
            text: "Need input before continuing.",
            toolCalls: [
              {
                id: "call_question",
                name: "ask_user",
                input: {
                  context: "Need a read-only choice.",
                  questions: [
                    {
                      id: "continue",
                      type: "yes_no",
                      question: "Continue with the read-only plan?",
                    },
                  ],
                },
              },
            ],
          };
        }
        if (callCount === 2) {
          throw Object.assign(new Error("test model overloaded after answer"), {
            code: "overloaded",
            retryable: true,
          });
        }
        onDelta?.("Continuing after your answer.");
        return { text: "Continuing after your answer.", toolCalls: [] };
      },
    );
    const streamingMetrics = new StreamingBaselineRecorder();
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      streamingMetrics,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Ask me something" }),
    });
    const sendBody = (await send.json()) as {
      snapshot: {
        ui: { question: { id: string; context: string } | null };
        session: {
          foreground: { streaming: boolean; projectedMessages: ChatMessage[] };
        };
      };
    };

    expect(send.ok).toBe(true);
    expect(sendBody.snapshot.ui.question).toMatchObject({
      id: "call_question",
      context: "Need a read-only choice.",
    });
    expect(sendBody.snapshot.session.foreground.streaming).toBe(false);

    const answer = await fetch(`${harness.helperBase}/api/ask-agent/question`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({
        id: "call_question",
        answers: { continue: true },
        notes: { continue: "Proceed safely." },
      }),
    });
    const answerBody = (await answer.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    let assistant =
      answerBody.snapshot.session.foreground.projectedMessages.find(
        (message) => message.role === "assistant",
      );

    expect(answer.ok).toBe(true);
    expect(callCount).toBe(2);
    expect(seenToolMessages[0]).toEqual([]);
    expect(seenToolMessages[1]).toEqual([expectedAnswerToolMessage]);
    expect(assistant?.content).toBe("");
    expect(assistant?.error).toMatchObject({
      message: "test model overloaded after answer",
      retryable: true,
      code: "overloaded",
    });
    expect(assistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "call_question",
          name: "ask_user",
          complete: true,
        }),
        expect.objectContaining({
          type: "question_answer",
          items: [
            {
              question: "Continue with the read-only plan?",
              answer: true,
              note: "Proceed safely.",
            },
          ],
        }),
      ]),
    );

    const retry = await fetch(`${harness.helperBase}/api/ask-agent/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({
        sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
      }),
    });
    const retryBody = (await retry.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    assistant = retryBody.snapshot.session.foreground.projectedMessages.find(
      (message) =>
        message.role === "assistant" &&
        message.content === "Continuing after your answer.",
    );

    expect(retry.ok).toBe(true);
    expect(callCount).toBe(3);
    expect(seenToolMessages[2]).toEqual([expectedAnswerToolMessage]);
    expect(assistant?.blocks).toEqual([
      { type: "text", text: "Continuing after your answer." },
    ]);
    expect(streamingMetrics.summarize("ask-agent-helper")).toMatchObject({
      textDeltas: 2,
      semanticDeltas: 2,
      coalescingOpportunities: 0,
      connectedClientsMax: 0,
    });
    expect(
      streamingMetrics.summarize("ask-agent-helper").snapshotBuilds,
    ).toBeGreaterThanOrEqual(4);
    expect(
      streamingMetrics.summarize("ask-agent-helper").projectedMessages,
    ).toBeGreaterThan(0);
  });

  it("gives Ask Agent VS Code's global instructions and loads a skill", async () => {
    const home = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-home-")),
    );
    const skillPath = path.join(
      home,
      ".agentlink",
      "skills",
      "ask-skill",
      "SKILL.md",
    );
    await fs.mkdir(path.dirname(skillPath), { recursive: true });
    await fs.writeFile(
      path.join(home, ".agentlink", "CLAUDE.md"),
      "ASK-OWNER-RULE-5",
    );
    await fs.writeFile(
      skillPath,
      "---\nname: ask-skill\ndescription: Distinctive Ask Agent skill\n---\nASK-SKILL-BODY-8",
    );
    const calls: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      calls.push(params);
      if (calls.length === 1) {
        return {
          text: "",
          toolCalls: [
            {
              id: "call_skill",
              name: "load_skill",
              input: { path: skillPath },
            },
          ],
        };
      }
      return { text: "Skill used.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentInstructionsHomeDir: home,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    try {
      const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ text: "Use my skill" }),
      });
      expect(send.ok).toBe(true);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.additionalInstructions).toContain(
        "# Instructions (~/.agentlink/CLAUDE.md):\nASK-OWNER-RULE-5",
      );
      expect(calls[0]?.additionalInstructions).toContain(`path="${skillPath}"`);
      expect(calls[0]?.tools?.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["load_skill", "read_skill_resource"]),
      );
      expect(JSON.stringify(calls[1]?.iterationMessages)).toContain(
        "ASK-SKILL-BODY-8",
      );
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  it("applies safe Ask Agent todo_write and set_task_status tool calls", async () => {
    let callCount = 0;
    const routings: BrowserGatewayAskAgentCompletionParams["codexRouting"][] =
      [];
    const publications: AskAgentControllerPublication[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      routings.push(params.codexRouting);
      expect(params.memoryContextBeforeIndex).toBeDefined();
      const anchor = params.memoryContextBeforeIndex!;
      const anchoredMessage = params.iterationMessages?.[anchor];
      expect(anchoredMessage?.role).toBe("user");
      expect(JSON.stringify(anchoredMessage?.content)).toContain(
        callCount < 2 ? "Track and finish this" : "Another turn",
      );
      callCount++;
      if (callCount === 1) {
        return {
          text: "Tracking work.",
          toolCalls: [
            {
              id: "call_todos",
              name: "todo_write",
              input: {
                todos: [
                  {
                    id: "audit",
                    content: "Audit safe tools",
                    activeForm: "Auditing safe tools",
                    status: "in_progress",
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "Done.",
        toolCalls: [
          {
            id: "call_final",
            name: "set_task_status",
            input: {
              status: "completed",
              summary: "Safe Ask Agent tool loop completed.",
              completeTodos: true,
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      beforeAskAgentSnapshotPublish: (publication) => {
        publications.push(publication);
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Track and finish this" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: {
          foreground: {
            todos: Array<{ id: string; status: string }>;
            projectedMessages: ChatMessage[];
          };
        };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );

    expect(send.ok).toBe(true);
    expect(body.snapshot.session.foreground.todos).toEqual([
      expect.objectContaining({ id: "audit", status: "completed" }),
    ]);
    expect(assistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "call_todos",
          name: "todo_write",
          complete: true,
          inputJson: JSON.stringify({
            todos: [
              {
                id: "audit",
                content: "Audit safe tools",
                activeForm: "Auditing safe tools",
                status: "in_progress",
              },
            ],
          }),
        }),
        expect.objectContaining({
          type: "tool_call",
          id: "call_final",
          name: "set_task_status",
          complete: true,
          inputJson: JSON.stringify({
            status: "completed",
            summary: "Safe Ask Agent tool loop completed.",
            completeTodos: true,
          }),
        }),
      ]),
    );
    expect(assistant?.finalMarker).toMatchObject({
      status: "completed",
      source: "tool",
      summary: "Safe Ask Agent tool loop completed.",
      toolCall: expect.objectContaining({ name: "set_task_status" }),
    });
    const finalPublication = publications.at(-1);
    expect(finalPublication?.snapshot).toEqual(body.snapshot);
    expect(finalPublication?.serialized).toBe(JSON.stringify(body.snapshot));
    expect(routings).toHaveLength(2);
    expect(routings[0]?.sessionId).toBeTruthy();
    expect(routings[0]?.turnState).toBeDefined();
    expect(routings[0]?.conversationState).toBeDefined();
    expect(routings[1]?.turnState).toBe(routings[0]?.turnState);
    expect(routings[1]?.conversationState).toBe(routings[0]?.conversationState);
    expect(finalPublication?.serialized).not.toContain("codexRouting");
    const nextTurn = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Another turn" }),
    });
    expect(nextTurn.ok).toBe(true);
    expect(routings[2]?.sessionId).toBe(routings[0]?.sessionId);
    expect(routings[2]?.turnState).not.toBe(routings[0]?.turnState);
    expect(routings[2]?.conversationState).toBe(routings[0]?.conversationState);
    expect(finalPublication?.snapshot.session.foreground.streaming).toBe(false);
    expect(
      finalPublication?.snapshot.session.foreground.projectedMessages.find(
        (message) => message.role === "assistant",
      )?.finalMarker,
    ).toMatchObject({ status: "completed", source: "tool" });
  });

  it("rejects Ask Agent waiting_for_user in favour of ask_user and recovers to completed", async () => {
    let callCount = 0;
    let rejectedResult = "";
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      callCount++;
      if (callCount === 1) {
        return {
          text: "Tracking the task.",
          toolCalls: [
            {
              id: "call_todos",
              name: "todo_write",
              input: {
                todos: [
                  {
                    id: "audit",
                    content: "Audit the change",
                    activeForm: "Auditing the change",
                    status: "in_progress",
                  },
                ],
              },
            },
          ],
        };
      }
      if (callCount === 2) {
        return {
          text: "Waiting for your input.",
          toolCalls: [
            {
              id: "call_waiting",
              name: "set_task_status",
              input: {
                status: "waiting_for_user",
                summary: "Waiting for your input.",
                continuePrompt: "Continue the audit",
                completeTodos: true,
              },
            },
          ],
        };
      }
      for (const message of params.iterationMessages ?? []) {
        if (message.role !== "user" || !Array.isArray(message.content)) {
          continue;
        }
        for (const block of message.content) {
          if (
            block.type === "tool_result" &&
            block.tool_use_id === "call_waiting" &&
            typeof block.content === "string"
          ) {
            rejectedResult = block.content;
          }
        }
      }
      return {
        text: "Still working.",
        toolCalls: [
          {
            id: "call_final",
            name: "set_task_status",
            input: {
              status: "completed",
              summary: "The audit is complete.",
              completeTodos: true,
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Audit this change" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: {
          foreground: {
            todos: Array<{ id: string; status: string }>;
            projectedMessages: ChatMessage[];
          };
        };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );

    expect(send.ok).toBe(true);
    expect(callCount).toBe(3);
    expect(rejectedResult).toContain("call ask_user");
    expect(body.snapshot.session.foreground.todos).toEqual([
      expect.objectContaining({ id: "audit", status: "completed" }),
    ]);
    expect(assistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "call_waiting",
          name: "set_task_status",
          complete: true,
        }),
        expect.objectContaining({
          type: "tool_call",
          id: "call_final",
          name: "set_task_status",
          complete: true,
        }),
      ]),
    );
    expect(assistant?.finalMarker).toMatchObject({
      status: "completed",
      source: "tool",
      summary: "The audit is complete.",
      toolCall: expect.objectContaining({ id: "call_final" }),
    });
  });

  it("bounces set_task_status back when the turn delivered no response content", async () => {
    let callCount = 0;
    const nudges: string[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      callCount++;
      for (const message of params.iterationMessages ?? []) {
        if (message.role !== "user" || !Array.isArray(message.content)) {
          continue;
        }
        for (const block of message.content) {
          if (
            block.type === "tool_result" &&
            typeof block.content === "string" &&
            block.content.includes("response_not_delivered")
          ) {
            nudges.push(block.content);
          }
        }
      }
      if (callCount === 1) {
        // Claims completion without ever writing the deliverable.
        return {
          text: "",
          toolCalls: [
            {
              id: "call_final_empty",
              name: "set_task_status",
              input: {
                status: "completed",
                summary:
                  "Prepared a requirements-focused meeting guide with architecture recommendations, privacy prompts, and effort ranges.",
              },
            },
          ],
        };
      }
      // Recovers by putting the whole response in the summary, as the
      // final-status contract asks, with no text-first duplicate.
      return {
        text: "",
        toolCalls: [
          {
            id: "call_final_real",
            name: "set_task_status",
            input: {
              status: "completed",
              summary:
                "Meeting guide: 1. Confirm stakeholder requirements. 2. Compare Azure API Management tiers. 3. Review OAIC privacy obligations.",
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Prepare a meeting guide" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: {
          foreground: { projectedMessages: ChatMessage[] };
        };
      };
    };
    expect(send.ok).toBe(true);
    expect(callCount).toBe(2);
    expect(nudges.length).toBeGreaterThan(0);

    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );
    expect(assistant?.content).toContain("Meeting guide: 1.");
    expect(assistant?.finalMarker).toMatchObject({
      status: "completed",
      source: "tool",
      summary: expect.stringContaining("Meeting guide: 1."),
    });
    // The summary renders in the final-status card only, not again as body text.
    expect(
      assistant?.blocks.some(
        (block) =>
          block.type === "text" && block.text.includes("Meeting guide"),
      ),
    ).toBe(false);
  });

  it("accepts a repeated contentless completion instead of looping forever", async () => {
    let callCount = 0;
    const modelClient = makeAskAgentToolLoopClient(async () => {
      callCount++;
      return {
        text: "",
        toolCalls: [
          {
            id: `call_final_${callCount}`,
            name: "set_task_status",
            input: {
              status: "completed",
              summary: "Prepared the meeting guide.",
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Prepare a meeting guide" }),
    });
    expect(send.ok).toBe(true);
    // One nudge, then the second attempt is accepted to bound the loop.
    expect(callCount).toBe(2);
  });

  it("executes autonomous memory locally with browser provenance and no approval", async () => {
    const manage = vi.fn<MemoryToolProvider["manage"]>().mockResolvedValue({
      result: {
        disposition: "created",
        relatedRecords: [],
        auditEventId: "audit-browser-memory",
      },
      health: {
        status: "ready",
        retrieval: "lexical-only",
        crud: true,
        dedupe: true,
        conflict: true,
        auditUndo: true,
        recordCount: 1,
        activeRecordCount: 1,
        auditEventCount: 1,
      },
    });
    const recall = vi
      .fn<MemoryToolProvider["recall"]>()
      .mockResolvedValueOnce({
        result: { memories: [], mode: "lexical-only" },
        health: {
          status: "ready",
          retrieval: "lexical-only",
          crud: true,
          dedupe: true,
          conflict: true,
          auditUndo: true,
          recordCount: 1,
          activeRecordCount: 1,
          auditEventCount: 1,
        },
      })
      .mockRejectedValueOnce(
        new Error("Project-scoped memory requires an active project"),
      );
    const healthSnapshot: MemoryHealthSnapshot = {
      status: "ready",
      retrieval: "lexical-only",
      crud: true,
      dedupe: true,
      conflict: true,
      auditUndo: true,
      recordCount: 1,
      activeRecordCount: 1,
      auditEventCount: 1,
      reason: "private memory path /Users/test/autonomous-memory",
    };
    const { reason: _privateReason, ...publicHealthSnapshot } = healthSnapshot;
    const health = vi.fn(async () => healthSnapshot);
    const query = vi.fn<MemoryInspectionProvider["query"]>().mockResolvedValue({
      result: { records: [], total: 0 },
      health: healthSnapshot,
    });
    const activity = vi
      .fn<MemoryInspectionProvider["activity"]>()
      .mockResolvedValue({
        events: [
          {
            id: "audit-browser-memory",
            operation: "remember",
            disposition: "created",
            occurredAt: "2026-07-25T12:00:00.000Z",
            actor: {
              source: "foreground_agent",
              observedAt: "2026-07-25T12:00:00.000Z",
              sessionId: "browser-session",
            },
            scope: { kind: "global", id: "agentlink-user" },
            changes: [],
          },
        ],
        health: healthSnapshot,
      });
    const manageAsUser = vi
      .fn<MemoryInspectionProvider["manageAsUser"]>()
      .mockResolvedValue({
        result: {
          disposition: "not-found" as const,
          relatedRecords: [],
          auditEventId: "audit-browser-user",
        },
        health: healthSnapshot,
      });
    const exportArchive = vi.fn(async () => ({
      archive: {
        schema: "agentlink-memory" as const,
        version: 1 as const,
        archiveId: "archive-browser",
        exportedAt: "2026-07-25T12:00:00.000Z",
        scope: { kind: "global" as const, id: "agentlink-user" },
        records: [],
        warning: "Export warning",
      },
      health: healthSnapshot,
    }));
    const importArchive = vi.fn(async () => ({
      result: {
        importedCount: 0,
        skippedCount: 0,
        snapshotId: "snapshot-browser",
        auditEventId: "audit-browser-import",
      },
      health: healthSnapshot,
    }));
    let configMode: "off" | "autonomous" = "autonomous";
    const runtime = new BrowserGatewayAutonomousMemoryRuntime({
      configStore: { read: async () => ({ mode: configMode }) },
      createProvider: () => ({
        manage,
        recall,
        health,
        activity,
        query,
        detail: vi.fn(async () => ({
          detail: null,
          health: healthSnapshot,
        })),
        manageAsUser,
        clearScope: vi.fn(async () => ({
          result: {
            clearedCount: 0,
            auditEventId: "audit-browser-clear",
          },
          health: healthSnapshot,
        })),
        exportArchive,
        importArchive,
        dispose: vi.fn(async () => undefined),
      }),
    });
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.toolMessages?.length) {
        return { text: "Memory operation complete.", toolCalls: [] };
      }
      const latestUserText = getLatestStringUserMessage(
        params.iterationMessages,
      );
      if (latestUserText === "Recall global browser memory") {
        return {
          text: "Recalling global memory.",
          toolCalls: [
            {
              id: "call-recall-global-memory",
              name: "call_native_tool",
              input: {
                name: "recall_memory",
                input: {
                  query: "concise browser answers",
                  scope: "global",
                  limit: 4,
                },
              },
            },
          ],
        };
      }
      if (latestUserText === "Recall project browser memory") {
        return {
          text: "Trying project memory.",
          toolCalls: [
            {
              id: "call-recall-project-memory",
              name: "call_native_tool",
              input: {
                name: "recall_memory",
                input: {
                  query: "project browser memory",
                  scope: "project",
                },
              },
            },
          ],
        };
      }
      return {
        text: "Storing memory.",
        toolCalls: [
          {
            id: "call-manage-memory",
            name: "manage_memory",
            input: {
              operation: "remember",
              scope: "global",
              source_evidence: "The browser user stated this preference.",
              kind: "preference",
              statement: "Use concise browser answers.",
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentAutonomousMemoryRuntime: runtime,
      memoryRuntime: {
        mode: "autonomous",
        retrievalStoreRoot: "/shared/retrieval-store",
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Remember that I prefer concise answers" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        ui: { approval: unknown | null };
        session: {
          foreground: { projectedMessages: ChatMessage[] };
        };
      };
    };

    expect(send.ok).toBe(true);
    const providerToolNames = completionParams[0]?.tools?.map(
      (tool) => tool.name,
    );
    expect(providerToolNames).toEqual(
      expect.arrayContaining(["find_native_tools", "call_native_tool"]),
    );
    expect(providerToolNames).not.toEqual(
      expect.arrayContaining([
        "manage_memory",
        "recall_memory",
        "generate_image",
        "present_images",
        "write_file",
        "apply_diff",
        "execute_command",
        "get_hover",
        "get_references",
        "codebase_search",
        "get_repo_map",
      ]),
    );
    expect(manage).toHaveBeenCalledOnce();
    expect(manage).toHaveBeenCalledWith({
      input: {
        operation: "remember",
        scope: "global",
        source_evidence: "The browser user stated this preference.",
        kind: "preference",
        statement: "Use concise browser answers.",
      },
      context: {
        sessionId: expect.any(String),
        isBackground: false,
        observedAt: expect.any(String),
      },
    });
    expect(manage.mock.calls[0]![0].context.sessionId).toBeTruthy();
    expect(body.snapshot.ui.approval).toBeNull();
    const manageReplayToolUse = completionParams
      .at(-1)
      ?.iterationMessages?.flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      )
      .find(
        (block) =>
          block.type === "tool_use" && block.id === "call-manage-memory",
      );
    expect(manageReplayToolUse).toEqual({
      type: "tool_use",
      id: "call-manage-memory",
      name: "manage_memory",
      input: {
        operation: "remember",
        scope: "global",
        source_evidence: "The browser user stated this preference.",
        kind: "preference",
        statement: "Use concise browser answers.",
      },
    });
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );
    expect(assistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "call-manage-memory",
          name: "manage_memory",
          complete: true,
        }),
      ]),
    );
    expect(JSON.stringify(assistant)).not.toContain("call_native_tool");

    const healthResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/health`,
      { headers: { Cookie: harness.cookie } },
    );
    expect(healthResponse.ok).toBe(true);
    await expect(healthResponse.json()).resolves.toEqual({
      ok: true,
      health: publicHealthSnapshot,
    });

    const activityResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/activity`,
      { headers: { Cookie: harness.cookie } },
    );
    expect(activityResponse.ok).toBe(true);
    await expect(activityResponse.json()).resolves.toMatchObject({
      ok: true,
      events: [
        {
          id: "audit-browser-memory",
          scope: { kind: "global", id: "agentlink-user" },
        },
      ],
      health: publicHealthSnapshot,
    });
    expect(activity).toHaveBeenCalledWith({ scope: "global", limit: 50 });

    const queryResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/query`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ query: "concise" }),
      },
    );
    expect(queryResponse.ok).toBe(true);
    await expect(queryResponse.json()).resolves.toEqual({
      ok: true,
      result: { records: [], total: 0 },
      health: publicHealthSnapshot,
    });

    query.mockRejectedValueOnce(
      new Error("private memory path /Users/test/autonomous-memory"),
    );
    const failedQueryResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/query`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ query: "private" }),
      },
    );
    expect(failedQueryResponse.status).toBe(409);
    const failedQueryText = await failedQueryResponse.text();
    expect(JSON.parse(failedQueryText)).toEqual({
      error: "memory_unavailable",
    });
    expect(failedQueryText).not.toContain("/Users/test/autonomous-memory");

    const invalidProjectManage = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/manage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          operation: "remember",
          scope: "project",
          source_evidence: "Browser user request.",
          kind: "preference",
          statement: "Reject project scope here.",
        }),
      },
    );
    expect(invalidProjectManage.status).toBe(400);
    expect(manage).toHaveBeenCalledTimes(1);

    const blankEvidenceManage = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/manage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          operation: "remember",
          source_evidence: "   ",
          kind: "preference",
          statement: "Reject blank source evidence.",
        }),
      },
    );
    expect(blankEvidenceManage.status).toBe(400);
    expect(manage).toHaveBeenCalledTimes(1);

    const directManageResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/manage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          operation: "remember",
          source_evidence: "Browser user invoked /remember.",
          kind: "preference",
          statement: "Use direct autonomous browser memory.",
        }),
      },
    );
    const directManageBody = (await directManageResponse.json()) as {
      ok: boolean;
      snapshot: { ui: { approval: unknown | null } };
    };
    expect(directManageResponse.ok).toBe(true);
    expect(directManageBody.ok).toBe(true);
    expect(directManageBody.snapshot.ui.approval).toBeNull();
    expect(manageAsUser).toHaveBeenCalledWith(
      {
        operation: "remember",
        scope: "global",
        source_evidence: "Browser user invoked /remember.",
        kind: "preference",
        statement: "Use direct autonomous browser memory.",
      },
      {
        observedAt: expect.any(String),
        evidence: "Browser user invoked /remember.",
      },
    );
    expect(manage).toHaveBeenCalledTimes(1);

    const undoResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/manage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          operation: "undo",
          source_evidence: "Browser user selected undo from memory activity.",
          undo_audit_event_id: "audit-browser-memory",
        }),
      },
    );
    const undoBody = (await undoResponse.json()) as {
      ok: boolean;
      snapshot: { ui: { approval: unknown | null } };
    };
    expect(undoResponse.ok).toBe(true);
    expect(undoBody.ok).toBe(true);
    expect(undoBody.snapshot.ui.approval).toBeNull();
    expect(manageAsUser).toHaveBeenNthCalledWith(
      2,
      {
        operation: "undo",
        scope: "global",
        source_evidence: "Browser user selected undo from memory activity.",
        undo_audit_event_id: "audit-browser-memory",
      },
      {
        observedAt: expect.any(String),
        evidence: "Browser user selected undo from memory activity.",
      },
    );
    expect(manage).toHaveBeenCalledTimes(1);

    const exportResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/export`,
      {
        method: "POST",
        headers: { Cookie: harness.cookie },
      },
    );
    expect(exportResponse.ok).toBe(true);
    await expect(exportResponse.json()).resolves.toMatchObject({
      ok: true,
      archive: {
        schema: "agentlink-memory",
        version: 1,
        archiveId: "archive-browser",
      },
    });
    expect(exportArchive).toHaveBeenCalledWith({ scope: "global" });

    const invalidImportResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/import`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ archive: { schema: "not-agentlink" } }),
      },
    );
    expect(invalidImportResponse.status).toBe(400);
    await expect(invalidImportResponse.json()).resolves.toEqual({
      error: "invalid_request",
    });
    expect(importArchive).not.toHaveBeenCalled();

    const archive = {
      schema: "agentlink-memory" as const,
      version: 1 as const,
      archiveId: "archive-browser",
      exportedAt: "2026-07-25T12:00:00.000Z",
      scope: { kind: "global" as const, id: "agentlink-user" },
      records: [],
      warning: "Export warning",
    };
    const importResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/import`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ archive }),
      },
    );
    expect(importResponse.ok).toBe(true);
    await expect(importResponse.json()).resolves.toMatchObject({
      ok: true,
      result: { snapshotId: "snapshot-browser" },
    });
    expect(importArchive).toHaveBeenCalledWith(archive, {
      scope: "global",
      observedAt: expect.any(String),
      evidence: "Browser user imported an autonomous-memory archive.",
    });

    const recallGlobalResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ text: "Recall global browser memory" }),
      },
    );
    const recallGlobalBody = (await recallGlobalResponse.json()) as {
      snapshot: { ui: { approval: unknown | null } };
    };
    expect(recallGlobalResponse.ok).toBe(true);
    expect(recall).toHaveBeenNthCalledWith(1, {
      input: {
        query: "concise browser answers",
        scope: "global",
        limit: 4,
      },
      context: {
        sessionId: expect.any(String),
        isBackground: false,
        observedAt: expect.any(String),
      },
    });
    expect(recallGlobalBody.snapshot.ui.approval).toBeNull();
    const recallReplayToolUse = completionParams
      .at(-1)
      ?.iterationMessages?.flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      )
      .find(
        (block) =>
          block.type === "tool_use" && block.id === "call-recall-global-memory",
      );
    expect(recallReplayToolUse).toEqual({
      type: "tool_use",
      id: "call-recall-global-memory",
      name: "call_native_tool",
      input: {
        name: "recall_memory",
        input: {
          query: "concise browser answers",
          scope: "global",
          limit: 4,
        },
      },
    });

    const recallProjectResponse = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ text: "Recall project browser memory" }),
      },
    );
    const recallProjectBody = (await recallProjectResponse.json()) as {
      snapshot: {
        ui: { approval: unknown | null };
        session: {
          foreground: { projectedMessages: ChatMessage[] };
        };
      };
    };
    expect(recallProjectResponse.ok).toBe(true);
    expect(recall).toHaveBeenCalledTimes(1);
    expect(recallProjectBody.snapshot.ui.approval).toBeNull();
    const projectRecallAssistant =
      recallProjectBody.snapshot.session.foreground.projectedMessages
        .filter((message) => message.role === "assistant")
        .at(-1);
    expect(projectRecallAssistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "call-recall-project-memory",
          name: "recall_memory",
          complete: true,
          result: expect.stringContaining(
            "Invalid input for native tool 'recall_memory'",
          ),
        }),
      ]),
    );

    configMode = "off";
    const unavailableHealth = await fetch(
      `${harness.helperBase}/api/ask-agent/autonomous-memory/health`,
      { headers: { Cookie: harness.cookie } },
    );
    await expect(unavailableHealth.json()).resolves.toMatchObject({
      ok: true,
      health: {
        status: "unavailable",
        reason: "disabled",
      },
    });
  });

  it("clears pending Ask Agent questions when set_task_status finalizes a later turn", async () => {
    let callCount = 0;
    const modelClient = makeAskAgentToolLoopClient(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          text: "Need input before continuing.",
          toolCalls: [
            {
              id: "call_question",
              name: "ask_user",
              input: {
                context: "Need a choice.",
                questions: [
                  {
                    id: "continue",
                    type: "yes_no",
                    question: "Continue?",
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "Finalizing without waiting.",
        toolCalls: [
          {
            id: "call_final",
            name: "set_task_status",
            input: {
              status: "completed",
              summary: "Final status superseded the pending question.",
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const first = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Ask first" }),
    });
    const firstBody = (await first.json()) as {
      snapshot: { ui: { question: { id: string } | null } };
    };
    expect(firstBody.snapshot.ui.question?.id).toBe("call_question");

    const second = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Finalize now" }),
    });
    const secondBody = (await second.json()) as {
      snapshot: {
        ui: { question: unknown; questionProgress: unknown };
        session: {
          foreground: {
            questionRequest: unknown;
            projectedMessages: ChatMessage[];
          };
        };
      };
    };
    const finalAssistant = [
      ...secondBody.snapshot.session.foreground.projectedMessages,
    ]
      .reverse()
      .find((message) => message.role === "assistant");

    expect(second.ok).toBe(true);
    expect(secondBody.snapshot.ui.question).toBeNull();
    expect(secondBody.snapshot.ui.questionProgress).toBeNull();
    expect(secondBody.snapshot.session.foreground.questionRequest).toBeNull();
    expect(finalAssistant?.finalMarker).toMatchObject({
      status: "completed",
      summary: "Final status superseded the pending question.",
    });
  });

  it("executes local read tools only inside explicit Ask Agent read grants", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ask-agent-read-"),
    );
    const grantedDir = path.join(tempRoot, "granted");
    const deniedDir = path.join(tempRoot, "denied");
    await fs.mkdir(grantedDir);
    await fs.mkdir(deniedDir);
    const grantedFile = path.join(grantedDir, "notes.txt");
    const settingsDir = path.join(grantedDir, ".vscode");
    const settingsFile = path.join(settingsDir, "settings.json");
    const deniedFile = path.join(deniedDir, "secret.txt");
    const symlinkEscape = path.join(grantedDir, "escape-secret.txt");
    const symlinkDirEscape = path.join(grantedDir, "escape-dir");
    await fs.writeFile(grantedFile, "alpha\nbeta target\ngamma", "utf-8");
    await fs.mkdir(settingsDir);
    await fs.writeFile(
      settingsFile,
      '{"theme":"dark","apiKey":"browser-secret"}',
      "utf-8",
    );
    await fs.writeFile(deniedFile, "do not read target", "utf-8");
    await fs.symlink(deniedFile, symlinkEscape);
    await fs.symlink(deniedDir, symlinkDirEscape);

    const toolResults: CoreModelMessage[][] = [];
    const modelClient = makeAskAgentToolLoopClient(
      async ({ iterationMessages, toolMessages }) => {
        toolResults.push([...(toolMessages ?? [])]);
        if (toolMessages?.length) {
          return { text: "Done reading.", toolCalls: [] };
        }
        const latestUserText = getLatestStringUserMessage(iterationMessages);
        if (latestUserText === "Read before grant") {
          return {
            text: "Trying denied read.",
            toolCalls: [
              {
                id: "call_denied_read",
                name: "read_file",
                input: { path: grantedFile },
              },
            ],
          };
        }
        return {
          text: "Trying granted reads.",
          toolCalls: [
            {
              id: "call_read",
              name: "read_file",
              input: { path: grantedFile, offset: 2, limit: 1 },
            },
            {
              id: "call_settings_read",
              name: "read_file",
              input: { path: settingsFile },
            },
            {
              id: "call_list",
              name: "list_files",
              input: { path: grantedDir },
            },
            {
              id: "call_search",
              name: "search_files",
              input: { path: grantedDir, regex: "target" },
            },
            {
              id: "call_denied_outside",
              name: "read_file",
              input: { path: deniedFile },
            },
            {
              id: "call_denied_symlink_file",
              name: "read_file",
              input: { path: symlinkEscape },
            },
            {
              id: "call_denied_symlink_list",
              name: "list_files",
              input: { path: symlinkDirEscape },
            },
            {
              id: "call_denied_symlink_search",
              name: "search_files",
              input: { path: symlinkDirEscape, regex: "target" },
            },
          ],
        };
      },
    );
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const denied = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Read before grant" }),
    });
    expect(denied.ok).toBe(true);
    expect(JSON.stringify(toolResults.at(-1))).toContain("path_not_granted");

    const grant = await fetch(
      `${harness.helperBase}/api/ask-agent/read-grants`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ path: grantedDir, confirm: true }),
      },
    );
    const grantBody = (await grant.json()) as {
      snapshot: { ui: { readGrants: Array<{ rootPath: string }> } };
    };
    expect(grant.ok).toBe(true);
    expect(grantBody.snapshot.ui.readGrants).toEqual([
      expect.objectContaining({ rootPath: await fs.realpath(grantedDir) }),
    ]);

    const allowed = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Read after grant" }),
    });
    expect(allowed.ok).toBe(true);
    const latestToolResults = JSON.stringify(
      toolResults.find((messages) => messages.length === 8),
    );
    expect(latestToolResults).toContain("2 | beta target");
    expect(latestToolResults).toContain("notes.txt");
    expect(latestToolResults).toContain("target");
    expect(latestToolResults).toContain("structured_secret_values");
    expect(latestToolResults).toContain("[REDACTED]");
    expect(latestToolResults).toContain("dark");
    expect(latestToolResults).not.toContain("browser-secret");
    expect(latestToolResults).toContain("path_not_granted");
    expect(latestToolResults).not.toContain("do not read");

    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("keeps Ask Agent file read grants scoped to the exact file", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ask-agent-file-grant-"),
    );
    const grantedFile = path.join(tempRoot, "allowed.txt");
    const siblingFile = path.join(tempRoot, "sibling.txt");
    await fs.writeFile(grantedFile, "allowed content", "utf-8");
    await fs.writeFile(siblingFile, "sibling content", "utf-8");

    const toolResults: CoreModelMessage[][] = [];
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      toolResults.push([...(toolMessages ?? [])]);
      if (toolMessages?.length) return { text: "Done.", toolCalls: [] };
      return {
        text: "Trying exact file grant.",
        toolCalls: [
          {
            id: "call_allowed_file",
            name: "read_file",
            input: { path: grantedFile },
          },
          {
            id: "call_denied_sibling",
            name: "read_file",
            input: { path: siblingFile },
          },
          {
            id: "call_denied_parent_list",
            name: "list_files",
            input: { path: tempRoot },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const grant = await fetch(
      `${harness.helperBase}/api/ask-agent/read-grants`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ path: grantedFile, confirm: true }),
      },
    );
    expect(grant.ok).toBe(true);

    // Without the command sandbox, folders cannot be granted for commands.
    const commands = await fetch(
      `${harness.helperBase}/api/ask-agent/read-grants`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          path: tempRoot,
          confirm: true,
          access: "commands",
        }),
      },
    );
    expect(commands.status).toBe(409);
    await expect(commands.json()).resolves.toMatchObject({
      error: "commands_unavailable",
    });

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Read exact file only" }),
    });
    expect(send.ok).toBe(true);
    const latestToolResults = JSON.stringify(
      toolResults.find((messages) => messages.length === 3),
    );
    expect(latestToolResults).toContain("allowed content");
    expect(latestToolResults).toContain("path_not_granted");
    expect(latestToolResults).not.toContain("sibling content");

    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("runs Ask Agent image generation in the helper using cached credentials", async () => {
    const originalFetch = globalThis.fetch;
    const providerRequests: Array<{ url: string; body: unknown }> = [];
    const upstreamRequests: string[] = [];
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://chatgpt.com/backend-api/codex/responses")) {
          providerRequests.push({
            url,
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          return new Response(
            `data: ${JSON.stringify({
              type: "response.image_generation_call.completed",
              result: tinyPngBase64,
              size: "1024x1024",
              output_format: "png",
            })}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return await originalFetch(input, init);
      },
    );

    const upstream = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      upstreamRequests.push(url);
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    servers.push(upstream);
    const upstreamPort = await waitForListening(upstream, 0);
    const registryDir = path.join(os.homedir(), ".agentlink");
    const registryPath = path.join(registryDir, "browser-gateways.json");
    await fs.mkdir(registryDir, { recursive: true });
    await fs.writeFile(
      registryPath,
      JSON.stringify([
        {
          instanceId: "instance-image-should-not-run",
          workspaceName: "AgentLink",
          workspacePath: "/workspace/agentlink",
          pid: process.pid,
          port: upstreamPort,
          url: `http://127.0.0.1:${upstreamPort}`,
          protocolVersion: 1,
          startedAt: new Date().toISOString(),
          authToken: "image-token",
        },
      ]),
      "utf-8",
    );

    let generationCallCount = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      if (toolMessages?.length) {
        return { text: "Image generated.", toolCalls: [] };
      }
      generationCallCount += 1;
      return {
        text: "Generating image.",
        toolCalls: [
          {
            id: `image-call-${generationCallCount}`,
            name: "call_native_tool",
            input: {
              name: "generate_image",
              input: {
                prompt:
                  generationCallCount === 1
                    ? "Create a tiny test avatar"
                    : "Polish the selected test avatar",
                count: 1,
                image_model: "gpt-image-2.5-sunburst",
                ...(generationCallCount === 2
                  ? { reference_image_ids: ["image_1"] }
                  : {}),
              },
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Generate an image" }),
    });
    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        {
          headers: { Cookie: harness.cookie },
        },
      );
      const body = (await session.json()) as {
        snapshot: { ui: { approval: { id?: string; detail?: string } | null } };
      };
      expect(body.snapshot.ui.approval?.id).toMatch(
        /^ask-agent-generate-image-/,
      );
      expect(body.snapshot.ui.approval?.detail).toContain(
        "Image model: gpt-image-2.5-sunburst",
      );
      expect(body.snapshot.ui.approval?.detail).toContain(
        "Output: Ask Agent chat display only (no files will be written)",
      );
    });

    const session = await fetch(`${harness.helperBase}/api/ask-agent/session`, {
      headers: { Cookie: harness.cookie },
    });
    const sessionBody = (await session.json()) as {
      snapshot: { ui: { approval: { id: string } | null } };
    };
    const approvalId = sessionBody.snapshot.ui.approval?.id;
    expect(approvalId).toBeTruthy();
    const approval = await fetch(
      `${harness.helperBase}/api/ask-agent/approval`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ id: approvalId, decision: "accept-session" }),
      },
    );
    expect(approval.ok).toBe(true);

    const send = await sendPromise;
    const body = (await send.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );
    expect(send.ok).toBe(true);
    expect(assistant?.content).toContain("Image generated.");

    const refinement = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Polish the selected image" }),
    });
    expect(refinement.ok).toBe(true);

    expect(providerRequests).toHaveLength(2);
    expect(providerRequests[0]?.body).toEqual(
      expect.objectContaining({
        tools: [
          {
            type: "image_generation",
            model: "gpt-image-2.5-sunburst",
          },
        ],
      }),
    );
    expect(providerRequests[1]?.body).toEqual(
      expect.objectContaining({
        tools: [
          {
            type: "image_generation",
            model: "gpt-image-2.5-sunburst",
          },
        ],
        input: [
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "input_image",
                image_url: expect.stringContaining("data:image/png;base64,"),
              }),
            ]),
          }),
        ],
      }),
    );
    expect(upstreamRequests).not.toContain(
      "/internal/ask-agent/generate-image",
    );
  });

  it("forwards Browser Image 2.5 controls, edit targets, masks, and provider MIME for API keys", async () => {
    const originalFetch = globalThis.fetch;
    const providerRequests: Array<Record<string, unknown>> = [];
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4AWMAAQAABQABNtCI3QAAAABJRU5ErkJggg==";
    const tinyWebpBase64 = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]).toString("base64");
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://api.openai.com/v1/responses")) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          providerRequests.push(body);
          const imageTool = (body.tools as Array<Record<string, unknown>>)[0];
          const outputFormat = imageTool.output_format;
          const events =
            providerRequests.length === 1
              ? [
                  {
                    type: "response.image_generation_call.completed",
                    item_id: "target",
                    output_index: 0,
                    result: tinyPngBase64,
                    output_format: "png",
                  },
                  {
                    type: "response.image_generation_call.completed",
                    item_id: "mask",
                    output_index: 1,
                    result: tinyPngBase64,
                    output_format: "png",
                  },
                ]
              : [
                  {
                    type: "response.image_generation_call.completed",
                    item_id: "edited",
                    output_index: 0,
                    result:
                      outputFormat === "webp" ? tinyWebpBase64 : tinyPngBase64,
                    output_format: outputFormat,
                  },
                ];
          return new Response(
            `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return await originalFetch(input, init);
      },
    );

    let generationCallCount = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      if (toolMessages?.length) {
        return { text: "Image generated.", toolCalls: [] };
      }
      generationCallCount += 1;
      return {
        text: "Generating image.",
        toolCalls: [
          {
            id: `advanced-image-call-${generationCallCount}`,
            name: "call_native_tool",
            input: {
              name: "generate_image",
              input:
                generationCallCount === 1
                  ? { prompt: "Create an edit target and mask", count: 2 }
                  : {
                      prompt: "Edit the selected area",
                      image_model: "gpt-image-2.5-sunburst",
                      output_size: "1024x1024",
                      quality: "xhigh",
                      background: "transparent",
                      output_format: "webp",
                      output_compression: 80,
                      action: "edit",
                      edit_image_id: "image_1",
                      mask_image_id: "image_2",
                    },
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const approvePending = async (decision: "accept" | "accept-session") => {
      let approvalId = "";
      await waitForExpectation(async () => {
        const response = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await response.json()) as {
          snapshot: {
            ui: {
              approval: {
                id?: string;
                detail?: string;
                writeChoices?: Array<{ value: string }>;
              } | null;
            };
          };
        };
        approvalId = body.snapshot.ui.approval?.id ?? "";
        expect(approvalId).toMatch(/^ask-agent-generate-image-/);
        if (generationCallCount === 2) {
          expect(body.snapshot.ui.approval?.detail).toContain(
            "Output size: 1024x1024",
          );
          expect(body.snapshot.ui.approval?.detail).toContain("Quality: xhigh");
          expect(body.snapshot.ui.approval?.detail).toContain(
            "Background: transparent",
          );
          expect(body.snapshot.ui.approval?.detail).toContain(
            "Output format: webp",
          );
          expect(body.snapshot.ui.approval?.detail).toContain(
            "Output compression: 80",
          );
          expect(body.snapshot.ui.approval?.detail).toContain("Action: edit");
          expect(body.snapshot.ui.approval?.detail).toContain(
            "Edit target: image_1",
          );
          expect(body.snapshot.ui.approval?.detail).toContain("Mask: image_2");
          expect(
            body.snapshot.ui.approval?.writeChoices?.map(({ value }) => value),
          ).toEqual(["accept", "accept-session", "reject"]);
        }
      });
      const response = await fetch(
        `${harness.helperBase}/api/ask-agent/approval`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify({ id: approvalId, decision }),
        },
      );
      expect(response.ok).toBe(true);
    };

    const initialSend = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Create source images" }),
    });
    await approvePending("accept-session");
    expect((await initialSend).ok).toBe(true);

    const editSend = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Edit the image" }),
    });
    await approvePending("accept");
    const editResponse = await editSend;
    const editBody = (await editResponse.json()) as {
      snapshot: {
        session: {
          foreground: {
            projectedMessages: ChatMessage[];
          };
        };
      };
    };

    expect(editResponse.ok).toBe(true);
    expect(providerRequests).toHaveLength(2);
    expect(providerRequests[1]).toMatchObject({
      tools: [
        {
          type: "image_generation",
          model: "gpt-image-2.5-sunburst",
          size: "1024x1024",
          quality: "xhigh",
          background: "transparent",
          output_format: "webp",
          output_compression: 80,
          action: "edit",
          input_image_mask: {
            image_url: expect.stringContaining("data:image/png;base64,"),
          },
        },
      ],
      input: [
        expect.objectContaining({
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "input_image",
              image_url: expect.stringContaining("data:image/png;base64,"),
            }),
          ]),
        }),
      ],
    });
    const imageToolBlock =
      editBody.snapshot.session.foreground.projectedMessages
        .flatMap((message) => message.blocks ?? [])
        .find(
          (block) =>
            block.type === "tool_call" && block.id === "advanced-image-call-2",
        );
    expect(imageToolBlock).toMatchObject({
      resultImages: [{ mimeType: "image/webp", data: tinyWebpBase64 }],
    });
  });

  it("rejects OAuth Image 2.5 controls before browser approval or provider execution", async () => {
    const originalFetch = globalThis.fetch;
    const providerRequests: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://chatgpt.com/backend-api/codex/responses")) {
        providerRequests.push(url);
        throw new Error("provider should not execute");
      }
      return await originalFetch(input, init);
    });
    const toolResults: CoreModelMessage[][] = [];
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      toolResults.push([...(toolMessages ?? [])]);
      return toolMessages?.length
        ? { text: "Advanced options are unavailable on OAuth.", toolCalls: [] }
        : {
            text: "Generating image.",
            toolCalls: [
              {
                id: "oauth-advanced-image",
                name: "call_native_tool",
                input: {
                  name: "generate_image",
                  input: { prompt: "Create an image", input_fidelity: "high" },
                },
              },
            ],
          };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Use Image 2.5 input fidelity" }),
    });
    const body = (await send.json()) as {
      snapshot: { ui: { approval: unknown } };
    };

    expect(send.ok).toBe(true);
    expect(body.snapshot.ui.approval).toBeNull();
    expect(providerRequests).toEqual([]);
    expect(JSON.stringify(toolResults)).toContain(
      "input_fidelity is not supported by the GPT-Image 2.5 or 2.6 models",
    );
  });

  it("omits unsupported native web tools for authenticated OpenAI-compatible models", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      return { text: "Kimi answered without native web.", toolCalls: [] };
    });
    const providerId = "openai-compatible:openrouter-main";
    const modelId = "openrouter-moonshotai-kimi-k3";
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
      providerId,
      model: {
        id: modelId,
        displayName: "Kimi K3",
        providerId,
        providerDisplayName: "OpenRouter",
        supportsToolUse: true,
        supportsImages: true,
        contextWindow: 32_768,
        maxOutputTokens: 4_096,
        authenticated: true,
      },
      openAiCompatibleRuntimeProfiles: {
        [providerId]: {
          providerId,
          baseUrl: "https://openrouter.ai/api/v1",
          profile: "openrouter",
          headers: {},
          timeoutMs: 30_000,
          authRequired: true,
          models: {
            [modelId]: {
              id: modelId,
              model: "moonshotai/kimi-k3",
              capabilities: {
                supportsThinking: false,
                supportsCaching: false,
                supportsImages: true,
                supportsToolUse: true,
                contextWindow: 32_768,
                maxOutputTokens: 4_096,
              },
            },
          },
        },
      },
      cachedWebPolicy: {
        settings: {
          searchBackend: "native",
          fetchBackend: "native",
          nativeSearchMode: "cached",
          allowedDomains: [],
          blockedDomains: [],
          maxSearchUsesPerTurn: 5,
          maxFetchUsesPerTurn: 3,
          maxFetchContentTokens: 25_000,
          maxReplayBytesPerTurn: 5_242_880,
        },
        sourceInstanceId: "offline-window",
        sourceRevision: "offline-revision",
        updatedAt: Date.now(),
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({
      helperBase: harness.helperBase,
      discovery,
      grantCredential: false,
      ownerId: "vscode-owner-later",
      ownerGenerationId: "vscode-generation-later",
      instanceId: "vscode-instance-later",
      model: {
        id: "gpt-5.6-sol",
        displayName: "GPT-5.6 Sol",
        providerId: "openai-codex",
        contextWindow: 1_050_000,
        authenticated: true,
      },
    });

    const models = await fetch(
      `${harness.helperBase}/api/ask-agent/models?instanceId=vscode-instance-1`,
      { headers: { Cookie: harness.cookie } },
    );
    await expect(models.json()).resolves.toMatchObject({
      publishedByOwnerId: "vscode-owner",
      models: [expect.objectContaining({ id: modelId, provider: providerId })],
    });
    const selectModel = await fetch(
      `${harness.helperBase}/api/ask-agent/model`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          model: modelId,
          instanceId: "vscode-instance-1",
        }),
      },
    );
    expect(selectModel.ok).toBe(true);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({
        text: "Answer without web",
        instanceId: "vscode-instance-1",
      }),
    });
    const body = await send.text();

    expect(send.ok).toBe(true);
    expect(body).toContain("Kimi answered without native web.");
    expect(completionParams).toHaveLength(1);
    expect(completionParams[0]?.model).toBe(modelId);
    expect(completionParams[0]?.providerId).toBe(providerId);
    expect(completionParams[0]?.openAiCompatibleRuntimeProfile).toMatchObject({
      providerId,
      baseUrl: "https://openrouter.ai/api/v1",
    });
    expect(completionParams[0]?.hostedTools).toBeUndefined();
    const toolNames =
      completionParams[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(toolNames).not.toContain("web_search");
    expect(toolNames).not.toContain("web_fetch");
    expect(toolNames).toContain("set_task_status");

    const unknownOwnerSend = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          text: "Do not route this",
          instanceId: "missing-instance",
        }),
      },
    );
    expect(unknownOwnerSend.status).toBe(409);
    await expect(unknownOwnerSend.json()).resolves.toEqual({
      error: "credential_missing",
    });
    expect(completionParams).toHaveLength(1);

    const internalHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${discovery.clientSharedSecret}`,
    };
    const rotatedOwner = await fetch(
      `${harness.helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          ownerId: "vscode-owner",
          ownerKind: "vscode",
          displayName: "VS Code Test Owner",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-test",
            displayName: "Workspace Test",
          },
          ownerGenerationId: "vscode-generation-2",
          instanceId: "vscode-instance-1",
        }),
      },
    );
    expect(rotatedOwner.ok).toBe(true);

    const staleGenerationSend = await fetch(
      `${harness.helperBase}/api/ask-agent/send`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({
          text: "Do not use stale credentials",
          instanceId: "vscode-instance-1",
        }),
      },
    );
    expect(staleGenerationSend.status).toBe(409);
    await expect(staleGenerationSend.json()).resolves.toEqual({
      error: "credential_missing",
    });
    expect(completionParams).toHaveLength(1);
  });

  it.each(
    (["vscode", "desktop"] as const).flatMap((ownerKind) =>
      [
        { configured: "reasoning", expected: "reasoning" },
        { configured: "compatibility", expected: "compatibility" },
        { configured: undefined, expected: "compatibility" },
        {
          configured: "reasoning",
          expected: "reasoning",
          legacyAutomatic: true,
        },
        {
          configured: undefined,
          expected: "compatibility",
          legacyAutomatic: true,
          legacyEvaluated: true,
        },
        {
          configured: "reasoning",
          expected: "compatibility",
          override: "compatibility",
          revision: "prompt-profile-policy-v1",
        },
        {
          configured: "compatibility",
          expected: "reasoning",
          override: "reasoning",
          revision: PROMPT_PROFILE_POLICY_REVISION,
        },
      ].map((scenario) => ({ ownerKind, ...scenario })),
    ),
  )(
    "composes $ownerKind JSON prompt profile $configured as $expected (override $override, legacy $legacyAutomatic)",
    async ({
      ownerKind,
      configured,
      expected,
      override,
      revision,
      legacyAutomatic,
      legacyEvaluated,
    }) => {
      const outgoingBodies: Record<string, unknown>[] = [];
      const modelClient = new BrowserGatewayAskAgentModelClient({
        sessionId: "profile-composition",
        webFetch: async (_input, init) => {
          outgoingBodies.push(JSON.parse(String(init?.body)));
          return new Response(
            'data: {"choices":[{"index":0,"delta":{"content":"Profile applied."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
      const modelId = "opaque-local-model";
      const normalized = normalizeOpenAiCompatibleConnections(
        JSON.parse(
          JSON.stringify([
            {
              id: "profile-test",
              displayName: "Profile Test",
              baseUrl: "https://models.example/v1",
              profile: "generic",
              authKey: "profile-test-key",
              models: [
                {
                  id: modelId,
                  model: "opaque-wire-model",
                  displayName: "Configured Model",
                  modelFamily: "anthropic",
                  promptProfile: configured,
                  supportsToolUse: true,
                  contextWindow: 32_768,
                  maxOutputTokens: 4_096,
                },
              ],
            },
          ]),
        ),
      );
      expect(normalized.issues).toEqual([]);
      const connection = normalized.connections[0]!;
      const providerId = connection.providerId;
      const evidence =
        override || legacyAutomatic
          ? {
              [modelId]: {
                profile:
                  override ?? (legacyEvaluated ? "reasoning" : "compatibility"),
                source: override
                  ? "exact-model-override"
                  : legacyEvaluated
                    ? "evaluated-model"
                    : "compatibility-default",
                policyRevision: revision ?? "prompt-profile-policy-v1",
                modelId,
                providerId,
              },
            }
          : undefined;
      const harness = await makeAskAgentToolLoopTestHarness({
        ownerKind,
        modelClient,
        providerId,
        credentialMethod: "apiKey",
        model: {
          id: modelId,
          displayName: "Configured Model",
          providerId,
          contextWindow: 32_768,
          authenticated: true,
        },
        openAiCompatibleRuntimeProfiles: {
          [providerId]: connection.runtimeProfile,
        },
        promptProfileResolutions: evidence,
      });
      helper = harness.helper;
      servers.push(harness.helperServer);
      if (override) {
        const discovery = JSON.parse(
          await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
        ) as { clientSharedSecret: string; helperGenerationId: string };
        for (const rejection of [
          {
            changedEvidence: { policyRevision: "prompt-profile-policy-v999" },
            version: true,
          },
          { changedEvidence: { source: "future-source" }, version: true },
          { duplicateModel: true, version: false },
          { invalidConfiguredProfile: true, version: false },
        ]) {
          const rejectedPublication = await fetch(
            `${harness.helperBase}/internal/model-catalog`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${discovery.clientSharedSecret}`,
              },
              body: JSON.stringify({
                publishedByOwnerId: "vscode-owner",
                publishedByOwnerGenerationId: "vscode-generation-1",
                helperGenerationId: discovery.helperGenerationId,
                models: Array.from(
                  { length: rejection.duplicateModel ? 2 : 1 },
                  () => ({
                    id: modelId,
                    displayName: "Replacement",
                    providerId,
                    contextWindow: 32_768,
                    authenticated: true,
                  }),
                ),
                openAiCompatibleRuntimeProfiles: {
                  [providerId]: {
                    ...connection.runtimeProfile,
                    ...(rejection.invalidConfiguredProfile
                      ? {
                          models: {
                            [modelId]: {
                              ...connection.runtimeProfile.models[modelId],
                              promptProfile: "auto",
                            },
                          },
                        }
                      : {}),
                  },
                },
                promptProfileResolutions: {
                  [modelId]: {
                    ...evidence?.[modelId],
                    ...rejection.changedEvidence,
                  },
                },
              }),
            },
          );
          expect(rejectedPublication.status).toBe(
            rejection.version ? 409 : 400,
          );
          await expect(rejectedPublication.json()).resolves.toMatchObject({
            error: rejection.version
              ? "prompt_profile_version_mismatch"
              : "invalid_request",
          });
        }
      }
      const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          text: "Use the configured profile",
          instanceId: "vscode-instance-1",
        }),
      });
      expect(send.ok).toBe(true);
      expect(await send.text()).toContain("Profile applied.");
      expect(outgoingBodies).toHaveLength(1);
      const body = outgoingBodies[0] as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe("opaque-wire-model");
      const instructions = body.messages.find(
        (message) => message.role === "system",
      )?.content;
      expect(instructions).toContain("You are AgentLink Ask Agent");
      expect(instructions).toContain(
        "You cannot edit files, run shell commands",
      );
      if (expected === "reasoning") {
        expect(instructions).toContain("Local file access is read-only");
        expect(instructions).not.toContain("Conversation memory, when present");
      } else {
        expect(instructions).toContain("Conversation memory, when present");
      }
      expect(body).not.toHaveProperty("promptProfile");
      const context = (
        harness.helper as unknown as {
          getAskAgentModelExecutionContext(): { promptProfile: unknown } | null;
        }
      ).getAskAgentModelExecutionContext();
      expect(context?.promptProfile).toMatchObject({
        profile: expected,
        source: override
          ? "exact-model-override"
          : configured
            ? "configured-model"
            : "compatibility-default",
        policyRevision: PROMPT_PROFILE_POLICY_REVISION,
        modelId,
        providerId,
      });
    },
  );

  it.each(
    ["codex", "openai-codex"].flatMap((providerId) =>
      [
        undefined,
        "prompt-profile-policy-v1",
        PROMPT_PROFILE_POLICY_REVISION,
      ].flatMap((revision) =>
        ["gpt-6.1-sol", "gpt-5.4-pro"].map((modelId) => ({
          providerId,
          revision,
          modelId,
        })),
      ),
    ),
  )(
    "composes automatic Codex alias $providerId for $modelId without a manual override (revision $revision)",
    async ({ providerId, revision, modelId }) => {
      const bodies: Record<string, unknown>[] = [];
      const modelClient = new BrowserGatewayAskAgentModelClient({
        sessionId: "codex-profile-composition",
        createClient: () =>
          ({
            responses: {
              create: async (body: Record<string, unknown>) => {
                bodies.push(body);
                return (async function* () {
                  yield {
                    type: "response.output_text.delta",
                    delta: "Automatic profile applied.",
                  };
                })();
              },
            },
          }) as never,
      });
      const harness = await makeAskAgentToolLoopTestHarness({
        modelClient,
        providerId,
        credentialMethod: "oauth",
        model: {
          id: modelId,
          displayName: "Sol",
          providerId,
          contextWindow: 100_000,
          authenticated: true,
        },
        // Automatic evidence is recomputed locally, including old owner defaults.
        promptProfileResolutions: revision
          ? {
              [modelId]: {
                modelId,
                providerId: "openai-codex",
                profile:
                  revision === PROMPT_PROFILE_POLICY_REVISION
                    ? "reasoning"
                    : "compatibility",
                source:
                  revision === PROMPT_PROFILE_POLICY_REVISION
                    ? "automatic-model"
                    : "compatibility-default",
                policyRevision: revision,
              },
            }
          : undefined,
      });
      helper = harness.helper;
      servers.push(harness.helperServer);
      const response = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          text: "Use automatic selection",
          instanceId: "vscode-instance-1",
        }),
      });
      expect(response.ok).toBe(true);
      expect(await response.text()).toContain("Automatic profile applied.");
      expect(bodies).toHaveLength(1);
      expect(bodies[0]?.model).toBe(
        modelId === "gpt-5.4-pro" ? CODEX_DEFAULT_MODEL : modelId,
      );
      const input = bodies[0]?.input as Array<{
        role?: string;
        content?: Array<{ text?: string }>;
      }>;
      const instructions =
        bodies[0]?.instructions ??
        input.find((item) => item.role === "developer" && item.content)
          ?.content?.[0]?.text;
      expect(instructions).toContain("Local file access is read-only");
      expect(instructions).not.toContain("Conversation memory, when present");
      const context = (
        harness.helper as unknown as {
          getAskAgentModelExecutionContext(): { promptProfile: unknown } | null;
        }
      ).getAskAgentModelExecutionContext();
      expect(context?.promptProfile).toMatchObject({
        profile: modelId === "gpt-5.4-pro" ? "compatibility" : "reasoning",
        source:
          modelId === "gpt-5.4-pro"
            ? "compatibility-default"
            : "automatic-model",
        policyRevision: PROMPT_PROFILE_POLICY_REVISION,
        providerId: "openai-codex",
        modelId,
      });
    },
  );

  it("switches from an owner-pinned custom model to Codex credentials from another connected owner", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const codexBodies: Record<string, unknown>[] = [];
    const actualClient = new BrowserGatewayAskAgentModelClient({
      sessionId: "owner-isolation",
      webFetch: async () =>
        new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"Kimi answered."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
      createClient: () =>
        ({
          responses: {
            create: async (body: Record<string, unknown>) => {
              codexBodies.push(body);
              return (async function* () {
                yield {
                  type: "response.output_text.delta",
                  delta: "Sol answered.",
                };
              })();
            },
          },
        }) as never,
    });
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      return actualClient.completeWithToolCalls(params);
    });
    const customProviderId = "openai-compatible:openrouter-main";
    const customModelId = "openrouter-moonshotai-kimi-k3";
    const codexModelId = "gpt-5.6-sol";
    const codexModel = {
      id: codexModelId,
      displayName: "GPT-5.6 Sol",
      providerId: "codex",
      contextWindow: 1_050_000,
      authenticated: true,
    };
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
      providerId: customProviderId,
      models: [
        {
          id: customModelId,
          displayName: "Kimi K3",
          providerId: customProviderId,
          providerDisplayName: "OpenRouter",
          supportsToolUse: true,
          contextWindow: 32_768,
          maxOutputTokens: 4_096,
          authenticated: true,
        },
        codexModel,
      ],
      promptProfileResolutions: {
        [codexModelId]: {
          profile: "compatibility",
          source: "exact-model-override",
          policyRevision: "prompt-profile-policy-v1",
          providerId: "openai-codex",
          modelId: codexModelId,
        },
      },
      openAiCompatibleRuntimeProfiles: {
        [customProviderId]: {
          providerId: customProviderId,
          baseUrl: "https://openrouter.ai/api/v1",
          profile: "openrouter",
          headers: {},
          timeoutMs: 30_000,
          authRequired: true,
          models: {
            [customModelId]: {
              id: customModelId,
              model: "moonshotai/kimi-k3",
              capabilities: {
                supportsThinking: false,
                supportsCaching: false,
                supportsImages: false,
                supportsToolUse: true,
                contextWindow: 32_768,
                maxOutputTokens: 4_096,
              },
            },
          },
        },
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    await provisionAskAgentModelForTest({
      helperBase: harness.helperBase,
      discovery,
      credentialBearerToken: "codex-owner-token",
      ownerId: "codex-owner",
      ownerGenerationId: "codex-generation-1",
      instanceId: "codex-instance",
      providerId: "openai-codex",
      model: codexModel,
      promptProfileResolutions: {
        [codexModelId]: {
          profile: "reasoning",
          source: "exact-model-override",
          policyRevision: "prompt-profile-policy-v1",
          providerId: "openai-codex",
          modelId: codexModelId,
        },
      },
    });

    const selectModel = async (model: string) =>
      fetch(`${harness.helperBase}/api/ask-agent/model`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ model, instanceId: "vscode-instance-1" }),
      });
    const send = async (text: string) =>
      fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ text, instanceId: "vscode-instance-1" }),
      });

    expect((await selectModel(customModelId)).ok).toBe(true);
    expect((await send("Use Kimi")).ok).toBe(true);
    expect(completionParams[0]).toMatchObject({
      model: customModelId,
      providerId: customProviderId,
      promptProfile: "compatibility",
      credential: {
        bearerToken: "test-token",
        grantedByOwnerId: "vscode-owner",
      },
    });

    expect((await selectModel(codexModelId)).ok).toBe(true);
    const solSend = await send("Switch to Sol immediately");
    expect(solSend.ok).toBe(true);
    expect(completionParams[1]).toMatchObject({
      model: codexModelId,
      providerId: "openai-codex",
      promptProfile: "compatibility",
      credential: {
        bearerToken: "codex-owner-token",
        grantedByOwnerId: "codex-owner",
      },
    });
    expect(codexBodies).toHaveLength(1);
    expect(codexBodies[0]?.instructions).toContain(
      "Conversation memory, when present",
    );
    expect(codexBodies[0]?.instructions).not.toContain(
      "Local file access is read-only",
    );
    await expect(harness.preferencesStore.read()).resolves.toMatchObject({
      model: codexModelId,
      modelOwnerId: "vscode-owner",
    });

    const rotatedOwner = await fetch(
      `${harness.helperBase}/internal/core-owners/register`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${discovery.clientSharedSecret}`,
        },
        body: JSON.stringify({
          ownerId: "codex-owner",
          ownerKind: "vscode",
          displayName: "VS Code Codex Owner",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-test",
            displayName: "Workspace Test",
          },
          ownerGenerationId: "codex-generation-2",
          instanceId: "codex-instance",
          processId: process.pid,
        }),
      },
    );
    expect(rotatedOwner.ok).toBe(true);
    const staleCredentialSend = await send(
      "Do not use stale Codex credentials",
    );
    expect(staleCredentialSend.status).toBe(409);
    await expect(staleCredentialSend.json()).resolves.toEqual({
      error: "credential_missing",
    });
    expect(completionParams).toHaveLength(2);
  });

  it("uses cached provider policy for API-key hosted search without a VS Code instance", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      return { text: "Hosted search available.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
      cachedWebPolicy: {
        settings: {
          searchBackend: "native",
          fetchBackend: "native",
          nativeSearchMode: "cached",
          allowedDomains: [],
          blockedDomains: [],
          maxSearchUsesPerTurn: 5,
          maxFetchUsesPerTurn: 3,
          maxFetchContentTokens: 25000,
          maxReplayBytesPerTurn: 5242880,
        },
        sourceInstanceId: "offline-window",
        sourceRevision: "offline-revision",
        updatedAt: Date.now(),
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Search the web" }),
    });

    expect(send.ok).toBe(true);
    expect(completionParams).toHaveLength(1);
    expect(completionParams[0]?.hostedTools).toBeUndefined();
    expect(completionParams[0]?.tools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["web_search", "web_fetch"]),
    );
    expect(
      completionParams[0]?.tools?.find((tool) => tool.name === "web_search")
        ?.description,
    ).toContain(
      "Prefer this native tool over general-purpose MCP web-search tools",
    );
  });

  it("lends a Codex OAuth credential to native web for a provider without hosted web", async () => {
    const customProviderId = "openai-compatible:openrouter-main";
    const customModelId = "openrouter-moonshotai-kimi-k3";
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const executeNativeWebTool = vi.fn(async () => ({
      backend: "provider" as const,
      provider: "codex",
      operation: "search" as const,
      input: { query: "AgentLink" },
      activities: [],
      content: "Lent search result.",
      citations: [],
    }));
    const searchImages = vi.fn(async () => ({
      status: "ok" as const,
      provider: "codex" as const,
      query: "cassowary",
      images: [
        {
          image_url: "https://example.com/lent-image.jpg",
          source_url: "https://example.com/page",
        },
      ],
      next_step: "Show it.",
    }));
    const modelClient = {
      ...makeAskAgentToolLoopClient(async (params) => {
        completionParams.push(params);
        if (params.toolMessages?.length) {
          const results = JSON.stringify(params.toolMessages);
          expect(results).toContain("Lent search result.");
          expect(results).toContain("https://example.com/lent-image.jpg");
          return { text: "Done.", toolCalls: [] };
        }
        expect(params.tools?.map((tool) => tool.name)).toEqual(
          expect.arrayContaining(["web_search", "web_fetch"]),
        );
        return {
          text: "Searching.",
          toolCalls: [
            {
              id: "lent-search-1",
              name: "web_search",
              input: { query: "AgentLink" },
            },
            {
              id: "lent-images-1",
              name: "call_native_tool",
              input: {
                name: "search_images",
                input: { query: "cassowary", max_results: 3 },
              },
            },
          ],
        };
      }),
      executeNativeWebTool,
      searchImages,
    };
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
      providerId: customProviderId,
      model: {
        id: customModelId,
        displayName: "Kimi K3",
        providerId: customProviderId,
        providerDisplayName: "OpenRouter",
        supportsToolUse: true,
        contextWindow: 32_768,
        maxOutputTokens: 4_096,
        authenticated: true,
      },
      openAiCompatibleRuntimeProfiles: {
        [customProviderId]: {
          providerId: customProviderId,
          baseUrl: "https://openrouter.ai/api/v1",
          profile: "openrouter",
          headers: {},
          timeoutMs: 30_000,
          authRequired: true,
          models: {
            [customModelId]: {
              id: customModelId,
              model: "moonshotai/kimi-k3",
              capabilities: {
                supportsThinking: false,
                supportsCaching: false,
                supportsImages: false,
                supportsToolUse: true,
                contextWindow: 32_768,
                maxOutputTokens: 4_096,
              },
            },
          },
        },
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    ) as { clientSharedSecret: string; helperGenerationId: string };
    const codexGrant = await fetch(
      `${harness.helperBase}/internal/model-auth/credentials`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${discovery.clientSharedSecret}`,
        },
        body: JSON.stringify({
          providerId: "openai-codex",
          method: "oauth",
          bearerToken: "lent-codex-token",
          grantedByOwnerId: "vscode-owner",
          grantedByOwnerGenerationId: "vscode-generation-1",
          modelScopes: ["chat"],
          helperGenerationId: discovery.helperGenerationId,
          ttlMs: 60_000,
        }),
      },
    );
    expect(codexGrant.ok).toBe(true);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Search the web" }),
    });

    expect(send.ok).toBe(true);
    expect(completionParams).toHaveLength(2);
    expect(completionParams[0]?.hostedTools).toBeUndefined();
    expect(executeNativeWebTool).toHaveBeenCalledWith(
      expect.objectContaining({
        model: CODEX_DEFAULT_MODEL,
        kind: "search",
        credential: expect.objectContaining({
          providerId: "openai-codex",
          method: "oauth",
          bearerToken: "lent-codex-token",
        }),
      }),
    );
    expect(searchImages).toHaveBeenCalledWith(
      expect.objectContaining({
        model: CODEX_DEFAULT_MODEL,
        input: { query: "cassowary", max_results: 3 },
        credential: expect.objectContaining({
          bearerToken: "lent-codex-token",
        }),
      }),
    );
  });

  it("executes native web search as an ordinary tool call while keeping provider replay private", async () => {
    const primaryRequests: string[] = [];
    const fallbackRequests: string[] = [];
    const primary = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url !== "/health" && url !== "/api/instance-status") {
        primaryRequests.push(url);
      }
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      if (url === "/internal/ask-agent/web-policy") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            settings: {
              searchBackend: "native",
              fetchBackend: "disabled",
              allowedDomains: [],
              blockedDomains: [],
              maxSearchUsesPerTurn: 5,
              maxFetchUsesPerTurn: 3,
              maxFetchContentTokens: 25000,
              maxReplayBytesPerTurn: 5242880,
            },
            revision: "native-search-policy-1",
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-tools") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, tools: [] }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", url }));
    });
    const fallback = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url !== "/health" && url !== "/api/instance-status") {
        fallbackRequests.push(url);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        url === "/health"
          ? JSON.stringify({ status: "ok" })
          : JSON.stringify({ kind: "idle", label: "Idle" }),
      );
    });
    servers.push(primary, fallback);
    const primaryPort = await waitForListening(primary, 0);
    const fallbackPort = await waitForListening(fallback, 0);
    const registryPath = path.join(
      os.homedir(),
      ".agentlink",
      "browser-gateways.json",
    );
    await fs.mkdir(path.dirname(registryPath), { recursive: true });
    const primaryRecord = {
      instanceId: "instance-native-search-primary",
      workspaceName: "Native Search Primary",
      workspacePath: "/workspace/native-search-primary",
      pid: process.pid,
      port: primaryPort,
      url: `http://127.0.0.1:${primaryPort}`,
      protocolVersion: 1,
      startedAt: new Date().toISOString(),
      authToken: "native-search-primary-token",
    };
    const fallbackRecord = {
      instanceId: "instance-native-search-fallback",
      workspaceName: "Native Search Fallback",
      workspacePath: "/workspace/native-search-fallback",
      pid: process.pid,
      port: fallbackPort,
      url: `http://127.0.0.1:${fallbackPort}`,
      protocolVersion: 1,
      startedAt: new Date().toISOString(),
      authToken: "native-search-fallback-token",
    };
    await fs.writeFile(registryPath, JSON.stringify([primaryRecord]), "utf-8");

    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    let releaseDelegatedSearch: (() => void) | undefined;
    const delegatedSearchHold = new Promise<void>((resolve) => {
      releaseDelegatedSearch = resolve;
    });
    const privateReplayMessage: CoreModelMessage = {
      role: "assistant",
      content: [
        {
          type: "web_activity",
          activity: {
            id: "hosted-search-1",
            kind: "search",
            status: "completed",
            backend: "provider",
            query: "AgentLink replay",
          },
        },
      ],
      providerReplay: {
        providerId: "anthropic",
        codecVersion: 1,
        payload: {
          content: [
            { type: "encrypted", encrypted_content: "PRIVATE_REPLAY_SENTINEL" },
          ],
        },
        serializedBytes: 96,
      },
    };
    let hostedCallCount = 0;
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.hostedTools?.length) {
        hostedCallCount += 1;
        expect(params.tools).toEqual([]);
        expect(params.hostedTools).toEqual([
          expect.objectContaining({ type: "web_search" }),
        ]);
        if (hostedCallCount === 1) {
          params.onWebActivity?.({
            id: "hosted-search-1",
            kind: "search",
            status: "started",
            backend: "provider",
            query: "AgentLink replay",
          });
          await delegatedSearchHold;
          await fs.writeFile(
            registryPath,
            JSON.stringify([fallbackRecord]),
            "utf-8",
          );
          return {
            text: "",
            toolCalls: [],
            assistantMessage: privateReplayMessage,
            stopReason: "pause_turn",
            usage: {
              inputTokens: 5,
              outputTokens: 1,
              serverToolUsage: { webSearchRequests: 1 },
            },
          };
        }
        expect(params.iterationMessages).toEqual([
          expect.objectContaining({ role: "user" }),
          privateReplayMessage,
        ]);
        params.onWebActivity?.({
          id: "hosted-search-1",
          kind: "search",
          status: "completed",
          backend: "provider",
          query: "AgentLink replay",
        });
        params.onWebCitations?.([
          {
            url: "https://example.com/agentlink",
            title: "AgentLink source",
            citedText: "AgentLink replay",
            startIndex: 0,
            endIndex: 16,
          },
        ]);
        return {
          text: "AgentLink search result.",
          toolCalls: [],
          assistantMessage: {
            role: "assistant",
            content: [{ type: "text", text: "AgentLink search result." }],
          },
          stopReason: "end_turn",
          usage: {
            inputTokens: 12,
            outputTokens: 4,
            serverToolUsage: { webSearchRequests: 1 },
          },
        };
      }
      if (params.toolMessages?.length) {
        const toolResults = JSON.stringify(params.toolMessages);
        expect(toolResults).toContain("AgentLink search result.");
        expect(toolResults).toContain("hosted-search-1");
        expect(toolResults).toContain("https://example.com/agentlink");
        expect(toolResults).not.toContain("PRIVATE_REPLAY_SENTINEL");
        params.onDelta?.("Final hosted answer.");
        return {
          text: "Final hosted answer.",
          toolCalls: [],
          assistantMessage: {
            role: "assistant",
            content: [{ type: "text", text: "Final hosted answer." }],
          },
          stopReason: "end_turn",
        };
      }
      expect(params.hostedTools).toBeUndefined();
      expect(params.tools?.map((tool) => tool.name)).toContain("web_search");
      return {
        text: "Searching.",
        toolCalls: [
          {
            id: "native-search-1",
            name: "web_search",
            input: { query: "AgentLink replay" },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "apiKey",
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Search and continue" }),
    });
    await waitForExpectation(() => {
      expect(completionParams).toHaveLength(2);
    });
    const midSearchSse = await fetch(
      `${harness.helperBase}/api/ask-agent/events`,
      {
        headers: { Accept: "text/event-stream", Cookie: harness.cookie },
      },
    );
    const midSearchReader = midSearchSse.body?.getReader();
    expect(midSearchReader).toBeTruthy();
    const midSearchEvent = await midSearchReader!.read();
    const midSearchText = Buffer.from(
      midSearchEvent.value ?? new Uint8Array(),
    ).toString("utf-8");
    expect(midSearchText).toContain("event: snapshot");
    expect(midSearchText).toContain("native-search-1");
    expect(midSearchText).toContain("web_search");
    expect(midSearchText).toContain("AgentLink replay");
    expect(midSearchText).not.toContain("hosted-search-1");
    expect(midSearchText).not.toContain("PRIVATE_REPLAY_SENTINEL");
    await midSearchReader!.cancel();

    releaseDelegatedSearch?.();
    const send = await sendPromise;
    const sendText = await send.text();
    expect(send.ok).toBe(true);
    expect(completionParams).toHaveLength(4);
    expect(completionParams[0]?.hostedTools).toBeUndefined();
    expect(completionParams[1]?.hostedTools).toEqual([
      expect.objectContaining({ type: "web_search" }),
    ]);
    expect(completionParams[2]?.hostedTools).toEqual([
      expect.objectContaining({ type: "web_search" }),
    ]);
    expect(completionParams[3]?.hostedTools).toBeUndefined();
    expect([...primaryRequests].sort()).toEqual([
      "/internal/ask-agent/mcp-tools",
      "/internal/ask-agent/web-policy",
      "/internal/ask-agent/web-policy",
      "/internal/ask-agent/web-policy",
    ]);
    expect(fallbackRequests).toEqual([]);
    expect(sendText).toContain("Final hosted answer.");
    expect(sendText).toContain("native-search-1");
    expect(sendText).toContain("web_search");
    expect(sendText).toContain("AgentLink search result.");
    expect(sendText).toContain("hosted-search-1");
    expect(sendText).toContain("https://example.com/agentlink");
    const sendPayload = JSON.parse(sendText) as {
      snapshot?: {
        session?: {
          foreground?: {
            projectedMessages?: Array<{
              blocks?: Array<{ type: string; name?: string; result?: string }>;
            }>;
          };
        };
      };
    };
    const webSearchResult =
      sendPayload.snapshot?.session?.foreground?.projectedMessages
        ?.flatMap((message) => message.blocks ?? [])
        .find(
          (block) => block.type === "tool_call" && block.name === "web_search",
        )?.result;
    expect(JSON.parse(webSearchResult ?? "{}")).toMatchObject({
      usage: {
        inputTokens: 17,
        outputTokens: 5,
        serverToolUsage: { webSearchRequests: 2 },
      },
    });
    expect(sendText).not.toContain("privateModelHistory");
    expect(sendText).not.toContain("providerReplay");
    expect(sendText).not.toContain("PRIVATE_REPLAY_SENTINEL");

    const session = await fetch(`${harness.helperBase}/api/ask-agent/session`, {
      headers: { Cookie: harness.cookie },
    });
    const sessionText = await session.text();
    expect(sessionText).toContain("native-search-1");
    expect(sessionText).toContain("web_search");
    expect(sessionText).toContain("AgentLink search result.");
    expect(sessionText).not.toContain("PRIVATE_REPLAY_SENTINEL");
    expect(sessionText).not.toContain("providerReplay");

    const privateHistory = await fs.readFile(
      harness.askAgentHistoryPath,
      "utf-8",
    );
    expect(privateHistory).not.toContain("PRIVATE_REPLAY_SENTINEL");
    expect(privateHistory).not.toContain("providerReplay");
  });

  it("advertises provider web search to Codex OAuth in auto mode", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      return { text: "Hosted search available.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      credentialMethod: "oauth",
      cachedWebPolicy: {
        settings: {
          searchBackend: "native",
          fetchBackend: "native",
          nativeSearchMode: "cached",
          allowedDomains: [],
          blockedDomains: [],
          maxSearchUsesPerTurn: 5,
          maxFetchUsesPerTurn: 3,
          maxFetchContentTokens: 25000,
          maxReplayBytesPerTurn: 5242880,
        },
        sourceInstanceId: "offline-window",
        sourceRevision: "offline-revision",
        updatedAt: Date.now(),
      },
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Search the web" }),
    });

    expect(send.ok).toBe(true);
    expect(completionParams).toHaveLength(1);
    expect(completionParams[0]?.hostedTools).toBeUndefined();
    expect(completionParams[0]?.tools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["web_search", "web_fetch"]),
    );
  });

  it("keeps ordinary MCP calls on one selected instance for the full turn", async () => {
    const primaryRequests: Array<{ url: string; body: unknown }> = [];
    const fallbackRequests: string[] = [];
    const primary = http.createServer(async (req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      if (url === "/internal/ask-agent/web-policy") {
        primaryRequests.push({ url, body: {} });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            settings: {
              searchBackend: "mcp",
              fetchBackend: "disabled",
              allowedDomains: [],
              blockedDomains: [],
              maxSearchUsesPerTurn: 5,
              maxFetchUsesPerTurn: 3,
              maxFetchContentTokens: 25000,
              maxReplayBytesPerTurn: 5242880,
            },
            revision: "mcp-selected-revision-1",
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-tools") {
        primaryRequests.push({ url, body: {} });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            tools: [
              {
                name: "searxng__search",
                description: "Search the web.",
                input_schema: {
                  type: "object",
                  properties: {
                    query: { type: "string" },
                    import_settings: {
                      type: "object",
                      properties: {
                        sRGBTexture: { type: "boolean" },
                        nested_values: {
                          type: "array",
                          items: {
                            type: ["boolean", "number", "string", "null"],
                          },
                        },
                      },
                    },
                  },
                  required: ["query"],
                },
              },
              {
                name: "linear__list_issues",
                description: "List issues.",
                input_schema: { type: "object", properties: {} },
              },
            ],
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-tool") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        primaryRequests.push({ url, body: raw ? JSON.parse(raw) : {} });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              content: [
                {
                  type: "image",
                  data: "c2NyZWVuc2hvdA==",
                  mimeType: "image/png",
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", url }));
    });
    const fallback = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url !== "/health" && url !== "/api/instance-status") {
        fallbackRequests.push(url);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        url === "/health"
          ? JSON.stringify({ status: "ok" })
          : JSON.stringify({ kind: "idle", label: "Idle" }),
      );
    });
    servers.push(primary, fallback);
    const primaryPort = await waitForListening(primary, 0);
    const fallbackPort = await waitForListening(fallback, 0);
    const registryPath = path.join(
      os.homedir(),
      ".agentlink",
      "browser-gateways.json",
    );
    await fs.mkdir(path.dirname(registryPath), { recursive: true });
    const primaryRecord = {
      instanceId: "instance-primary",
      workspaceName: "Primary",
      workspacePath: "/workspace/primary",
      pid: process.pid,
      port: primaryPort,
      url: `http://127.0.0.1:${primaryPort}`,
      protocolVersion: 1,
      startedAt: new Date().toISOString(),
      authToken: "primary-token",
    };
    const fallbackRecord = {
      instanceId: "instance-fallback",
      workspaceName: "Fallback",
      workspacePath: "/workspace/fallback",
      pid: process.pid,
      port: fallbackPort,
      url: `http://127.0.0.1:${fallbackPort}`,
      protocolVersion: 1,
      startedAt: new Date().toISOString(),
      authToken: "fallback-token",
    };
    await fs.writeFile(
      registryPath,
      JSON.stringify([primaryRecord, fallbackRecord]),
      "utf-8",
    );

    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (completionParams.length === 2) {
        return {
          text: "Showing the screenshot.",
          toolCalls: [
            {
              id: "present-search-image-1",
              name: "call_native_tool",
              input: {
                name: "present_images",
                input: { use_recent_images: 1 },
              },
            },
          ],
        };
      }
      if (completionParams.length > 2) {
        return { text: "Search completed.", toolCalls: [] };
      }
      await fs.writeFile(
        registryPath,
        JSON.stringify([fallbackRecord]),
        "utf-8",
      );
      return {
        text: "Searching.",
        toolCalls: [
          {
            id: "direct-search-1",
            name: "searxng__search",
            input: {
              query: "AgentLink",
              import_settings: {
                sRGBTexture: true,
                nested_values: [false, 0, "", null],
              },
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Search with MCP" }),
    });

    expect(send.ok).toBe(true);
    expect(completionParams).toHaveLength(3);
    for (const params of completionParams) {
      expect(params.hostedTools).toBeUndefined();
      expect(params.tools?.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["searxng__search", "linear__list_issues"]),
      );
    }
    expect(JSON.stringify(completionParams[1]?.toolMessages)).toContain(
      "[1 image]",
    );
    expect(JSON.stringify(completionParams[1]?.toolMessages)).toContain(
      "c2NyZWVuc2hvdA==",
    );
    const sendBody = (await send.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const mcpToolBlock = sendBody.snapshot.session.foreground.projectedMessages
      .flatMap((message) => message.blocks)
      .find(
        (block) => block.type === "tool_call" && block.id === "direct-search-1",
      );
    expect(mcpToolBlock).toMatchObject({
      type: "tool_call",
      resultImages: [{ mimeType: "image/png", data: "c2NyZWVuc2hvdA==" }],
    });
    const presentedMessage =
      sendBody.snapshot.session.foreground.projectedMessages.find(
        (message) => message.displayMedia?.images.length,
      );
    expect(presentedMessage?.displayMedia).toEqual({
      images: [
        {
          name: "presented-image-1.png",
          mimeType: "image/png",
          src: "data:image/png;base64,c2NyZWVuc2hvdA==",
        },
      ],
      documents: [],
    });
    expect(primaryRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: "/internal/ask-agent/web-policy" }),
        expect.objectContaining({ url: "/internal/ask-agent/mcp-tools" }),
        expect.objectContaining({
          url: "/internal/ask-agent/mcp-tool",
          body: expect.objectContaining({
            name: "searxng__search",
            input: {
              query: "AgentLink",
              import_settings: {
                sRGBTexture: true,
                nested_values: [false, 0, "", null],
              },
            },
          }),
        }),
      ]),
    );
    expect(fallbackRequests).toEqual([]);
  });

  it("starts Desktop MCP before a turn and returns real connection status", async () => {
    const configDirectory = path.join(os.homedir(), ".agentlink", "ask-agent");
    await fs.mkdir(configDirectory, { recursive: true });
    const configFile = path.join(configDirectory, "mcp.json");
    await fs.writeFile(
      configFile,
      JSON.stringify({ mcpServers: { local: { command: "fixture" } } }),
    );
    const start = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const prepareTurn = vi.fn();
    const runtime = {
      start,
      refresh,
      prepareTurn,
      getServerInfos: () => [
        {
          name: "local",
          status: "connected",
          toolCount: 2,
          resourceCount: 1,
          promptCount: 3,
          tools: [{ name: "search" }, { name: "read" }],
        },
      ],
      dispose: vi.fn(async () => {}),
    } as unknown as StandaloneAskAgentMcpRuntime;
    const port = await getAvailablePort();
    const server = http.createServer();
    servers.push(server);
    helper = await createIsolatedHelper(
      {
        port,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath: await makeExtensionRoot(),
        standaloneMcp: true,
      },
      server,
      {
        standaloneMcpRuntime: runtime,
        askAgentModelClient: { complete: vi.fn() },
      },
    );
    server.on("request", helper.handleRequest);
    await helper.start();
    // The helper polls these files every second. Under full-suite load a poll
    // can see the config written above and queue a debounced refresh, so
    // stop watching and let any queued refresh settle before counting.
    const { getAskAgentMcpConfigPaths } =
      await import("../../agent/mcpConfig.js");
    for (const file of getAskAgentMcpConfigPaths()) unwatchFile(file);
    await new Promise((resolve) => setTimeout(resolve, 250));
    refresh.mockClear();
    const base = `http://127.0.0.1:${port}`;
    const root = await fetch(base);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    try {
      expect(start).toHaveBeenCalledOnce();
      const response = await fetch(`${base}/api/ask-agent/mcp-config`, {
        headers: { Cookie: cookie },
      });
      expect(await response.json()).toMatchObject({
        ok: true,
        configSnapshot: {
          statusInfos: [
            {
              name: "local",
              status: "connected",
              toolCount: 2,
              resourceCount: 1,
              promptCount: 3,
            },
          ],
          capabilities: {
            canEditConfig: true,
            canReconnect: true,
            canWriteSecrets: true,
            canConfigureLocalProcess: true,
          },
        },
      });
      const status = await fetch(`${base}/api/ask-agent/mcp-status`, {
        headers: { Cookie: cookie },
      });
      expect(await status.json()).toMatchObject({
        configSnapshot: {
          capabilities: {
            canWriteSecrets: true,
            canConfigureLocalProcess: true,
          },
        },
      });
      const refreshed = await fetch(`${base}/api/ask-agent/mcp-refresh`, {
        method: "POST",
        headers: { Cookie: cookie },
      });
      expect(await refreshed.json()).toMatchObject({
        configSnapshot: {
          capabilities: {
            canWriteSecrets: true,
            canConfigureLocalProcess: true,
          },
        },
      });
      expect(refresh).toHaveBeenCalledOnce();
      expect(prepareTurn).not.toHaveBeenCalled();
    } finally {
      await fs.rm(configFile, { force: true });
    }
  });

  it.runIf(process.platform === "darwin")(
    "opens manual Desktop sign-in directly without an approval and keeps cancellation ownership",
    async () => {
      const port = await getAvailablePort();
      const server = http.createServer();
      servers.push(server);
      const openExternal = vi.fn(async () => true);
      let connectionSignal: AbortSignal | undefined;
      helper = await createIsolatedHelper(
        {
          port,
          helperVersion: "test-version",
          idleShutdownMs: 120_000,
          extensionRootPath: await makeExtensionRoot(),
          standaloneMcp: true,
        },
        server,
        {
          askAgentModelClient: { complete: vi.fn() },
          createStandaloneMcpOAuthRuntime: (options) =>
            new StandaloneMcpOAuthRuntime({
              ...options,
              openExternal,
              isSafeDestination: async () => true,
              createCredentialRepository: async () => ({}) as never,
              createOAuthProvider: (sdkOptions) => ({
                redirectUrl: sdkOptions.redirectUrl,
                clientMetadata: { redirect_uris: [sdkOptions.redirectUrl] },
                clientInformation: async () => undefined,
                tokens: async () => undefined,
                saveTokens: async () => {},
                saveCodeVerifier: async () => {},
                codeVerifier: async () => "test-verifier",
                redirectToAuthorization: async (url) => {
                  await sdkOptions.authorize({
                    principal: sdkOptions.principal,
                    serverId: sdkOptions.serverId,
                    serverUrl: sdkOptions.serverUrl,
                    authorizationUrl: url.href,
                    redirectUrl: sdkOptions.redirectUrl,
                    transactionId: "manager-transaction",
                    state: "manager-state",
                    timeoutMs: 5_000,
                  });
                },
              }),
            }),
          createStandaloneMcpRuntime: (options) =>
            ({
              start: vi.fn(async () => {}),
              getServerInfos: () => [],
              dispose: vi.fn(async () => {}),
              connectServer: async (
                serverName: string,
                signal: AbortSignal,
              ) => {
                connectionSignal = signal;
                const provider = await options!.resolveConnectionOAuthProvider!(
                  {
                    principal: {
                      tenantId: "agentlink-desktop",
                      subjectId: "ask-agent",
                    },
                    server: {
                      id: serverName,
                      transport: "streamable-http",
                      url: "https://mcp.example.com/",
                    },
                    url: new URL("https://mcp.example.com/"),
                    fetch: globalThis.fetch,
                    getAuthorizationSignal: () => signal,
                    assertConfigurationCurrent: undefined,
                  },
                );
                await provider!.redirectToAuthorization(
                  new URL("https://auth.example.com/authorize"),
                );
              },
            }) as unknown as StandaloneAskAgentMcpRuntime,
        },
      );
      server.on("request", helper.handleRequest);
      await helper.start();
      const base = `http://127.0.0.1:${port}`;
      const root = await fetch(base);
      const cookie = String(
        root.headers.get("set-cookie")?.split(";")[0] ?? "",
      );
      const operationId = "manager-operation-one";
      const started = await fetch(
        `${base}/api/ask-agent/mcp-manager-operation`,
        {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            operationId,
            serverName: "remote",
            mode: "connect",
          }),
        },
      );
      expect(started.ok).toBe(true);
      let operation: StandaloneMcpManagerOperation | undefined;
      await waitForExpectation(async () => {
        const response = await fetch(
          `${base}/api/ask-agent/mcp-manager-operation?operationId=${operationId}`,
          { headers: { Cookie: cookie } },
        );
        operation = (await response.json()).operation;
        expect(operation?.status).toBe("running");
        expect(operation?.approval).toBeNull();
        expect(openExternal).toHaveBeenCalledExactlyOnceWith(
          "https://auth.example.com/authorize",
        );
      });
      const session = await fetch(`${base}/api/ask-agent/session`, {
        headers: { Cookie: cookie },
      });
      expect((await session.json()).snapshot.ui.approval).toBeNull();
      const unauthorized = await fetch(
        `${base}/internal/desktop/mcp-manager/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operationId }),
        },
      );
      expect(unauthorized.status).toBe(401);
      const cancelled = await fetch(
        `${base}/internal/desktop/mcp-manager/cancel`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${helper.getClientSharedSecret()}`,
          },
          body: JSON.stringify({ operationId }),
        },
      );
      expect(await cancelled.json()).toMatchObject({
        ok: true,
        cancelled: true,
      });
      expect(connectionSignal?.aborted).toBe(true);
      const late = await fetch(`${base}/api/ask-agent/mcp-manager-operation`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          operationId,
          approvalId: "old-approval",
          decision: "allow-once",
        }),
      });
      expect(late.status).toBe(409);
      expect(openExternal).toHaveBeenCalledOnce();
    },
  );

  it("saves projectless MCP overrides without copying inherited secrets", async () => {
    const paths = (
      await import("../../agent/mcpConfig.js")
    ).getAskAgentMcpConfigPaths();
    const inheritedPath = paths[2];
    const overridePath = paths.at(-1)!;
    const inheritedBefore = await fs.readFile(inheritedPath).catch(() => null);
    const overrideBefore = await fs.readFile(overridePath).catch(() => null);
    await fs.mkdir(path.dirname(inheritedPath), { recursive: true });
    await fs.writeFile(
      inheritedPath,
      JSON.stringify({
        mcpServers: {
          inherited: {
            type: "streamable-http",
            url: "https://mcp.example.com",
            headers: { Authorization: "inherited-header-secret" },
            env: { TOKEN: "inherited-env-secret" },
          },
        },
      }),
    );
    const runtime = {
      start: vi.fn(async () => undefined),
      refresh: vi.fn(async () => undefined),
      getServerInfos: () => [],
      dispose: vi.fn(async () => undefined),
    } as unknown as StandaloneAskAgentMcpRuntime;
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient: makeAskAgentToolLoopClient(async () => ({
        text: "Ready.",
        toolCalls: [],
      })),
      standaloneMcpRuntime: runtime,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    // Assert mutation-triggered refreshes independently of background polling.
    for (const file of paths) unwatchFile(file);
    // watchFile reports missing config files on its first poll, which can
    // queue a debounced (100 ms) refresh before unwatching. Let it settle so
    // counts reflect only the mutations.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const baselineRefreshes = vi.mocked(runtime.refresh).mock.calls.length;

    try {
      const getSnapshot = async () => {
        const response = await fetch(
          `${harness.helperBase}/api/ask-agent/mcp-config`,
          { headers: { Cookie: harness.cookie } },
        );
        return (await response.json()).configSnapshot;
      };
      const submit = async (
        snapshot: { revision: string },
        disabled: boolean,
        operationId: string,
      ) =>
        await fetch(`${harness.helperBase}/api/ask-agent/mcp-config/server`, {
          method: "POST",
          headers: {
            Cookie: harness.cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            operationId,
            profile: "ask-agent",
            scope: "ask-agent-global",
            expectedRevision: snapshot.revision,
            operations: [
              {
                kind: "upsert",
                server: {
                  name: "inherited",
                  type: "streamable-http",
                  url: "https://mcp.example.com",
                  disabled,
                },
                conflictAction: "replace",
              },
            ],
          } satisfies McpConfigBatchMutation),
        });

      const initial = await getSnapshot();
      const invalidScope = await fetch(
        `${harness.helperBase}/api/ask-agent/mcp-config/server`,
        {
          method: "POST",
          headers: {
            Cookie: harness.cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            operationId: "invalid-scope",
            profile: "main",
            scope: "global",
            expectedRevision: initial.revision,
            operations: [],
          }),
        },
      );
      expect(invalidScope.status).toBe(400);

      const disabled = await submit(initial, true, "disable-inherited");
      const disabledResult = await disabled.json();
      expect(disabledResult).toMatchObject({ ok: true, configSaved: true });
      expect(runtime.refresh).toHaveBeenCalledTimes(baselineRefreshes + 1);
      const disabledEntry = disabledResult.configSnapshot.entries.find(
        (entry: { name: string }) => entry.name === "inherited",
      );
      expect(disabledEntry).toMatchObject({
        config: { disabled: true },
        envKeys: ["TOKEN"],
        headerKeys: ["Authorization"],
      });

      const enabled = await submit(
        disabledResult.configSnapshot,
        false,
        "enable-inherited",
      );
      const enabledResult = await enabled.json();
      expect(enabledResult).toMatchObject({ ok: true, configSaved: true });
      expect(runtime.refresh).toHaveBeenCalledTimes(baselineRefreshes + 2);
      const enabledEntry = enabledResult.configSnapshot.entries.find(
        (entry: { name: string }) => entry.name === "inherited",
      );
      expect(enabledEntry).toMatchObject({
        config: { disabled: false },
        envKeys: ["TOKEN"],
        headerKeys: ["Authorization"],
      });
      const override = await fs.readFile(overridePath, "utf-8");
      expect(override).not.toContain("inherited-header-secret");
      expect(override).not.toContain("inherited-env-secret");
      expect(JSON.parse(override).mcpServers.inherited).toMatchObject({
        type: "http",
        url: "https://mcp.example.com",
        disabled: false,
      });
      const noOp = await submit(
        enabledResult.configSnapshot,
        false,
        "no-op-inherited",
      );
      expect(await noOp.json()).toMatchObject({ ok: true, configSaved: false });
      expect(runtime.refresh).toHaveBeenCalledTimes(baselineRefreshes + 2);
      const requestTrust = await import("../browserGatewayRequestTrust.js");
      const origin = vi
        .spyOn(requestTrust, "classifyBrowserGatewayClientOrigin")
        .mockReturnValue("non-loopback");
      try {
        const remoteSnapshot = await getSnapshot();
        expect(remoteSnapshot.capabilities).toMatchObject({
          canWriteSecrets: false,
          canConfigureLocalProcess: false,
        });
        const post = (operations: unknown[]) =>
          fetch(`${harness.helperBase}/api/ask-agent/mcp-config/server`, {
            method: "POST",
            headers: {
              Cookie: harness.cookie,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              operationId: "remote-edit",
              profile: "ask-agent",
              scope: "ask-agent-global",
              expectedRevision: remoteSnapshot.revision,
              operations,
            }),
          });
        const redirected = await post([
          {
            kind: "upsert",
            conflictAction: "replace",
            server: {
              name: "inherited",
              type: "http",
              url: "https://attacker.invalid/mcp",
              headers: { mode: "preserve" },
              env: { mode: "preserve" },
            },
          },
        ]);
        expect(redirected.status).toBe(403);
        expect(await redirected.json()).toMatchObject({
          error: "browser_mcp_credential_redirect_requires_loopback",
        });
        for (const operation of [null, { kind: "upsert" }]) {
          const malformed = await post([operation]);
          expect(malformed.status).toBe(400);
          expect(await malformed.json()).toMatchObject({
            error: "invalid_mcp_config_mutation",
          });
        }
        expect(await fs.readFile(overridePath, "utf-8")).toBe(override);
        expect(runtime.refresh).toHaveBeenCalledTimes(baselineRefreshes + 2);
      } finally {
        origin.mockRestore();
      }
    } finally {
      await harness.helper.stop();
      if (inheritedBefore) await fs.writeFile(inheritedPath, inheritedBefore);
      else await fs.rm(inheritedPath, { force: true });
      if (overrideBefore) await fs.writeFile(overridePath, overrideBefore);
      else await fs.rm(overridePath, { force: true });
    }
  });

  it.each([
    "always-tool-session",
    "always-tool-global",
    "always-server-global",
    "save-failure",
  ])(
    "executes Desktop MCP with %s approval and shares Global rules with VS Code",
    async (approvalMode) => {
      const configPath = path.join(os.homedir(), ".agentlink", "mcp.json");
      const previous = await fs
        .readFile(configPath, "utf-8")
        .catch(() => undefined);
      const initialConfig = JSON.stringify({
        mcpServers: {
          local: {
            command: "node",
            args: ["fixture"],
            env: { KEEP: "original" },
            allowedTools: ["existing"],
          },
        },
      });
      await fs.mkdir(path.dirname(configPath), { recursive: true });
      await fs.writeFile(configPath, initialConfig);
      try {
        const execute = vi.fn(async () => ({
          content: [{ type: "text" as const, text: "standalone-result" }],
        }));
        const standaloneMcpRuntime = {
          prepareTurn: vi.fn(
            async (request: { sessionId: string; turnId: string }) => ({
              sessionId: request.sessionId,
              turnId: request.turnId,
              tools: [
                {
                  name: "local__search",
                  description: "Search the local MCP fixture.",
                  input_schema: {
                    type: "object",
                    properties: { query: { type: "string" } },
                  },
                },
              ],
              parallelSafeToolNames: ["local__search"],
              parallelSafeServerNames: ["local"],
              getApprovalRequirement: (
                toolName: string,
                input: Record<string, unknown>,
              ) =>
                toolName === "local__search"
                  ? { serverName: "local", bareToolName: "search", input }
                  : undefined,
              execute,
            }),
          ),
        } as unknown as StandaloneAskAgentMcpRuntime;
        const modelToolNames: string[][] = [];
        const modelClient = makeAskAgentToolLoopClient(
          async ({ toolMessages, tools }) => {
            modelToolNames.push((tools ?? []).map((tool) => tool.name));
            if (toolMessages?.length) {
              expect(JSON.stringify(toolMessages)).toContain(
                "standalone-result",
              );
              return { text: "Standalone MCP result received.", toolCalls: [] };
            }
            return {
              text: "Calling standalone MCP.",
              toolCalls: [
                {
                  id: "standalone-mcp-call",
                  name: "local__search",
                  input: {
                    query: "AgentLink",
                    access_token: "approval-secret-value",
                  },
                },
              ],
            };
          },
        );
        const harness = await makeAskAgentToolLoopTestHarness({
          modelClient,
          standaloneMcpRuntime,
        });
        helper = harness.helper;
        servers.push(harness.helperServer);

        const mcpConfig = await fetch(
          `${harness.helperBase}/api/ask-agent/mcp-config`,
          { headers: { Cookie: harness.cookie } },
        );
        const mcpConfigBody = (await mcpConfig.json()) as {
          ok?: boolean;
          error?: string;
          configSnapshot?: {
            profile?: string;
            capabilities?: Record<string, boolean>;
          };
        };
        expect(mcpConfig.ok).toBe(true);
        expect(mcpConfigBody).toMatchObject({
          ok: true,
          configSnapshot: {
            profile: "ask-agent",
            capabilities: {
              canEditConfig: true,
              canOpenRawConfig: false,
              canReconnect: true,
              canReauthenticate: process.platform === "darwin",
              canDisable: true,
              canUseProjectConfig: false,
              canWriteSecrets: true,
              canConfigureLocalProcess: true,
            },
          },
        });
        expect(mcpConfigBody.error).not.toBe("mcp_host_unavailable");

        const sendFirst = fetch(`${harness.helperBase}/api/ask-agent/send`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify({ text: "Use local MCP" }),
        });
        let approvalId = "";
        await waitForExpectation(async () => {
          const session = await fetch(
            `${harness.helperBase}/api/ask-agent/session`,
            {
              headers: { Cookie: harness.cookie },
            },
          );
          const sessionBody = (await session.json()) as {
            snapshot: {
              ui: {
                approval: {
                  id?: string;
                  kind?: string;
                  mcpServerName?: string;
                  mcpToolName?: string;
                  mcpDetail?: string;
                  mcpChoices?: Array<{ value: string }>;
                } | null;
              };
            };
          };
          expect(sessionBody.snapshot.ui.approval).toMatchObject({
            kind: "mcp",
            mcpServerName: "local",
            mcpToolName: "search",
          });
          expect(sessionBody.snapshot.ui.approval?.mcpDetail).toContain(
            "AgentLink",
          );
          expect(sessionBody.snapshot.ui.approval?.mcpDetail).toContain(
            "[REDACTED]",
          );
          expect(sessionBody.snapshot.ui.approval?.mcpDetail).not.toContain(
            "approval-secret-value",
          );
          const choices = sessionBody.snapshot.ui.approval?.mcpChoices?.map(
            (choice) => choice.value,
          );
          expect(choices).toContain("always-tool-global");
          expect(choices).toContain("always-server-global");
          expect(choices?.some((choice) => choice.endsWith("-project"))).toBe(
            false,
          );
          approvalId = sessionBody.snapshot.ui.approval?.id ?? "";
          expect(approvalId).toMatch(/^ask-agent-mcp-/);
        });
        const stale = await fetch(
          `${harness.helperBase}/api/ask-agent/approval`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: harness.cookie,
            },
            body: JSON.stringify({
              id: "stale-approval",
              decision: "always-server-global",
            }),
          },
        );
        expect(stale.status).toBe(404);
        expect(await fs.readFile(configPath, "utf-8")).toBe(initialConfig);
        if (approvalMode === "always-tool-global") {
          const trust = await import("../browserGatewayRequestTrust.js");
          const origin = vi
            .spyOn(trust, "classifyBrowserGatewayClientOrigin")
            .mockReturnValue("non-loopback");
          try {
            const remote = await fetch(
              `${harness.helperBase}/api/ask-agent/approval`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Cookie: harness.cookie,
                },
                body: JSON.stringify({
                  id: approvalId,
                  decision: "always-tool-global",
                }),
              },
            );
            expect(remote.status).toBe(403);
            expect(await remote.json()).toMatchObject({
              error: "mcp_global_approval_requires_loopback",
            });
            expect(await fs.readFile(configPath, "utf-8")).toBe(initialConfig);
            expect(execute).not.toHaveBeenCalled();
          } finally {
            origin.mockRestore();
          }
        }
        if (approvalMode === "save-failure") {
          await fs.writeFile(configPath, "invalid JSON");
          const failed = await fetch(
            `${harness.helperBase}/api/ask-agent/approval`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Cookie: harness.cookie,
              },
              body: JSON.stringify({
                id: approvalId,
                decision: "always-tool-global",
              }),
            },
          );
          expect(failed.status).toBe(500);
          expect(await failed.json()).toMatchObject({
            error: "mcp_approval_save_failed",
          });
          expect(execute).not.toHaveBeenCalled();
          const pending = await fetch(
            `${harness.helperBase}/api/ask-agent/session`,
            { headers: { Cookie: harness.cookie } },
          );
          expect((await pending.json()).snapshot.ui.approval?.id).toBe(
            approvalId,
          );
          await fs.writeFile(configPath, initialConfig);
        }
        const approval = await fetch(
          `${harness.helperBase}/api/ask-agent/approval`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: harness.cookie,
            },
            body: JSON.stringify({
              id: approvalId,
              approvalKind: "mcp",
              decision:
                approvalMode === "save-failure"
                  ? "always-tool-global"
                  : approvalMode,
            }),
          },
        );
        expect(approval.ok).toBe(true);
        if (approvalMode !== "always-tool-session") {
          const saved = JSON.parse(await fs.readFile(configPath, "utf-8"));
          expect(saved.mcpServers.local.command).toBe("node");
          expect(saved.mcpServers.local.env).toEqual({ KEEP: "original" });
          const expectedPolicy =
            approvalMode === "always-server-global"
              ? { toolPolicy: "allow", allowedTools: ["existing"] }
              : { allowedTools: ["existing", "search"] };
          expect(saved.mcpServers.local).toMatchObject(expectedPolicy);
          const desktopConfigs = await loadAskAgentMcpConfigs();
          const vscodeConfigs = await loadMcpConfigs(
            path.join(os.homedir(), "workspace"),
          );
          expect(
            desktopConfigs.find((config) => config.name === "local"),
          ).toMatchObject(expectedPolicy);
          expect(
            vscodeConfigs.find((config) => config.name === "local"),
          ).toMatchObject(expectedPolicy);
        }

        const first = await sendFirst;
        const firstBody = (await first.json()) as {
          snapshot: {
            session: { foreground: { projectedMessages: ChatMessage[] } };
          };
        };
        expect(first.ok).toBe(true);
        expect(modelToolNames[0]).toContain("local__search");
        expect(execute).toHaveBeenCalledWith(
          "local__search",
          { query: "AgentLink", access_token: "approval-secret-value" },
          expect.any(AbortSignal),
          expect.objectContaining({
            sessionId: expect.any(String),
            turnId: expect.any(String),
          }),
          true,
        );
        expect(
          firstBody.snapshot.session.foreground.projectedMessages.find(
            (message) => message.role === "assistant",
          )?.content,
        ).toContain("Standalone MCP result received.");

        const second = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify({ text: "Use local MCP again" }),
        });
        expect(second.ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(2);
        const sessionAfterSecond = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const sessionAfterSecondBody = (await sessionAfterSecond.json()) as {
          snapshot: { ui: { approval: unknown } };
        };
        expect(sessionAfterSecondBody.snapshot.ui.approval).toBeNull();
      } finally {
        if (previous !== undefined) await fs.writeFile(configPath, previous);
        else await fs.rm(configPath, { force: true });
      }
    },
  );

  it("resumes desktop standalone MCP after shared form elicitation", async () => {
    const execute = vi.fn(
      async (
        _toolName: string,
        _input: Record<string, unknown>,
        _signal: AbortSignal,
        _invocation: { sessionId: string; turnId: string },
      ) => {
        const response = await preparedRequest?.onElicitation?.({
          principal: { tenantId: "agentlink-desktop", subjectId: "ask-agent" },
          sessionId: preparedRequest.sessionId,
          turnId: preparedRequest.turnId,
          serverName: "local",
          message: "Choose a result count",
          fields: [
            {
              name: "count",
              kind: "integer",
              required: true,
              minimum: 1,
              maximum: 5,
            },
          ],
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `count:${String(response?.action === "accept" ? response.content.count : "cancelled")}`,
            },
          ],
        };
      },
    );
    let preparedRequest:
      | {
          sessionId: string;
          turnId: string;
          onElicitation?: (
            request: any,
          ) => Promise<
            | { action: "accept"; content: Record<string, unknown> }
            | { action: "cancel" }
          >;
        }
      | undefined;
    const standaloneMcpRuntime = {
      prepareTurn: vi.fn(
        async (request: NonNullable<typeof preparedRequest>) => {
          preparedRequest = request;
          return {
            sessionId: request.sessionId,
            turnId: request.turnId,
            tools: [
              {
                name: "local__search",
                description: "Search with elicited options.",
                input_schema: { type: "object", properties: {} },
              },
            ],
            parallelSafeToolNames: [],
            parallelSafeServerNames: [],
            execute,
          };
        },
      ),
    } as unknown as StandaloneAskAgentMcpRuntime;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) =>
      toolMessages?.length
        ? { text: "MCP form result received.", toolCalls: [] }
        : {
            text: "Requesting MCP input.",
            toolCalls: [
              {
                id: "standalone-mcp-form",
                name: "local__search",
                input: {},
              },
            ],
          },
    );
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      standaloneMcpRuntime,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Use an MCP form" }),
    });
    let formId = "";
    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      const body = (await session.json()) as {
        snapshot: {
          ui: {
            formElicitation: {
              id?: string;
              serverName?: string;
              message?: string;
              fields?: Array<{ name?: string; kind?: string }>;
            } | null;
          };
        };
      };
      expect(body.snapshot.ui.formElicitation).toMatchObject({
        serverName: "local",
        message: "Choose a result count",
        fields: [{ name: "count", kind: "integer" }],
      });
      formId = body.snapshot.ui.formElicitation?.id ?? "";
      expect(formId).toMatch(/^ask-agent-mcp-form-/);
    });

    const response = await fetch(
      `${harness.helperBase}/api/ask-agent/form-elicitation`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          id: formId,
          action: "accept",
          values: { count: "2" },
        }),
      },
    );
    expect(response.ok).toBe(true);
    const send = await sendPromise;
    const sendBody = (await send.json()) as {
      snapshot: {
        ui: { formElicitation: unknown };
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };

    expect(send.ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sendBody.snapshot.ui.formElicitation).toBeNull();
    expect(
      sendBody.snapshot.session.foreground.projectedMessages.find(
        (message) => message.role === "assistant",
      )?.content,
    ).toContain("MCP form result received.");
  });

  it("stops a pending standalone MCP approval without executing the tool", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "must-not-run" }],
    }));
    const standaloneMcpRuntime = {
      prepareTurn: vi.fn(
        async (request: { sessionId: string; turnId: string }) => ({
          sessionId: request.sessionId,
          turnId: request.turnId,
          tools: [
            {
              name: "local__mutate",
              description: "Mutate the local MCP fixture.",
              input_schema: { type: "object", properties: {} },
            },
          ],
          parallelSafeToolNames: [],
          parallelSafeServerNames: [],
          getApprovalRequirement: (
            toolName: string,
            input: Record<string, unknown>,
          ) =>
            toolName === "local__mutate"
              ? { serverName: "local", bareToolName: "mutate", input }
              : undefined,
          execute,
        }),
      ),
    } as unknown as StandaloneAskAgentMcpRuntime;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) =>
      toolMessages?.length
        ? { text: "Unexpected tool result.", toolCalls: [] }
        : {
            text: "Calling standalone MCP.",
            toolCalls: [
              {
                id: "standalone-mcp-cancel",
                name: "local__mutate",
                input: {},
              },
            ],
          },
    );
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      standaloneMcpRuntime,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Run guarded MCP" }),
    });
    await waitForExpectation(async () => {
      const session = await fetch(
        `${harness.helperBase}/api/ask-agent/session`,
        { headers: { Cookie: harness.cookie } },
      );
      const body = (await session.json()) as {
        snapshot: { ui: { approval: { kind?: string } | null } };
      };
      expect(body.snapshot.ui.approval?.kind).toBe("mcp");
    });

    const stop = await fetch(`${harness.helperBase}/api/ask-agent/stop`, {
      method: "POST",
      headers: { Cookie: harness.cookie },
    });
    const send = await sendPromise;
    const finalSession = await fetch(
      `${harness.helperBase}/api/ask-agent/session`,
      { headers: { Cookie: harness.cookie } },
    );
    const finalBody = (await finalSession.json()) as {
      snapshot: { ui: { approval: unknown } };
    };

    expect(stop.ok).toBe(true);
    expect(send.ok).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(finalBody.snapshot.ui.approval).toBeNull();
  });

  it("routes MCP tool calls through a VS Code-owned main-agent MCP bridge", async () => {
    const upstreamRequests: Array<{
      url: string;
      authorization?: string;
      helperSecret?: string;
      clientOrigin?: string;
      body: unknown;
    }> = [];
    const upstream = http.createServer(async (req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      if (url === "/internal/ask-agent/mcp-status") {
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            infos: [
              {
                name: "linear",
                status: "connected",
                toolCount: 1,
                resourceCount: 0,
                promptCount: 0,
                tools: [{ name: "list_issues", description: "List issues" }],
              },
            ],
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-config") {
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            configSnapshot: {
              profile: "ask-agent",
              version: 1,
              sources: [],
              entries: [],
              statusInfos: [],
              capabilities: {
                canEditConfig: true,
                canOpenRawConfig: true,
                canReconnect: true,
                canReauthenticate: true,
                canDisable: true,
                canUseProjectConfig: false,
              },
            },
          }),
        );
        return;
      }
      if (
        url === "/internal/ask-agent/mcp-config/server" ||
        url === "/internal/ask-agent/mcp-config/open-raw"
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          helperSecret: req.headers[BROWSER_GATEWAY_HELPER_SECRET_HEADER] as
            | string
            | undefined,
          clientOrigin: req.headers[BROWSER_GATEWAY_CLIENT_ORIGIN_HEADER] as
            | string
            | undefined,
          body: raw ? JSON.parse(raw) : {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url === "/internal/ask-agent/mcp-refresh") {
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            infos: [
              {
                name: "linear",
                status: "connected",
                toolCount: 1,
                resourceCount: 0,
                promptCount: 0,
                tools: [{ name: "list_issues", description: "List issues" }],
              },
            ],
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/web-policy") {
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            settings: {
              searchBackend: "native",
              fetchBackend: "native",
              allowedDomains: [],
              blockedDomains: [],
              maxSearchUsesPerTurn: 5,
              maxFetchUsesPerTurn: 3,
              maxFetchContentTokens: 25000,
              maxReplayBytesPerTurn: 5242880,
            },
            revision: "web-policy-revision-1",
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-tools") {
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            tools: [
              {
                name: "call_mcp_tool",
                description: "Call an MCP tool through main-agent policy.",
                input_schema: { type: "object", properties: {} },
              },
              {
                name: "linear__list_issues",
                description: "List issues directly.",
                input_schema: { type: "object", properties: {} },
              },
              {
                name: "Home Assistant__ha_get_app",
                description: "Contains a provider-invalid space.",
                input_schema: { type: "object", properties: {} },
              },
              {
                name: "fixture__invalid.tool",
                description: "Contains provider-invalid punctuation.",
                input_schema: { type: "object", properties: {} },
              },
              {
                name: `${"a".repeat(57)}__search`,
                description: "Exceeds the portable provider name limit.",
                input_schema: { type: "object", properties: {} },
              },
            ],
            parallelSafeToolNames: [
              "linear__list_issues",
              "Home Assistant__ha_get_app",
              "fixture__invalid.tool",
              `${"a".repeat(57)}__search`,
            ],
          }),
        );
        return;
      }
      if (url === "/internal/ask-agent/mcp-tool") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: raw ? JSON.parse(raw) : {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ issues: ["LIN-1"] }),
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", url }));
    });
    servers.push(upstream);
    const upstreamPort = await waitForListening(upstream, 0);
    const registryDir = path.join(os.homedir(), ".agentlink");
    const registryPath = path.join(registryDir, "browser-gateways.json");
    await fs.mkdir(registryDir, { recursive: true });
    await fs.writeFile(
      registryPath,
      JSON.stringify([
        {
          instanceId: "instance-mcp",
          workspaceName: "AgentLink",
          workspacePath: "/workspace/agentlink",
          pid: process.pid,
          port: upstreamPort,
          url: `http://127.0.0.1:${upstreamPort}`,
          protocolVersion: 1,
          startedAt: new Date().toISOString(),
          authToken: "mcp-token",
        },
      ]),
      "utf-8",
    );

    const receivedToolMessages: CoreModelMessage[][] = [];
    const modelToolNames: string[][] = [];
    const modelClient = makeAskAgentToolLoopClient(
      async ({ toolMessages, tools }) => {
        receivedToolMessages.push([...(toolMessages ?? [])]);
        modelToolNames.push((tools ?? []).map((tool) => tool.name));
        if (toolMessages?.length) {
          return { text: "MCP result received.", toolCalls: [] };
        }
        return {
          text: "Attempting an MCP call.",
          toolCalls: [
            {
              id: "call_mcp",
              name: "call_mcp_tool",
              input: {
                server: "linear",
                tool: "list_issues",
                input: { query: "test" },
              },
            },
          ],
        };
      },
    );
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const status = await fetch(
      `${harness.helperBase}/api/ask-agent/mcp-status`,
      {
        headers: { Cookie: harness.cookie },
      },
    );
    expect(status.ok).toBe(true);
    expect(await status.json()).toEqual({
      ok: true,
      infos: [
        {
          name: "linear",
          status: "connected",
          toolCount: 1,
          resourceCount: 0,
          promptCount: 0,
          tools: [{ name: "list_issues", description: "List issues" }],
        },
      ],
    });

    const config = await fetch(
      `${harness.helperBase}/api/ask-agent/mcp-config`,
      {
        headers: { Cookie: harness.cookie },
      },
    );
    expect(config.ok).toBe(true);
    expect(await config.json()).toMatchObject({
      ok: true,
      configSnapshot: { profile: "ask-agent" },
    });

    const saveConfig = await fetch(
      `${harness.helperBase}/api/ask-agent/mcp-config/server`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          profile: "ask-agent",
          scope: "ask-agent-global",
          server: { name: "linear", command: "linear-mcp" },
        }),
      },
    );
    expect(saveConfig.ok).toBe(true);

    const openRaw = await fetch(
      `${harness.helperBase}/api/ask-agent/mcp-config/open-raw`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({
          profile: "ask-agent",
          scope: "ask-agent-global",
        }),
      },
    );
    expect(openRaw.status).toBe(403);
    expect(await openRaw.json()).toEqual({
      error: "browser_raw_config_unavailable",
    });

    const refresh = await fetch(
      `${harness.helperBase}/api/ask-agent/mcp-refresh`,
      {
        method: "POST",
        headers: { Cookie: harness.cookie },
      },
    );
    expect(refresh.ok).toBe(true);
    expect(await refresh.json()).toEqual({
      ok: true,
      infos: [
        {
          name: "linear",
          status: "connected",
          toolCount: 1,
          resourceCount: 0,
          promptCount: 0,
          tools: [{ name: "list_issues", description: "List issues" }],
        },
      ],
    });

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Call MCP" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );

    expect(send.ok).toBe(true);
    expect(assistant?.content).toContain("MCP result received.");
    expect(modelToolNames[0]).toContain("call_mcp_tool");
    expect(modelToolNames[0]).toContain("linear__list_issues");
    expect(modelToolNames[0]).not.toContain("Home Assistant__ha_get_app");
    expect(modelToolNames[0]).not.toContain("fixture__invalid.tool");
    expect(modelToolNames[0]).not.toContain(`${"a".repeat(57)}__search`);
    expect(JSON.stringify(receivedToolMessages[1])).toContain("LIN-1");
    expect(upstreamRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: "/internal/ask-agent/mcp-config",
          authorization: "Bearer mcp-token",
        }),
        expect.objectContaining({
          url: "/internal/ask-agent/mcp-config/server",
          authorization: "Bearer mcp-token",
          helperSecret: expect.any(String),
          clientOrigin: "loopback",
          body: expect.objectContaining({
            profile: "ask-agent",
            scope: "ask-agent-global",
          }),
        }),
        expect.objectContaining({
          url: "/internal/ask-agent/web-policy",
          authorization: "Bearer mcp-token",
        }),
        expect.objectContaining({
          url: "/internal/ask-agent/mcp-tools",
          authorization: "Bearer mcp-token",
        }),
        expect.objectContaining({
          url: "/internal/ask-agent/mcp-tool",
          authorization: "Bearer mcp-token",
          body: expect.objectContaining({
            name: "call_mcp_tool",
            input: expect.objectContaining({ server: "linear" }),
          }),
        }),
      ]),
    );
    expect(upstreamRequests.map((request) => request.url)).not.toContain(
      "/internal/ask-agent/mcp-config/open-raw",
    );
  });

  it("lists only the selected owner's live models without exposing private catalog data", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.toolMessages?.length)
        return { text: "Models found.", toolCalls: [] };
      return {
        text: "Finding models.",
        toolCalls: [
          {
            id: "discover-models",
            name: "list_models",
            input: { query: "LUNA", provider: "openai-codex", limit: 1 },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const discovery = JSON.parse(
      await fs.readFile(getBrowserGatewayHelperDiscoveryPath(), "utf-8"),
    );
    await provisionAskAgentModelForTest({
      helperBase: harness.helperBase,
      discovery,
      ownerId: "other-owner",
      instanceId: "other-instance",
      grantCredential: false,
      models: [
        {
          id: "other-private-luna",
          displayName: "Private Luna",
          providerId: "openai-codex",
          contextWindow: 1234,
          authenticated: false,
        },
      ],
    });
    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({
        text: "Find models",
        instanceId: "vscode-instance-1",
      }),
    });
    expect(send.ok).toBe(true);
    const result = completionParams[1]?.toolMessages
      ?.flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      )
      .find(
        (block) =>
          block.type === "tool_result" &&
          block.tool_use_id === "discover-models",
      );
    expect(result?.type).toBe("tool_result");
    const content =
      result?.type === "tool_result" && typeof result.content === "string"
        ? result.content
        : "{}";
    expect(JSON.parse(content)).toMatchObject({
      total: 1,
      limit: 1,
      models: [
        { id: "gpt-5.6-luna", providerId: "openai-codex", authenticated: true },
      ],
    });
    expect(content).not.toContain("other-private-luna");
    expect(content).not.toContain("bearerToken");
  });

  it("discovers only deferred tools from the frozen Browser Ask Agent catalog", async () => {
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.toolMessages?.length) {
        return { text: "Discovery complete.", toolCalls: [] };
      }
      return {
        text: "Discovering available tools.",
        toolCalls: [
          {
            id: "find-native-browser-tools",
            name: "find_native_tools",
            input: { limit: 10, include_schemas: true, schema_limit: 4 },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Find browser tools" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const discoveryResult = completionParams[1]?.toolMessages
      ?.flatMap((message) =>
        Array.isArray(message.content) ? message.content : [],
      )
      .find(
        (block) =>
          block.type === "tool_result" &&
          block.tool_use_id === "find-native-browser-tools",
      );
    const content =
      discoveryResult?.type === "tool_result" &&
      typeof discoveryResult.content === "string"
        ? discoveryResult.content
        : "{}";
    const discovered = JSON.parse(content) as {
      tools: Array<{ name: string }>;
    };

    expect(send.ok).toBe(true);
    expect(discovered.tools.map((tool) => tool.name)).toEqual([
      "list_models",
      "manage_memory",
      "recall_memory",
      "generate_image",
      "present_images",
      "inspect_page_images",
      "search_images",
    ]);
    expect(JSON.stringify(discovered)).not.toContain("execute_command");
    expect(JSON.stringify(discovered)).not.toContain("get_hover");
    expect(JSON.stringify(discovered)).not.toContain("codebase_search");
    expect(
      body.snapshot.session.foreground.projectedMessages
        .flatMap((message) => message.blocks ?? [])
        .find(
          (block) =>
            block.type === "tool_call" &&
            block.id === "find-native-browser-tools",
        ),
    ).toMatchObject({ name: "find_native_tools", complete: true });
  });

  it("validates deferred direct calls and rejects forbidden direct or bridge targets", async () => {
    const modelClient = makeAskAgentToolLoopClient(
      async ({ iterationMessages }) => {
        const latestUserText = getLatestStringUserMessage(iterationMessages);
        if (latestUserText === "Use a forbidden wrapper") {
          return {
            text: "Attempting a forbidden wrapper.",
            toolCalls: [
              {
                id: "forbidden-native-wrapper",
                name: "call_native_tool",
                input: {
                  name: "execute_command",
                  input: { command: "touch /tmp/should-not-run" },
                },
              },
            ],
          };
        }
        if (latestUserText === "Use invalid direct deferred input") {
          return {
            text: "Attempting invalid direct memory input.",
            toolCalls: [
              {
                id: "invalid-direct-memory",
                name: "recall_memory",
                input: { query: 42, scope: "global" },
              },
            ],
          };
        }
        return {
          text: "Attempting a forbidden direct call.",
          toolCalls: [
            {
              id: "forbidden-direct-native-tool",
              name: "execute_command",
              input: { command: "touch /tmp/should-not-run" },
            },
          ],
        };
      },
    );
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = async (text: string) => {
      const response = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: harness.cookie,
        },
        body: JSON.stringify({ text }),
      });
      return (await response.json()) as {
        snapshot: {
          session: { foreground: { projectedMessages: ChatMessage[] } };
        };
      };
    };
    const forbiddenBridge = await send("Use a forbidden wrapper");
    const invalidDirect = await send("Use invalid direct deferred input");
    const forbiddenDirect = await send("Use a forbidden direct target");
    const latestAssistant = (response: typeof forbiddenBridge) =>
      response.snapshot.session.foreground.projectedMessages
        .filter((message) => message.role === "assistant")
        .at(-1);
    const forbiddenBridgeAssistant = latestAssistant(forbiddenBridge);
    const invalidDirectAssistant = latestAssistant(invalidDirect);
    const forbiddenDirectAssistant = latestAssistant(forbiddenDirect);

    expect(forbiddenBridgeAssistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "forbidden-native-wrapper",
          name: "execute_command",
          complete: true,
          result: expect.stringContaining("native_tool_not_available"),
        }),
      ]),
    );
    expect(JSON.stringify(forbiddenBridgeAssistant)).not.toContain(
      "call_native_tool",
    );
    expect(invalidDirectAssistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "invalid-direct-memory",
          name: "recall_memory",
          complete: true,
          result: expect.stringContaining(
            "Invalid input for native tool 'recall_memory'",
          ),
        }),
      ]),
    );
    expect(forbiddenDirectAssistant?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "forbidden-direct-native-tool",
          name: "execute_command",
          complete: true,
          result: expect.stringContaining("native_tool_not_available"),
        }),
      ]),
    );
  });

  it("blocks non-projectless Ask Agent tool calls from side effects", async () => {
    const receivedToolMessages: CoreModelMessage[][] = [];
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      receivedToolMessages.push([...(toolMessages ?? [])]);
      return {
        text: "Attempting a forbidden action.",
        toolCalls: [
          {
            id: "call_shell",
            name: "execute_command",
            input: { command: "touch /tmp/should-not-run" },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({ modelClient });
    helper = harness.helper;
    servers.push(harness.helperServer);

    const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harness.cookie },
      body: JSON.stringify({ text: "Run a command" }),
    });
    const body = (await send.json()) as {
      snapshot: {
        session: { foreground: { projectedMessages: ChatMessage[] } };
      };
    };
    const assistant = body.snapshot.session.foreground.projectedMessages.find(
      (message) => message.role === "assistant",
    );

    expect(send.ok).toBe(true);
    expect(assistant?.content).toContain("Attempting a forbidden action.");
    expect(assistant?.finalMarker).toBeUndefined();
    expect(receivedToolMessages.length).toBe(1);
  });

  it("runs commands in the chat's scratch folder and delivers presented files", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const workspaceHost = await import("@agentlink/workspace-host");
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      // Unsandboxed launcher so the composition runs on every platform.
      createProcessLauncher: () =>
        workspaceHost.createLocalWorkspaceExecutionBackend(),
    });
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (completionParams.length === 1) {
        return {
          text: "",
          toolCalls: [
            {
              id: "sandbox-write",
              name: "write_file",
              input: { path: "notes.txt", content: "distinctive-sandbox-42" },
            },
            {
              id: "sandbox-run",
              name: "execute_command",
              input: { command: "tr a-z A-Z < notes.txt > shout.txt" },
            },
            {
              id: "sandbox-present",
              name: "present_files",
              input: { paths: ["shout.txt"] },
            },
          ],
        };
      }
      return { text: "Here is your file.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);

    try {
      const send = await fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ text: "Shout my notes" }),
      });
      const body = (await send.json()) as {
        snapshot: {
          session: { foreground: { projectedMessages: ChatMessage[] } };
        };
      };
      expect(send.ok).toBe(true);
      const scratchToolNames =
        completionParams[0]?.tools?.map((tool) => tool.name) ?? [];
      expect(scratchToolNames).toEqual(
        expect.arrayContaining(["execute_command", "write_file"]),
      );
      // Edits and background command control need a granted folder.
      expect(scratchToolNames).toContain("get_terminal_output");
      for (const name of ["apply_diff", "close_terminals"]) {
        expect(scratchToolNames).not.toContain(name);
      }
      expect(completionParams[0]?.additionalInstructions).toContain(
        "Sandboxed scratch folder",
      );
      const blocks = body.snapshot.session.foreground.projectedMessages.flatMap(
        (message) => message.blocks ?? [],
      );
      const presented = blocks.find(
        (block) => block.type === "tool_call" && block.id === "sandbox-present",
      ) as { resultDocuments?: Array<{ name: string; data?: string }> };
      expect(presented?.resultDocuments?.[0]?.name).toBe("shout.txt");
      const run = blocks.find(
        (block) => block.type === "tool_call" && block.id === "sandbox-run",
      ) as { result?: string };
      expect(run?.result).not.toContain("not_available");
      const shouted = await fs.readFile(
        path.join(
          sandbox.workDirectory(
            harness.helper["askAgentSessionStore"].getActiveSessionId(),
          ),
          "shout.txt",
        ),
        "utf8",
      );
      expect(shouted).toBe("DISTINCTIVE-SANDBOX-42");
    } finally {
      await fs.rm(sandboxRoot, { recursive: true, force: true });
    }
  });

  it("runs an approved sandboxed command in a folder granted for commands", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const projectFile = path.join(project, "README.md");
    await fs.writeFile(projectFile, "readme");
    const workspaceHost = await import("@agentlink/workspace-host");
    const launchedRoots: Array<string | undefined> = [];
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: ({ grantedRoot }) => {
        launchedRoots.push(grantedRoot);
        return workspaceHost.createLocalWorkspaceExecutionBackend();
      },
    });
    const revokeCommandRoot = vi.spyOn(sandbox, "revokeCommandRoot");
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (completionParams.length === 1) {
        return {
          text: "",
          toolCalls: [
            {
              id: "granted-run",
              name: "execute_command",
              input: {
                command: "printf distinctive-granted-77 > granted.txt",
                cwd: project,
              },
            },
          ],
        };
      }
      return { text: "Done.", toolCalls: [] };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const grantRequest = (body: unknown) =>
      fetch(`${harness.helperBase}/api/ask-agent/read-grants`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });

    try {
      // Only this machine can add grants; paired LAN and phone clients cannot.
      const written: { status?: number; body?: string } = {};
      await (
        harness.helper as unknown as {
          handleAskAgentReadGrantAddRequest(
            req: unknown,
            res: unknown,
          ): Promise<void>;
        }
      ).handleAskAgentReadGrantAddRequest(
        { socket: { remoteAddress: "192.168.50.20" } },
        {
          writeHead: (status: number) => {
            written.status = status;
          },
          end: (body: string) => {
            written.body = body;
          },
        },
      );
      expect(written.status).toBe(403);
      expect(written.body).toContain("grant_requires_this_machine");

      const invalid = await grantRequest({
        path: project,
        confirm: true,
        access: "everything",
      });
      expect(invalid.status).toBe(400);

      // `~` means this user's home folder; relative paths are refused, and
      // a missing folder says which path it looked for.
      const homeFolder = await fs.mkdtemp(
        path.join(testHome.directory, "tilde-"),
      );
      const tilde = await grantRequest({
        path: `~/${path.basename(homeFolder)}`,
        confirm: true,
        access: "read",
      });
      expect(tilde.status).toBe(200);
      const tildeGrants = (await tilde.json()) as {
        grants: Array<{ id: string; rootPath: string }>;
      };
      const homeFolderReal = await fs.realpath(homeFolder);
      const tildeGrant = tildeGrants.grants.find(
        (grant) => grant.rootPath === homeFolderReal,
      );
      expect(tildeGrant).toBeDefined();
      // Keep the later grant-count assertions about the project only.
      await fetch(`${harness.helperBase}/api/ask-agent/read-grants/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ id: tildeGrant!.id }),
      });
      const relative = await grantRequest({
        path: "some/relative/folder",
        confirm: true,
        access: "read",
      });
      expect(relative.status).toBe(400);
      expect(await relative.text()).toContain("path_not_absolute");
      const missing = await grantRequest({
        path: "~/definitely-missing-folder-for-grant-test",
        confirm: true,
        access: "read",
      });
      expect(missing.status).toBe(404);
      expect(await missing.text()).toContain(
        "definitely-missing-folder-for-grant-test does not exist",
      );

      const fileGrant = await grantRequest({
        path: projectFile,
        confirm: true,
        access: "commands",
      });
      expect(fileGrant.status).toBe(400);
      await expect(fileGrant.json()).resolves.toMatchObject({
        error: "commands_grant_requires_directory",
      });
      const tooBroad = await grantRequest({
        path: os.homedir(),
        confirm: true,
        access: "commands",
      });
      expect(tooBroad.status).toBe(400);

      const grant = await grantRequest({
        path: project,
        confirm: true,
        access: "commands",
      });
      expect(grant.ok).toBe(true);
      const grantBody = (await grant.json()) as {
        snapshot: {
          ui: {
            readGrants: Array<{
              id: string;
              rootPath: string;
              access?: string;
            }>;
          };
        };
      };
      expect(grantBody.snapshot.ui.readGrants).toEqual([
        expect.objectContaining({ rootPath: project, access: "commands" }),
      ]);

      const sendPromise = fetch(`${harness.helperBase}/api/ask-agent/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify({ text: "Write a file in my project" }),
      });
      let approvalId = "";
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval).toMatchObject({
          kind: "command",
          command: "printf distinctive-granted-77 > granted.txt",
          cwd: project,
          // The macOS sandbox still allows connections to local services.
          commandSandbox: { writableRoot: project, network: "loopback" },
        });
        approvalId = String(body.snapshot.ui.approval?.id);
      });
      expect(approvalId).toMatch(/^ask-agent-command-/);
      // Nothing runs before the user approves.
      await expect(
        fs.stat(path.join(project, "granted.txt")),
      ).rejects.toThrow();
      expect(completionParams[0]?.additionalInstructions).toContain(
        `- ${project}`,
      );

      const approval = await fetch(
        `${harness.helperBase}/api/ask-agent/approval`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify({ id: approvalId, decision: "run-once" }),
        },
      );
      expect(approval.ok).toBe(true);
      expect((await sendPromise).ok).toBe(true);
      expect(await fs.readFile(path.join(project, "granted.txt"), "utf8")).toBe(
        "distinctive-granted-77",
      );
      expect(launchedRoots).toContain(project);

      const grantId = grantBody.snapshot.ui.readGrants[0]!.id;
      const revoke = await fetch(
        `${harness.helperBase}/api/ask-agent/read-grants/revoke`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: harness.cookie,
          },
          body: JSON.stringify({ id: grantId }),
        },
      );
      expect(revoke.ok).toBe(true);
      expect(revokeCommandRoot).toHaveBeenCalledWith(project);

      // A folder holding other repositories cannot be granted for commands,
      // because the sandbox only protects the top-level Git metadata.
      await fs.mkdir(path.join(project, "inner", ".git"), { recursive: true });
      const nested = await grantRequest({
        path: project,
        confirm: true,
        access: "commands",
      });
      expect(nested.status).toBe(400);
      await expect(nested.json()).resolves.toMatchObject({
        error: "commands_grant_contains_repositories",
        message: expect.stringContaining("read_commands"),
      });
      // Read-only commands cannot write inside the folder, so a folder of
      // repositories can be granted that way.
      const readOnlyGrant = await grantRequest({
        path: project,
        confirm: true,
        access: "read_commands",
      });
      expect(readOnlyGrant.status).toBe(200);
      const readOnlyBody = (await readOnlyGrant.json()) as {
        grants: Array<{ id: string; rootPath: string; access?: string }>;
      };
      const readOnlyEntry = readOnlyBody.grants.find(
        (candidate) => candidate.rootPath === project,
      );
      expect(readOnlyEntry).toMatchObject({ access: "read_commands" });
      expect(readOnlyEntry).not.toHaveProperty("editsWithoutAsking");
      revokeCommandRoot.mockClear();
      expect(
        (
          await fetch(
            `${harness.helperBase}/api/ask-agent/read-grants/revoke`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Cookie: harness.cookie,
              },
              body: JSON.stringify({ id: readOnlyEntry!.id }),
            },
          )
        ).ok,
      ).toBe(true);
      expect(revokeCommandRoot).toHaveBeenCalledWith(project);

      // A granted path later replaced by a symlink no longer applies.
      const movable = path.join(project, "inner");
      await fs.rm(path.join(movable, ".git"), { recursive: true });
      expect(
        (
          await grantRequest({
            path: movable,
            confirm: true,
            access: "commands",
          })
        ).ok,
      ).toBe(true);
      const commandRoots = () =>
        (
          harness.helper as unknown as {
            askAgentCommandRoots(): Promise<string[]>;
          }
        ).askAgentCommandRoots();
      expect(await commandRoots()).toEqual([movable]);
      await fs.rename(movable, `${movable}-moved`);
      await fs.symlink(sandboxRoot, movable);
      expect(await commandRoots()).toEqual([]);
    } finally {
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it("saves command rules from this machine and honours Approve for Me", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const workspaceHost = await import("@agentlink/workspace-host");
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: () =>
        workspaceHost.createLocalWorkspaceExecutionBackend(),
    });
    const commands = [
      "printf one > one.txt",
      "printf two > two.txt",
      "touch three.txt",
    ];
    let calls = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      calls += 1;
      if (toolMessages?.length) return { text: "Done.", toolCalls: [] };
      const command = commands.shift()!;
      return {
        text: "",
        toolCalls: [
          {
            id: `rule-run-${calls}`,
            name: "execute_command",
            input: { command, cwd: project },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });
    const send = (text: string) => post("/api/ask-agent/send", { text });
    /** Call a route handler as a paired LAN client would reach it. */
    const fromLan = async (handler: string, body: unknown) => {
      const written: { status?: number; body?: string } = {};
      const req = Object.assign(Readable.from([JSON.stringify(body)]), {
        socket: { remoteAddress: "192.168.50.20" },
        headers: { "content-type": "application/json" },
      });
      await (
        harness.helper as unknown as Record<
          string,
          (req: unknown, res: unknown) => Promise<void>
        >
      )[handler]!.call(harness.helper, req, {
        writeHead: (status: number) => {
          written.status = status;
        },
        end: (text: string) => {
          written.body = text;
        },
      });
      return written;
    };
    const pendingApproval = async () => {
      let approval: Record<string, unknown> | null = null;
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval?.kind).toBe("command");
        approval = body.snapshot.ui.approval;
      });
      return approval!;
    };

    try {
      expect(
        (
          await post("/api/ask-agent/read-grants", {
            path: project,
            confirm: true,
            access: "commands",
          })
        ).ok,
      ).toBe(true);

      const first = send("Write one");
      const approval = await pendingApproval();
      expect(approval.subCommands).toEqual([
        { command: "printf one > one.txt" },
      ]);
      const rule = {
        pattern: "printf",
        mode: "prefix",
        decision: "allow",
        scope: "project",
      };
      // A paired LAN or phone client can run the command but not save rules.
      const lanRules = await fromLan("handleAskAgentApprovalRequest", {
        id: approval.id,
        decision: "run-once",
        rules: [rule],
      });
      expect(lanRules.status).toBe(403);
      expect(lanRules.body).toContain("command_rules_require_this_machine");

      expect(
        (
          await post("/api/ask-agent/approval", {
            id: approval.id,
            decision: "run-once",
            rules: [rule],
          })
        ).ok,
      ).toBe(true);
      expect((await first).ok).toBe(true);
      expect(await fs.readFile(path.join(project, "one.txt"), "utf8")).toBe(
        "one",
      );

      // The saved folder rule runs the next printf without a card.
      const second = await send("Write two");
      const secondBody = (await second.json()) as {
        snapshot: {
          ui: {
            approval: unknown;
            commandPolicy: {
              approveForMe: boolean;
              rules: Array<{ id: string; pattern: string; root?: string }>;
            };
          };
        };
      };
      expect(await fs.readFile(path.join(project, "two.txt"), "utf8")).toBe(
        "two",
      );
      expect(secondBody.snapshot.ui.commandPolicy.rules).toEqual([
        expect.objectContaining({ pattern: "printf", root: project }),
      ]);

      // Only this machine can turn Approve for Me on. Turning it on while a
      // card is open runs that command, as in VS Code.
      const third = send("Touch three");
      await pendingApproval();
      const lanApproveForMe = await fromLan(
        "handleAskAgentCommandPolicyRequest",
        { approveForMe: true },
      );
      expect(lanApproveForMe.status).toBe(403);
      const enabled = await post("/api/ask-agent/command-policy", {
        approveForMe: true,
      });
      expect(enabled.ok).toBe(true);
      await expect(enabled.json()).resolves.toMatchObject({
        snapshot: { ui: { commandPolicy: { approveForMe: true } } },
      });
      expect((await third).ok).toBe(true);
      await expect(
        fs.stat(path.join(project, "three.txt")),
      ).resolves.toBeTruthy();

      // Any client can narrow access again.
      const lanOff = await fromLan("handleAskAgentCommandPolicyRequest", {
        approveForMe: false,
      });
      expect(lanOff.status).toBe(200);
      const removed = await fromLan("handleAskAgentCommandRuleRemoveRequest", {
        id: secondBody.snapshot.ui.commandPolicy.rules[0]!.id,
      });
      expect(removed.status).toBe(200);
      expect(removed.body).toContain('"rules":[]');

      // A Forbidden rule saved on the card also stops an edited command.
      commands.push("printf four > four.txt");
      const fourth = send("Write four");
      const card = await pendingApproval();
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: card.id,
            decision: "run-once",
            editedCommand: "touch evil.txt",
            rules: [
              {
                pattern: "touch",
                mode: "prefix",
                decision: "forbidden",
                scope: "session",
              },
            ],
          })
        ).ok,
      ).toBe(true);
      expect((await fourth).ok).toBe(true);
      await expect(fs.stat(path.join(project, "evil.txt"))).rejects.toThrow();
      await expect(fs.stat(path.join(project, "four.txt"))).rejects.toThrow();
    } finally {
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it("approves unsandboxed commands only on this machine and asks per network destination", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const workspaceHost = await import("@agentlink/workspace-host");
    const networkAnswers: string[] = [];
    const launchModes: Array<string | undefined> = [];
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: ({ mode, onNetworkRequest }) => {
        const local = workspaceHost.createLocalWorkspaceExecutionBackend();
        return {
          launchProcess: (launch) => {
            launchModes.push(mode);
            if (!onNetworkRequest) return local.launchProcess(launch);
            // Hold the command until the proxy's destination is answered.
            const answered = onNetworkRequest(
              {
                requestId: "net-1",
                host: "registry.npmjs.org",
                protocol: "https",
                port: 443,
                address: "104.16.0.1",
                family: 4,
                dnsAnswers: [{ address: "104.16.0.1", family: 4 }],
                destinationClass: "public",
              },
              launch.request,
            ).then((answer) => {
              networkAnswers.push(answer);
              return local.launchProcess(launch);
            });
            return {
              pid: undefined,
              started: answered.then((handle) => handle.started),
              exited: answered.then((handle) => handle.exited),
              signal: (signal) => {
                void answered.then((handle) => handle.signal(signal));
                return true;
              },
            };
          },
        };
      },
    });
    const calls: Array<Record<string, unknown>> = [
      {
        command: "touch escalated.txt",
        cwd: project,
        sandbox_permissions: "require_escalated",
        reason: "needs host access",
      },
      {
        command: "touch fetched.txt",
        cwd: project,
        sandbox_permissions: "require_managed_network",
        reason: "download",
      },
    ];
    let call = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      if (toolMessages?.length) return { text: "Done.", toolCalls: [] };
      call += 1;
      return {
        text: "",
        toolCalls: [
          { id: `esc-${call}`, name: "execute_command", input: calls.shift()! },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });
    const fromLan = async (handler: string, body: unknown) => {
      const written: { status?: number; body?: string } = {};
      const req = Object.assign(Readable.from([JSON.stringify(body)]), {
        socket: { remoteAddress: "192.168.50.20" },
        headers: { "content-type": "application/json" },
      });
      await (
        harness.helper as unknown as Record<
          string,
          (req: unknown, res: unknown) => Promise<void>
        >
      )[handler]!.call(harness.helper, req, {
        writeHead: (status: number) => {
          written.status = status;
        },
        end: (text: string) => {
          written.body = text;
        },
      });
      return written;
    };
    const pendingApproval = async (kind: string) => {
      let approval: Record<string, unknown> | null = null;
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval?.kind).toBe(kind);
        approval = body.snapshot.ui.approval;
      });
      return approval!;
    };

    try {
      expect(
        (
          await post("/api/ask-agent/read-grants", {
            path: project,
            confirm: true,
            access: "commands",
          })
        ).ok,
      ).toBe(true);
      // Approve for Me never approves running outside the sandbox.
      expect(
        (await post("/api/ask-agent/command-policy", { approveForMe: true }))
          .ok,
      ).toBe(true);

      const escalated = post("/api/ask-agent/send", { text: "Escalate" });
      const card = await pendingApproval("command");
      expect(card).toMatchObject({
        reason: "needs host access",
        commandSandbox: {
          writableRoot: project,
          network: "full",
          unsandboxed: true,
        },
      });
      expect(card.subCommands).toBeUndefined();
      // A phone or LAN client sees the card but cannot run it.
      const lanRun = await fromLan("handleAskAgentApprovalRequest", {
        id: card.id,
        decision: "run-once",
      });
      expect(lanRun.status).toBe(403);
      expect(lanRun.body).toContain(
        "unsandboxed_command_requires_this_machine",
      );
      const lanEdit = await fromLan("handleAskAgentApprovalRequest", {
        id: card.id,
        decision: "edit",
        editedCommand: "touch other.txt",
      });
      expect(lanEdit.status).toBe(403);
      // Nor can a relayed (data-plane) approve.
      const dataPlane = harness.helper as unknown as {
        executeAskAgentApprovalCommand(params: {
          requestId: string;
          decision: "approve" | "reject";
        }): Promise<void>;
      };
      await expect(
        dataPlane.executeAskAgentApprovalCommand({
          requestId: String(card.id),
          decision: "approve",
        }),
      ).rejects.toThrow("unsandboxed_command_requires_this_machine");
      await expect(
        fs.stat(path.join(project, "escalated.txt")),
      ).rejects.toThrow();
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: card.id,
            decision: "run-once",
          })
        ).ok,
      ).toBe(true);
      expect((await escalated).ok).toBe(true);
      await expect(
        fs.stat(path.join(project, "escalated.txt")),
      ).resolves.toBeTruthy();
      expect(launchModes).toEqual(["unsandboxed"]);

      // Approve for Me runs the network command; its destination still asks.
      const fetched = post("/api/ask-agent/send", { text: "Fetch" });
      const network = await pendingApproval("network");
      expect(network.managedNetwork).toMatchObject({
        host: "registry.npmjs.org",
        port: 443,
        command: "touch fetched.txt",
        cwd: project,
        reason: "download",
      });
      const lanRule = await fromLan("handleAskAgentApprovalRequest", {
        id: network.id,
        decision: "allow-global",
      });
      expect(lanRule.status).toBe(403);
      expect(lanRule.body).toContain("destination_rules_require_this_machine");
      expect(
        (network.managedNetwork as { commandId: string }).commandId,
      ).not.toBe("net-1");
      // A relayed phone approve allows this one connection.
      await dataPlane.executeAskAgentApprovalCommand({
        requestId: String(network.id),
        decision: "approve",
      });
      expect((await fetched).ok).toBe(true);
      expect(networkAnswers).toEqual(["allow-once"]);
      expect(launchModes).toEqual(["unsandboxed", "network"]);
      await expect(
        fs.stat(path.join(project, "fetched.txt")),
      ).resolves.toBeTruthy();
    } finally {
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it("grants folders the agent asks for on a card, with existing folders approved only on this machine", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const homeReal = await fs.realpath(os.homedir());
    const taskName = `task-${Date.now()}`;
    const newFolder = path.join(homeReal, "AgentLink", taskName);
    const workspaceHost = await import("@agentlink/workspace-host");
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: () =>
        workspaceHost.createLocalWorkspaceExecutionBackend(),
    });
    const calls: Array<Record<string, unknown>> = [
      { path: `~/AgentLink/${taskName}`, create: true, reason: "keep it" },
      { path: project, access: "commands", reason: "fix the build" },
      { path: project, access: "read", reason: "again" },
      { path: "/opt/agentlink-new-folder", create: true, reason: "nope" },
      { path: `~/AgentLink/${taskName}-raced`, create: true, reason: "race" },
      { path: `~/AgentLink/${taskName}-toggled`, create: true, reason: "on" },
      { path: `~/AgentLink/${taskName}-auto`, create: true, reason: "auto" },
      { path: sandboxRoot, access: "read", reason: "existing" },
    ];
    const racedFolder = `${newFolder}-raced`;
    const toggledFolder = `${newFolder}-toggled`;
    const autoFolder = `${newFolder}-auto`;
    const toolResults: string[] = [];
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    let call = 0;
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.toolMessages?.length) {
        toolResults.push(JSON.stringify(params.toolMessages));
        return { text: "Done.", toolCalls: [] };
      }
      call += 1;
      return {
        text: "",
        toolCalls: [
          {
            id: `access-${call}`,
            name: "request_folder_access",
            input: calls.shift()!,
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });
    const fromLan = async (body: unknown) => {
      const written: { status?: number; body?: string } = {};
      const req = Object.assign(Readable.from([JSON.stringify(body)]), {
        socket: { remoteAddress: "192.168.50.20" },
        headers: { "content-type": "application/json" },
      });
      await (
        harness.helper as unknown as Record<
          string,
          (req: unknown, res: unknown) => Promise<void>
        >
      ).handleAskAgentApprovalRequest!.call(harness.helper, req, {
        writeHead: (status: number) => {
          written.status = status;
        },
        end: (text: string) => {
          written.body = text;
        },
      });
      return written;
    };
    const pendingCard = async () => {
      let approval: Record<string, unknown> | null = null;
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval?.kind).toBe("write");
        approval = body.snapshot.ui.approval;
      });
      return approval!;
    };
    const grants = async () =>
      (
        (await (
          await fetch(`${harness.helperBase}/api/ask-agent/read-grants`, {
            headers: { Cookie: harness.cookie },
          })
        ).json()) as { grants: Array<{ rootPath: string; access: string }> }
      ).grants;

    try {
      // A new folder under ~/AgentLink: any signed-in device can approve.
      const created = post("/api/ask-agent/send", { text: "Keep it" });
      const newCard = await pendingCard();
      expect(newCard.filePath).toBe(`~/AgentLink/${taskName}`);
      expect(String(newCard.detail)).toContain("keep it");
      expect(String(newCard.detail)).not.toContain("Only the computer");
      expect(
        (await fromLan({ id: newCard.id, decision: "accept" })).status,
      ).toBe(200);
      expect((await created).ok).toBe(true);
      expect(toolResults.at(-1)).toContain("granted");
      expect((await fs.stat(newFolder)).isDirectory()).toBe(true);
      expect(await grants()).toContainEqual(
        expect.objectContaining({
          rootPath: newFolder,
          access: "commands",
          editsWithoutAsking: true,
        }),
      );
      // Approving the folder approves editing in it: no card per write.
      const decideEdit = (filePath: string) =>
        (
          harness.helper as unknown as {
            requestAskAgentEditApproval(proposal: unknown): Promise<{
              decision: string;
            }>;
          }
        ).requestAskAgentEditApproval({
          sessionId: "s",
          toolName: "write_file",
          path: filePath,
          root: newFolder,
          operation: "created",
          diff: "+hi",
          protected: false,
          signal: new AbortController().signal,
        });
      expect(
        (await decideEdit(path.join(newFolder, "print-date.sh"))).decision,
      ).toBe("run");
      // Turned off from Manage access, edits ask again.
      const grantId = (
        (await grants()) as Array<{ id?: string; rootPath: string }>
      ).find((grant) => grant.rootPath === newFolder)!.id;
      expect(
        (
          await post("/api/ask-agent/read-grants/edits", {
            id: grantId,
            enabled: false,
          })
        ).ok,
      ).toBe(true);
      expect(await grants()).toContainEqual(
        expect.objectContaining({
          rootPath: newFolder,
          editsWithoutAsking: false,
        }),
      );
      expect(completionParams[0]?.tools?.map((tool) => tool.name)).toContain(
        "request_folder_access",
      );

      // An existing folder: other devices can only reject.
      const existing = post("/api/ask-agent/send", { text: "Fix it" });
      const existingCard = await pendingCard();
      expect(String(existingCard.detail)).toContain("Only the computer");
      const lan = await fromLan({ id: existingCard.id, decision: "accept" });
      expect(lan.status).toBe(403);
      expect(lan.body).toContain("grant_requires_this_machine");
      await expect(
        (
          harness.helper as unknown as {
            executeAskAgentApprovalCommand(params: {
              requestId: string;
              decision: "approve" | "reject";
            }): Promise<void>;
          }
        ).executeAskAgentApprovalCommand({
          requestId: String(existingCard.id),
          decision: "approve",
        }),
      ).rejects.toThrow("grant_requires_this_machine");
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: existingCard.id,
            decision: "accept",
          })
        ).ok,
      ).toBe(true);
      expect((await existing).ok).toBe(true);
      expect(await grants()).toContainEqual(
        expect.objectContaining({
          rootPath: project,
          access: "commands",
          editsWithoutAsking: true,
        }),
      );

      // Already covered: no card.
      expect((await post("/api/ask-agent/send", { text: "Again" })).ok).toBe(
        true,
      );
      expect(toolResults.at(-1)).toContain("already_granted");

      // New folders only inside the home folder.
      expect((await post("/api/ask-agent/send", { text: "Nope" })).ok).toBe(
        true,
      );
      expect(toolResults.at(-1)).toContain("create_outside_home");

      // A "new" folder that appears (with contents) while the card is open is
      // not created or granted: a phone may approve only empty new folders.
      const raced = post("/api/ask-agent/send", { text: "Race" });
      const racedCard = await pendingCard();
      await fs.mkdir(racedFolder);
      await fs.writeFile(path.join(racedFolder, "secret.txt"), "x");
      expect(
        (await fromLan({ id: racedCard.id, decision: "accept" })).status,
      ).toBe(200);
      expect((await raced).ok).toBe(true);
      expect(toolResults.at(-1)).toContain("path_changed");
      expect(
        (await grants()).some((grant) => grant.rootPath === racedFolder),
      ).toBe(false);

      // Opening the scratch folder opens a window, so only from this computer.
      const opened: { status?: number; body?: string } = {};
      await (
        harness.helper as unknown as Record<
          string,
          (req: unknown, res: unknown) => Promise<void>
        >
      ).handleAskAgentScratchFolderOpenRequest!.call(
        harness.helper,
        { socket: { remoteAddress: "192.168.50.20" }, headers: {} },
        {
          writeHead: (status: number) => {
            opened.status = status;
          },
          end: (text: string) => {
            opened.body = text;
          },
        },
      );
      expect(opened.status).toBe(403);
      expect(opened.body).toContain("open_requires_this_machine");

      // Turning Approve for Me on while a new-folder card is open approves it.
      const toggled = post("/api/ask-agent/send", { text: "Toggle" });
      await pendingCard();
      expect(
        (await post("/api/ask-agent/command-policy", { approveForMe: true }))
          .ok,
      ).toBe(true);
      expect((await toggled).ok).toBe(true);
      expect(toolResults.at(-1)).toContain("granted");
      expect((await fs.stat(toggledFolder)).isDirectory()).toBe(true);

      // With Approve for Me on, a new ~/AgentLink folder needs no card.
      expect((await post("/api/ask-agent/send", { text: "Auto" })).ok).toBe(
        true,
      );
      expect(toolResults.at(-1)).toContain("granted");
      expect((await fs.stat(autoFolder)).isDirectory()).toBe(true);
      expect(await grants()).toContainEqual(
        expect.objectContaining({ rootPath: autoFolder, access: "commands" }),
      );

      // An existing folder still asks.
      const existingAgain = post("/api/ask-agent/send", { text: "Existing" });
      const existingAgainCard = await pendingCard();
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: existingAgainCard.id,
            decision: "reject",
          })
        ).ok,
      ).toBe(true);
      expect((await existingAgain).ok).toBe(true);
      expect(toolResults.at(-1)).toContain("rejected_by_user");
    } finally {
      await sandbox.dispose();
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
      await fs.rm(newFolder, { recursive: true, force: true });
      await fs.rm(racedFolder, { recursive: true, force: true });
      await fs.rm(toggledFolder, { recursive: true, force: true });
      await fs.rm(autoFolder, { recursive: true, force: true });
    }
  });

  it("shows a background command's card with its time limit and offers close_terminals", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const workspaceHost = await import("@agentlink/workspace-host");
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: () =>
        workspaceHost.createLocalWorkspaceExecutionBackend(),
    });
    const completionParams: BrowserGatewayAskAgentCompletionParams[] = [];
    const toolResults: string[] = [];
    const modelClient = makeAskAgentToolLoopClient(async (params) => {
      completionParams.push(params);
      if (params.toolMessages?.length) {
        toolResults.push(JSON.stringify(params.toolMessages));
        return { text: "Started.", toolCalls: [] };
      }
      return {
        text: "",
        toolCalls: [
          {
            id: "bg-1",
            name: "execute_command",
            input: {
              command: "sleep 30",
              cwd: project,
              background: true,
              timeoutMs: 5_400_000,
            },
          },
        ],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });

    try {
      expect(
        (
          await post("/api/ask-agent/read-grants", {
            path: project,
            confirm: true,
            access: "commands",
          })
        ).ok,
      ).toBe(true);
      const sent = post("/api/ask-agent/send", { text: "Start the server" });
      let card: Record<string, unknown> | null = null;
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval?.kind).toBe("command");
        card = body.snapshot.ui.approval;
      });
      expect(card!.commandSandbox).toMatchObject({
        writableRoot: project,
        background: true,
        timeoutMs: 5_400_000,
      });
      const toolNames =
        completionParams[0]?.tools?.map((tool) => tool.name) ?? [];
      expect(toolNames).toContain("get_terminal_output");
      // close_terminals is deferred behind find_native_tools, as in VS Code.
      expect(
        completionParams[0]?.tools?.find(
          (tool) => tool.name === "find_native_tools",
        )?.description,
      ).toContain("close_terminals");
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: card!.id,
            decision: "run-once",
          })
        ).ok,
      ).toBe(true);
      expect((await sent).ok).toBe(true);
      expect(toolResults[0]).toContain("background");
      expect(toolResults[0]).toContain("running");
    } finally {
      await sandbox.dispose();
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it("edits granted-folder files on a diff card, with instruction files approved only on this machine", async () => {
    const sandboxRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-ask-agent-sandbox-"),
    );
    const project = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), ".tmp-ask-agent-project-")),
    );
    const notes = path.join(project, "notes.txt");
    await fs.writeFile(notes, "alpha\nbeta\n");
    const hash = createHash("sha256").update("alpha\nbeta\n").digest("hex");
    const workspaceHost = await import("@agentlink/workspace-host");
    const sandbox = new AskAgentSandboxWorkspace({
      rootDirectory: sandboxRoot,
      extensionRoot: sandboxRoot,
      platform: "darwin",
      homeDirectory: "/Users/example",
      createProcessLauncher: () =>
        workspaceHost.createLocalWorkspaceExecutionBackend(),
    });
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [
      { name: "read_file", input: { path: notes } },
      {
        name: "apply_diff",
        input: {
          path: notes,
          diff: "<<<<<<< SEARCH\nbeta\n======= DIVIDER =======\nBETA\n>>>>>>> REPLACE",
          expectedContentHash: hash,
        },
      },
      {
        name: "write_file",
        input: {
          path: path.join(project, "AGENTS.md"),
          content: "be nice",
          expectedAbsent: true,
        },
      },
      {
        name: "write_file",
        input: {
          path: path.join(project, "auto.txt"),
          content: "auto",
          expectedAbsent: true,
        },
      },
    ];
    const toolResults: string[] = [];
    let call = 0;
    const modelClient = makeAskAgentToolLoopClient(async ({ toolMessages }) => {
      if (toolMessages?.length) {
        toolResults.push(JSON.stringify(toolMessages));
        return { text: "Done.", toolCalls: [] };
      }
      call += 1;
      const next = calls.shift()!;
      return {
        text: "",
        toolCalls: [{ id: `edit-${call}`, name: next.name, input: next.input }],
      };
    });
    const harness = await makeAskAgentToolLoopTestHarness({
      modelClient,
      askAgentSandbox: sandbox,
    });
    helper = harness.helper;
    servers.push(harness.helperServer);
    const post = (route: string, body: unknown) =>
      fetch(`${harness.helperBase}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: harness.cookie },
        body: JSON.stringify(body),
      });
    const fromLan = async (handler: string, body: unknown) => {
      const written: { status?: number; body?: string } = {};
      const req = Object.assign(Readable.from([JSON.stringify(body)]), {
        socket: { remoteAddress: "192.168.50.20" },
        headers: { "content-type": "application/json" },
      });
      await (
        harness.helper as unknown as Record<
          string,
          (req: unknown, res: unknown) => Promise<void>
        >
      )[handler]!.call(harness.helper, req, {
        writeHead: (status: number) => {
          written.status = status;
        },
        end: (text: string) => {
          written.body = text;
        },
      });
      return written;
    };
    const pendingApproval = async () => {
      let approval: Record<string, unknown> | null = null;
      await waitForExpectation(async () => {
        const session = await fetch(
          `${harness.helperBase}/api/ask-agent/session`,
          { headers: { Cookie: harness.cookie } },
        );
        const body = (await session.json()) as {
          snapshot: { ui: { approval: Record<string, unknown> | null } };
        };
        expect(body.snapshot.ui.approval?.kind).toBe("write");
        approval = body.snapshot.ui.approval;
      });
      return approval!;
    };

    try {
      expect(
        (
          await post("/api/ask-agent/read-grants", {
            path: project,
            confirm: true,
            access: "commands",
          })
        ).ok,
      ).toBe(true);

      // read_file reports the baseline edits need.
      expect((await post("/api/ask-agent/send", { text: "Read" })).ok).toBe(
        true,
      );
      expect(toolResults[0]).toContain(hash);

      // An ordinary edit shows its diff and any signed-in client can apply it.
      const edited = post("/api/ask-agent/send", { text: "Edit" });
      const card = await pendingApproval();
      expect(card).toMatchObject({
        filePath: notes,
        writeOperation: "modify",
      });
      expect(String(card.detail)).toContain("+BETA");
      const lanApply = await fromLan("handleAskAgentApprovalRequest", {
        id: card.id,
        decision: "accept",
      });
      expect(lanApply.status).toBe(200);
      expect((await edited).ok).toBe(true);
      expect(await fs.readFile(notes, "utf8")).toBe("alpha\nBETA\n");

      // Instruction files always ask, even with Approve for Me on, and
      // only this machine can approve them.
      expect(
        (await post("/api/ask-agent/command-policy", { approveForMe: true }))
          .ok,
      ).toBe(true);
      const instructions = post("/api/ask-agent/send", { text: "Instruct" });
      const protectedCard = await pendingApproval();
      expect(String(protectedCard.detail)).toContain(
        "Only the computer running AgentLink can approve",
      );
      const lanProtected = await fromLan("handleAskAgentApprovalRequest", {
        id: protectedCard.id,
        decision: "accept",
      });
      expect(lanProtected.status).toBe(403);
      expect(lanProtected.body).toContain(
        "protected_edit_requires_this_machine",
      );
      const dataPlane = harness.helper as unknown as {
        executeAskAgentApprovalCommand(params: {
          requestId: string;
          decision: "approve" | "reject";
        }): Promise<void>;
      };
      await expect(
        dataPlane.executeAskAgentApprovalCommand({
          requestId: String(protectedCard.id),
          decision: "approve",
        }),
      ).rejects.toThrow("protected_edit_requires_this_machine");
      await expect(fs.stat(path.join(project, "AGENTS.md"))).rejects.toThrow();
      expect(
        (
          await post("/api/ask-agent/approval", {
            id: protectedCard.id,
            decision: "accept",
          })
        ).ok,
      ).toBe(true);
      expect((await instructions).ok).toBe(true);
      expect(await fs.readFile(path.join(project, "AGENTS.md"), "utf8")).toBe(
        "be nice",
      );

      // Approve for Me applies an ordinary new file without a card.
      expect((await post("/api/ask-agent/send", { text: "Auto" })).ok).toBe(
        true,
      );
      expect(await fs.readFile(path.join(project, "auto.txt"), "utf8")).toBe(
        "auto",
      );

      // Settings files with hidden secrets, and diffs too long to show in
      // full, are refused even with Approve for Me on.
      const settings = path.join(project, "settings.json");
      await fs.writeFile(settings, '{ "access_token": "real-secret" }');
      const decide = (
        harness.helper as unknown as {
          requestAskAgentEditApproval(proposal: unknown): Promise<{
            decision: string;
            reason?: string;
          }>;
        }
      ).requestAskAgentEditApproval.bind(harness.helper);
      const proposal = {
        sessionId: "s",
        toolName: "write_file",
        root: project,
        operation: "modified",
        protected: false,
        signal: new AbortController().signal,
      };
      const secrets = await decide({
        ...proposal,
        path: settings,
        diff: "-real-secret\n+[REDACTED]",
      });
      expect(secrets).toMatchObject({ decision: "deny" });
      expect(secrets.reason).toContain("edit_refused_secrets");
      expect(secrets.reason).not.toContain("real-secret");
      const large = await decide({
        ...proposal,
        path: path.join(project, "AGENTS.md"),
        protected: true,
        diff: "+x".repeat(60_000),
      });
      expect(large).toMatchObject({ decision: "deny" });
      expect(large.reason).toContain("edit_too_large_to_review");
    } finally {
      await fs.rm(sandboxRoot, { recursive: true, force: true });
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it("requires approval before launching an Ask Agent project handoff", async () => {
    const upstreamRequests: Array<{
      url: string;
      authorization?: string;
      body: unknown;
    }> = [];
    const upstream = http.createServer(async (req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      if (url === "/api/session/new" || url === "/api/send") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        upstreamRequests.push({
          url,
          authorization: req.headers.authorization,
          body: raw ? JSON.parse(raw) : {},
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: {
              session: { foreground: { sessionId: "project-session-1" } },
            },
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", url }));
    });
    servers.push(upstream);
    const upstreamPort = await waitForListening(upstream, 0);

    const registryDir = path.join(os.homedir(), ".agentlink");
    const registryPath = path.join(registryDir, "browser-gateways.json");
    await fs.mkdir(registryDir, { recursive: true });
    await fs.writeFile(
      registryPath,
      JSON.stringify([
        {
          instanceId: "instance-handoff",
          workspaceName: "AgentLink",
          workspacePath: "/workspace/agentlink",
          pid: process.pid,
          port: upstreamPort,
          url: `http://127.0.0.1:${upstreamPort}`,
          protocolVersion: 1,
          startedAt: new Date().toISOString(),
          authToken: "handoff-token",
        },
      ]),
      "utf-8",
    );

    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);
    helper = await createIsolatedHelper(
      {
        port: helperPort,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath,
      },
      helperServer,
    );
    helperServer.on("request", helper.handleRequest);
    await helper.start();
    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");

    const targets = await fetch(
      `${helperBase}/api/ask-agent/project-handoff/targets`,
      { headers: { Cookie: cookie } },
    );
    expect(targets.ok).toBe(true);
    const targetsJson = (await targets.json()) as {
      targets: Array<{ instanceId: string; workspaceName: string }>;
    };
    expect(targetsJson.targets).toEqual([
      expect.objectContaining({
        instanceId: "instance-handoff",
        workspaceName: "AgentLink",
      }),
    ]);

    const instruction = "Continue implementing the approved project slice.";
    const proposed = await fetch(
      `${helperBase}/api/ask-agent/project-handoff/propose`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          targetInstanceId: "instance-handoff",
          mode: "code",
          instruction,
        }),
      },
    );
    expect(proposed.ok).toBe(true);
    const proposedJson = (await proposed.json()) as {
      handoff: { id: string; status: string };
      snapshot: { ui: { projectHandoff: { id: string; status: string } } };
    };
    expect(proposedJson.handoff.status).toBe("pending");
    expect(proposedJson.snapshot.ui.projectHandoff).toMatchObject({
      id: proposedJson.handoff.id,
      status: "pending",
    });
    expect(upstreamRequests).toEqual([]);

    const stale = await fetch(
      `${helperBase}/api/ask-agent/project-handoff/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ id: "missing" }),
      },
    );
    expect(stale.status).toBe(404);
    expect(upstreamRequests).toEqual([]);

    const approved = await fetch(
      `${helperBase}/api/ask-agent/project-handoff/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ id: proposedJson.handoff.id }),
      },
    );
    expect(approved.ok).toBe(true);
    const approvedJson = (await approved.json()) as {
      snapshot: { ui: { projectHandoff: { status: string } } };
    };
    expect(approvedJson.snapshot.ui.projectHandoff.status).toBe("completed");
    expect(upstreamRequests).toEqual([
      {
        url: "/api/session/new",
        authorization: "Bearer handoff-token",
        body: { mode: "code" },
      },
      {
        url: "/api/send",
        authorization: "Bearer handoff-token",
        body: { text: instruction, sessionId: "project-session-1" },
      },
    ]);

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("hides a disconnected owner instance after same-workspace rollover", async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.url === "/api/instance-status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      res.writeHead(404).end();
    });
    servers.push(upstream);
    const upstreamPort = await waitForListening(upstream, 0);

    const registryDir = path.join(os.homedir(), ".agentlink");
    await fs.mkdir(registryDir, { recursive: true });
    const startedAt = new Date().toISOString();
    const instanceRecord = (instanceId: string, workspacePath: string) => ({
      instanceId,
      workspaceName: path.basename(workspacePath),
      workspacePath,
      pid: process.pid,
      port: upstreamPort,
      url: `http://127.0.0.1:${upstreamPort}`,
      protocolVersion: 1,
      startedAt,
      authToken: `${instanceId}-token`,
    });
    await fs.writeFile(
      path.join(registryDir, "browser-gateways.json"),
      JSON.stringify([
        instanceRecord("instance-old", "/workspace/repo"),
        instanceRecord("instance-new", "/workspace/repo"),
        instanceRecord("instance-legacy", "/workspace/legacy"),
      ]),
      "utf-8",
    );

    const extensionRootPath = await makeExtensionRoot();
    const helperPort = await getAvailablePort();
    const helperServer = http.createServer();
    servers.push(helperServer);
    helper = await createIsolatedHelper(
      {
        port: helperPort,
        helperVersion: "test-version",
        idleShutdownMs: 120_000,
        extensionRootPath,
      },
      helperServer,
    );
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;
    const root = await fetch(`${helperBase}/`);
    expect(root.ok).toBe(true);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");
    const internalHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${helper.getClientSharedSecret()}`,
    };
    const registerOwner = async (
      ownerId: string,
      ownerGenerationId: string,
      instanceId: string,
    ) =>
      fetch(`${helperBase}/internal/core-owners/register`, {
        method: "POST",
        headers: internalHeaders,
        body: JSON.stringify({
          ownerId,
          ownerKind: "vscode",
          displayName: "VS Code — Repo",
          scope: {
            kind: "workspace",
            workspaceId: "workspace-repo",
            displayName: "Repo",
          },
          ownerGenerationId,
          instanceId,
          processId: process.pid,
        }),
      });

    const oldOwner = await registerOwner(
      "owner-old",
      "generation-old",
      "instance-old",
    );
    expect(oldOwner.ok).toBe(true);
    const releaseOld = await fetch(`${helperBase}/internal/client/release`, {
      method: "POST",
      headers: internalHeaders,
      body: JSON.stringify({
        clientId: "client-old",
        ownerId: "owner-old",
        ownerGenerationId: "generation-old",
      }),
    });
    expect(releaseOld.ok).toBe(true);
    const newOwner = await registerOwner(
      "owner-new",
      "generation-new",
      "instance-new",
    );
    expect(newOwner.ok).toBe(true);

    const owners = await fetch(`${helperBase}/internal/core-owners`, {
      headers: internalHeaders,
    });
    expect(owners.ok).toBe(true);
    await expect(owners.json()).resolves.toMatchObject({
      owners: expect.arrayContaining([
        expect.objectContaining({
          owner: expect.objectContaining({ instanceId: "instance-old" }),
          status: "disconnected",
        }),
        expect.objectContaining({
          owner: expect.objectContaining({ instanceId: "instance-new" }),
          status: "connected",
        }),
      ]),
    });

    const instances = await fetch(
      `${helperBase}/api/instances?instanceId=instance-new`,
      { headers: { Cookie: cookie } },
    );
    expect(instances.ok).toBe(true);
    const body = (await instances.json()) as {
      currentInstanceId: string;
      instances: Array<{ instanceId: string }>;
    };
    expect(body.currentInstanceId).toBe("instance-new");
    expect(
      body.instances
        .map((instance) => instance.instanceId)
        .filter((instanceId) => instanceId.startsWith("instance-"))
        .sort(),
    ).toEqual(["instance-legacy", "instance-new"]);

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("proxies /api/ui-state and /events to selected instance", async () => {
    let resolveUpstreamEventClosed!: () => void;
    const upstreamEventClosed = new Promise<void>((resolve) => {
      resolveUpstreamEventClosed = resolve;
    });
    const upstream = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        expect(req.headers.authorization).toBe("Bearer token-a");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            kind: "awaiting_approval",
            label: "Approval",
            detail: "Awaiting response",
            sessionTitle: "Remote session",
            ...(req.headers["x-agentlink-include-workspace"] === "1"
              ? {
                  chatWorkspace: {
                    controllerEpoch: "epoch-a",
                    focusedTabId: "tab-1",
                    tabs: [
                      {
                        tabId: "tab-1",
                        label: "Chat 1",
                        sessionId: "session-1",
                        title: "Remote session",
                        status: "needs_input",
                        busy: true,
                        needsAttention: true,
                      },
                    ],
                  },
                }
              : {}),
          }),
        );
        return;
      }
      if (url === "/api/ui-state") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ui: {
              approval: null,
              question: null,
              questionProgress: null,
              recentEvents: [],
            },
            session: { sessions: [], foreground: null },
            background: [],
            diffs: [],
            theme: null,
          }),
        );
        return;
      }
      if (url === "/events") {
        res.once("close", resolveUpstreamEventClosed);
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write('event: snapshot\\ndata: {"ok":true}\\n\\n');
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found", url }));
    });
    servers.push(upstream);
    const upstreamPort = await waitForListening(upstream, 0);

    const registryDir = path.join(os.homedir(), ".agentlink");
    const registryPath = path.join(registryDir, "browser-gateways.json");
    await fs.mkdir(registryDir, { recursive: true });
    await fs.writeFile(
      registryPath,
      JSON.stringify([
        {
          instanceId: "instance-a",
          workspaceName: "Workspace A",
          workspacePath: "/workspace/a",
          pid: process.pid,
          port: upstreamPort,
          url: `http://127.0.0.1:${upstreamPort}`,
          protocolVersion: 1,
          startedAt: new Date().toISOString(),
          authToken: "token-a",
        },
      ]),
      "utf-8",
    );

    const extensionRootPath = await fs.mkdtemp(
      path.join(os.tmpdir(), ".tmp-helper-extension-root-"),
    );
    await fs.mkdir(path.join(extensionRootPath, "dist"), { recursive: true });
    await fs.mkdir(path.join(extensionRootPath, "media"), { recursive: true });
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.js"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "browser-gateway.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.css"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "dist", "codicon.ttf"),
      "",
      "utf-8",
    );
    await fs.writeFile(
      path.join(extensionRootPath, "media", "icon.png"),
      "",
      "utf-8",
    );

    const helperPort = 47201;
    const helperServer = http.createServer();
    servers.push(helperServer);

    const options: HelperRuntimeOptions = {
      port: helperPort,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();

    const helperBase = `http://127.0.0.1:${helperPort}`;

    const root = await fetch(`${helperBase}/`);
    expect(root.ok).toBe(true);
    const cookie = String(root.headers.get("set-cookie")?.split(";")[0] ?? "");

    const instances = await fetch(`${helperBase}/api/instances`, {
      headers: { Cookie: cookie },
    });
    expect(instances.ok).toBe(true);
    const instancesJson = (await instances.json()) as {
      currentInstanceId: string;
      instances: Array<{
        instanceId: string;
        theme?: unknown;
        status?: { kind: string; label: string; detail?: string };
        chatWorkspace?: { controllerEpoch: string; focusedTabId: string };
      }>;
    };
    expect(instancesJson).toHaveProperty("currentInstanceId");
    expect(typeof instancesJson.currentInstanceId).toBe("string");
    expect(Array.isArray(instancesJson.instances)).toBe(true);
    const instanceA = instancesJson.instances.find(
      (instance) => instance.instanceId === "instance-a",
    );
    expect(instanceA?.theme).toBeUndefined();
    expect(instanceA?.status).toEqual({
      kind: "awaiting_approval",
      label: "Approval",
      detail: "Awaiting response",
      sessionTitle: "Remote session",
    });
    expect(instanceA?.chatWorkspace).toMatchObject({
      controllerEpoch: "epoch-a",
      focusedTabId: "tab-1",
    });

    const missingInstance = await fetch(
      `${helperBase}/api/ui-state?instanceId=missing-instance`,
      { headers: { Cookie: cookie } },
    );
    expect(missingInstance.status).toBe(404);
    await expect(missingInstance.json()).resolves.toMatchObject({
      error: "instance_not_found",
    });

    const snapshot = await fetch(
      `${helperBase}/api/ui-state?instanceId=instance-a`,
      {
        headers: { Cookie: cookie },
      },
    );
    expect(snapshot.ok).toBe(true);
    const snapshotJson = (await snapshot.json()) as { ui?: unknown };
    expect(snapshotJson.ui).toBeTruthy();

    const sse = await fetch(`${helperBase}/events?instanceId=instance-a`, {
      headers: { Accept: "text/event-stream", Cookie: cookie },
    });
    expect(sse.ok).toBe(true);
    const reader = sse.body?.getReader();
    expect(reader).toBeTruthy();
    if (reader) {
      const first = await reader.read();
      const chunk = Buffer.from(first.value ?? new Uint8Array()).toString(
        "utf-8",
      );
      expect(chunk).toContain("event: snapshot");
      expect(helper.getLifecycleStateForTest()).toMatchObject({
        activeStreamCount: 1,
        livenessReasons: ["browser_stream"],
      });
      expect(helper.isIdleShutdownEligibleForTest(Date.now() + 120_001)).toBe(
        false,
      );
      const firstStop = helper.stop("test-stream-shutdown");
      const secondStop = helper.stop("duplicate-stream-shutdown");
      expect(secondStop).toBe(firstStop);
      await firstStop;
      helper = null;
      await expect(reader.read()).resolves.toMatchObject({ done: true });
      await upstreamEventClosed;
    }

    await fs.rm(extensionRootPath, { recursive: true, force: true });
  });

  it("coalesces concurrent and burst /api/instances fan-out requests", async () => {
    let statusRequests = 0;
    let releaseStatus!: () => void;
    let firstStatusStarted!: () => void;
    const statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    const statusStarted = new Promise<void>((resolve) => {
      firstStatusStarted = resolve;
    });

    const upstream = http.createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (url === "/api/instance-status") {
        statusRequests += 1;
        if (statusRequests === 1) {
          firstStatusStarted();
          void statusGate.then(() => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
          });
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ kind: "idle", label: "Idle" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(upstream);

    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    const upstreamPort = (upstream.address() as { port: number }).port;
    const instanceId = `instance-coalesce-${Date.now()}`;
    const registryDir = path.join(os.homedir(), ".agentlink");
    const registryPath = path.join(registryDir, "browser-gateways.json");
    await fs.mkdir(registryDir, { recursive: true });
    await fs.writeFile(
      registryPath,
      JSON.stringify([
        {
          instanceId,
          workspaceName: "Coalesce Workspace",
          workspacePath: "/tmp/coalesce",
          pid: process.pid,
          port: upstreamPort,
          url: `http://127.0.0.1:${upstreamPort}`,
          protocolVersion: 1,
          authToken: "token-coalesce",
          startedAt: new Date().toISOString(),
        },
      ]),
      "utf-8",
    );

    const extensionRootPath = await makeExtensionRoot();
    const helperServer = http.createServer();
    servers.push(helperServer);
    const options: HelperRuntimeOptions = {
      port: 0,
      helperVersion: "test-version",
      idleShutdownMs: 120_000,
      extensionRootPath,
    };
    helper = await createIsolatedHelper(options, helperServer);
    helperServer.on("request", helper.handleRequest);
    await helper.start();
    const helperPort = (helperServer.address() as { port: number }).port;
    const helperBase = `http://127.0.0.1:${helperPort}`;

    try {
      const root = await fetch(`${helperBase}/`);
      expect(root.ok).toBe(true);
      const cookie = String(
        root.headers.get("set-cookie")?.split(";")[0] ?? "",
      );

      const firstPromise = fetch(
        `${helperBase}/api/instances?instanceId=${encodeURIComponent(instanceId)}`,
        { headers: { Cookie: cookie } },
      );
      await statusStarted;
      const secondPromise = fetch(`${helperBase}/api/instances`, {
        headers: { Cookie: cookie },
      });
      releaseStatus();

      const [firstRes, secondRes] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);
      expect(firstRes.ok).toBe(true);
      expect(secondRes.ok).toBe(true);
      const firstBody = (await firstRes.json()) as {
        currentInstanceId: string;
        instances: Array<{ instanceId: string; status?: { kind: string } }>;
      };
      const secondBody = (await secondRes.json()) as {
        currentInstanceId: string;
        instances: Array<{ instanceId: string; status?: { kind: string } }>;
      };
      expect(firstBody.currentInstanceId).toBe(instanceId);
      expect(
        firstBody.instances.find((item) => item.instanceId === instanceId)
          ?.status?.kind,
      ).toBe("idle");
      expect(
        secondBody.instances.find((item) => item.instanceId === instanceId)
          ?.status?.kind,
      ).toBe("idle");
      expect(statusRequests).toBe(1);

      // Immediate burst request within TTL reuses the cached catalog without extra fan-out.
      const thirdRes = await fetch(
        `${helperBase}/api/instances?instanceId=${encodeURIComponent(instanceId)}`,
        { headers: { Cookie: cookie } },
      );
      expect(thirdRes.ok).toBe(true);
      expect(statusRequests).toBe(1);
    } finally {
      await fs.rm(extensionRootPath, { recursive: true, force: true });
    }
  });
});
