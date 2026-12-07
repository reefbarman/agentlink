export interface HelperRouteMatch<THandler extends string> {
  readonly handler: THandler;
}

interface HelperExactRoute<
  THandler extends string,
> extends HelperRouteMatch<THandler> {
  readonly method: string;
  readonly path: string;
}

export type AskAgentRouteHandler =
  | "markdownImage"
  | "session"
  | "sessions"
  | "sessionNew"
  | "sessionLoad"
  | "sessionDelete"
  | "sessionRename"
  | "sessionCopyFirstPrompt"
  | "events"
  | "models"
  | "productUpdates"
  | "productUpdateCheck"
  | "slashCommands"
  | "mcpConfig"
  | "mcpConfigServer"
  | "mcpConfigOpenRaw"
  | "mcpStatus"
  | "mcpRefresh"
  | "mcpReauthenticate"
  | "mcpManagerOperation"
  | "question"
  | "questionProgress"
  | "formElicitation"
  | "memory"
  | "memoryClear"
  | "autonomousMemoryHealth"
  | "autonomousMemoryActivity"
  | "autonomousMemoryQuery"
  | "autonomousMemoryDetail"
  | "autonomousMemoryManage"
  | "autonomousMemoryClear"
  | "autonomousMemoryExport"
  | "autonomousMemoryImport"
  | "log"
  | "model"
  | "memoryProposal"
  | "memoryNudgeDismiss"
  | "memoryApproval"
  | "approval"
  | "readGrants"
  | "readGrantAdd"
  | "readGrantRevoke"
  | "scratchFolderOpen"
  | "readGrantEdits"
  | "commandPolicy"
  | "commandRuleRemove"
  | "projectHandoffTargets"
  | "projectHandoffPropose"
  | "projectHandoffCancel"
  | "projectHandoffApprove"
  | "thinking"
  | "voiceInput"
  | "transcribe"
  | "send"
  | "retry"
  | "stop"
  | "queue";

export const ASK_AGENT_ROUTES = [
  {
    method: "GET",
    path: "/api/ask-agent/product-updates",
    handler: "productUpdates",
  },
  {
    method: "POST",
    path: "/api/ask-agent/product-updates/check",
    handler: "productUpdateCheck",
  },
  { method: "GET", path: "/api/ask-agent/session", handler: "session" },
  { method: "GET", path: "/api/ask-agent/sessions", handler: "sessions" },
  { method: "POST", path: "/api/ask-agent/session/new", handler: "sessionNew" },
  {
    method: "POST",
    path: "/api/ask-agent/session/load",
    handler: "sessionLoad",
  },
  {
    method: "POST",
    path: "/api/ask-agent/session/delete",
    handler: "sessionDelete",
  },
  {
    method: "POST",
    path: "/api/ask-agent/session/rename",
    handler: "sessionRename",
  },
  {
    method: "POST",
    path: "/api/ask-agent/session/copy-first-prompt",
    handler: "sessionCopyFirstPrompt",
  },
  { method: "GET", path: "/api/ask-agent/events", handler: "events" },
  { method: "GET", path: "/api/ask-agent/models", handler: "models" },
  {
    method: "GET",
    path: "/api/ask-agent/slash-commands",
    handler: "slashCommands",
  },
  { method: "GET", path: "/api/ask-agent/mcp-config", handler: "mcpConfig" },
  {
    method: "POST",
    path: "/api/ask-agent/mcp-config/server",
    handler: "mcpConfigServer",
  },
  {
    method: "DELETE",
    path: "/api/ask-agent/mcp-config/server",
    handler: "mcpConfigServer",
  },
  {
    method: "POST",
    path: "/api/ask-agent/mcp-config/open-raw",
    handler: "mcpConfigOpenRaw",
  },
  { method: "GET", path: "/api/ask-agent/mcp-status", handler: "mcpStatus" },
  { method: "POST", path: "/api/ask-agent/mcp-refresh", handler: "mcpRefresh" },
  {
    method: "POST",
    path: "/api/ask-agent/mcp-reauthenticate",
    handler: "mcpReauthenticate",
  },
  {
    method: "GET",
    path: "/api/ask-agent/mcp-manager-operation",
    handler: "mcpManagerOperation",
  },
  {
    method: "POST",
    path: "/api/ask-agent/mcp-manager-operation",
    handler: "mcpManagerOperation",
  },
  { method: "POST", path: "/api/ask-agent/question", handler: "question" },
  {
    method: "POST",
    path: "/api/ask-agent/question-progress",
    handler: "questionProgress",
  },
  {
    method: "POST",
    path: "/api/ask-agent/form-elicitation",
    handler: "formElicitation",
  },
  { method: "GET", path: "/api/ask-agent/memory", handler: "memory" },
  {
    method: "POST",
    path: "/api/ask-agent/memory/clear",
    handler: "memoryClear",
  },
  {
    method: "GET",
    path: "/api/ask-agent/autonomous-memory/health",
    handler: "autonomousMemoryHealth",
  },
  {
    method: "GET",
    path: "/api/ask-agent/autonomous-memory/activity",
    handler: "autonomousMemoryActivity",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/query",
    handler: "autonomousMemoryQuery",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/detail",
    handler: "autonomousMemoryDetail",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/manage",
    handler: "autonomousMemoryManage",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/clear",
    handler: "autonomousMemoryClear",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/export",
    handler: "autonomousMemoryExport",
  },
  {
    method: "POST",
    path: "/api/ask-agent/autonomous-memory/import",
    handler: "autonomousMemoryImport",
  },
  { method: "POST", path: "/api/ask-agent/log", handler: "log" },
  { method: "POST", path: "/api/ask-agent/model", handler: "model" },
  {
    method: "POST",
    path: "/api/ask-agent/memory/proposal",
    handler: "memoryProposal",
  },
  {
    method: "POST",
    path: "/api/ask-agent/memory/nudge/dismiss",
    handler: "memoryNudgeDismiss",
  },
  {
    method: "POST",
    path: "/api/ask-agent/memory/approval",
    handler: "memoryApproval",
  },
  { method: "POST", path: "/api/ask-agent/approval", handler: "approval" },
  { method: "GET", path: "/api/ask-agent/read-grants", handler: "readGrants" },
  {
    method: "POST",
    path: "/api/ask-agent/read-grants",
    handler: "readGrantAdd",
  },
  {
    method: "POST",
    path: "/api/ask-agent/read-grants/revoke",
    handler: "readGrantRevoke",
  },
  {
    method: "POST",
    path: "/api/ask-agent/read-grants/edits",
    handler: "readGrantEdits",
  },
  {
    method: "POST",
    path: "/api/ask-agent/scratch-folder/open",
    handler: "scratchFolderOpen",
  },
  {
    method: "POST",
    path: "/api/ask-agent/command-policy",
    handler: "commandPolicy",
  },
  {
    method: "POST",
    path: "/api/ask-agent/command-policy/rules/remove",
    handler: "commandRuleRemove",
  },
  {
    method: "GET",
    path: "/api/ask-agent/project-handoff/targets",
    handler: "projectHandoffTargets",
  },
  {
    method: "POST",
    path: "/api/ask-agent/project-handoff/propose",
    handler: "projectHandoffPropose",
  },
  {
    method: "POST",
    path: "/api/ask-agent/project-handoff/cancel",
    handler: "projectHandoffCancel",
  },
  {
    method: "POST",
    path: "/api/ask-agent/project-handoff/approve",
    handler: "projectHandoffApprove",
  },
  { method: "POST", path: "/api/ask-agent/thinking", handler: "thinking" },
  { method: "GET", path: "/api/ask-agent/voice-input", handler: "voiceInput" },
  {
    method: "POST",
    path: "/api/ask-agent/transcribe",
    handler: "transcribe",
  },
  { method: "POST", path: "/api/ask-agent/send", handler: "send" },
  { method: "POST", path: "/api/ask-agent/retry", handler: "retry" },
  {
    method: "POST",
    path: "/api/ask-agent/markdown-image",
    handler: "markdownImage",
  },
  { method: "POST", path: "/api/ask-agent/stop", handler: "stop" },
  { method: "POST", path: "/api/ask-agent/queue", handler: "queue" },
] as const satisfies readonly HelperExactRoute<AskAgentRouteHandler>[];

export function matchAskAgentRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<AskAgentRouteHandler> | null {
  return matchExactRoute(ASK_AGENT_ROUTES, method, pathname);
}

export type InternalDataPlaneRouteHandler =
  | "publications"
  | "commands"
  | "acknowledgements"
  | "details";

export const INTERNAL_DATA_PLANE_ROUTES = [
  {
    method: "POST",
    path: "/internal/data-plane/publications",
    handler: "publications",
  },
  {
    method: "GET",
    path: "/internal/data-plane/commands",
    handler: "commands",
  },
  {
    method: "POST",
    path: "/internal/data-plane/acknowledgements",
    handler: "acknowledgements",
  },
  {
    method: "POST",
    path: "/internal/data-plane/details",
    handler: "details",
  },
] as const satisfies readonly HelperExactRoute<InternalDataPlaneRouteHandler>[];

export function matchInternalDataPlaneRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<InternalDataPlaneRouteHandler> | null {
  return matchExactRoute(INTERNAL_DATA_PLANE_ROUTES, method, pathname);
}

export type InternalCoreRouteHandler =
  | "clientLease"
  | "clientRelease"
  | "coreOwnerRegister"
  | "coreOwnerHeartbeat"
  | "coreOwners"
  | "modelCatalog"
  | "modelCredentialGrant"
  | "modelCredentialClear"
  | "modelAuthLease"
  | "modelAuthLeaseValidate"
  | "modelAuthLeaseRevoke"
  | "desktopMcpManagerCancel";

export const INTERNAL_CORE_ROUTES = [
  { method: "POST", path: "/internal/client/lease", handler: "clientLease" },
  {
    method: "POST",
    path: "/internal/client/release",
    handler: "clientRelease",
  },
  {
    method: "POST",
    path: "/internal/core-owners/register",
    handler: "coreOwnerRegister",
  },
  {
    method: "POST",
    path: "/internal/core-owners/heartbeat",
    handler: "coreOwnerHeartbeat",
  },
  { method: "GET", path: "/internal/core-owners", handler: "coreOwners" },
  { method: "POST", path: "/internal/model-catalog", handler: "modelCatalog" },
  {
    method: "POST",
    path: "/internal/model-auth/credentials",
    handler: "modelCredentialGrant",
  },
  {
    method: "POST",
    path: "/internal/model-auth/credentials/clear",
    handler: "modelCredentialClear",
  },
  {
    method: "POST",
    path: "/internal/model-auth/leases",
    handler: "modelAuthLease",
  },
  {
    method: "POST",
    path: "/internal/model-auth/leases/validate",
    handler: "modelAuthLeaseValidate",
  },
  {
    method: "POST",
    path: "/internal/model-auth/leases/revoke",
    handler: "modelAuthLeaseRevoke",
  },
  {
    method: "POST",
    path: "/internal/desktop/mcp-manager/cancel",
    handler: "desktopMcpManagerCancel",
  },
] as const satisfies readonly HelperExactRoute<InternalCoreRouteHandler>[];

export function matchInternalCoreRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<InternalCoreRouteHandler> | null {
  return matchExactRoute(INTERNAL_CORE_ROUTES, method, pathname);
}

export type BrowserRelayRouteHandler =
  | "events"
  | "subscription"
  | "commands"
  | "operationStatus"
  | "detail";

export const BROWSER_RELAY_ROUTES = [
  { method: "GET", path: "/api/relay/events", handler: "events" },
  {
    method: "POST",
    path: "/api/relay/subscription",
    handler: "subscription",
  },
  { method: "POST", path: "/api/relay/commands", handler: "commands" },
  {
    method: "POST",
    path: "/api/relay/operations/status",
    handler: "operationStatus",
  },
  { method: "GET", path: "/api/relay/details", handler: "detail" },
] as const satisfies readonly HelperExactRoute<BrowserRelayRouteHandler>[];

export function matchBrowserRelayRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<BrowserRelayRouteHandler> | null {
  return matchExactRoute(BROWSER_RELAY_ROUTES, method, pathname);
}

export type PairedBrowserRouteHandler = "pairGet" | "pairPost";

export const PAIRED_BROWSER_ROUTES = [
  { method: "GET", path: "/pair", handler: "pairGet" },
  { method: "POST", path: "/pair", handler: "pairPost" },
] as const satisfies readonly HelperExactRoute<PairedBrowserRouteHandler>[];

export function matchPairedBrowserRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<PairedBrowserRouteHandler> | null {
  return matchExactRoute(PAIRED_BROWSER_ROUTES, method, pathname);
}

export type InternalDeviceRouteHandler =
  | "pairingCreate"
  | "pairingCancel"
  | "pairingStatus"
  | "devices"
  | "deviceRevoke";

export const INTERNAL_DEVICE_ROUTES = [
  {
    method: "POST",
    path: "/internal/pairing/create",
    handler: "pairingCreate",
  },
  {
    method: "POST",
    path: "/internal/pairing/cancel",
    handler: "pairingCancel",
  },
  {
    method: "GET",
    path: "/internal/pairing/status",
    handler: "pairingStatus",
  },
  { method: "GET", path: "/internal/devices", handler: "devices" },
  {
    method: "POST",
    path: "/internal/devices/revoke",
    handler: "deviceRevoke",
  },
] as const satisfies readonly HelperExactRoute<InternalDeviceRouteHandler>[];

export function matchInternalDeviceRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<InternalDeviceRouteHandler> | null {
  return matchExactRoute(INTERNAL_DEVICE_ROUTES, method, pathname);
}

export type PublicHelperRouteHandler =
  | "health"
  | "root"
  | "browserGatewayJs"
  | "browserGatewayCss"
  | "browserGatewayMonacoJs"
  | "browserGatewayMonacoCss"
  | "browserGatewayNotificationsWorker"
  | "browserGatewayChunk"
  | "monacoWorker"
  | "monacoWorkerMap"
  | "codiconCss"
  | "codiconFont"
  | "appIcon"
  | "appIconSvg"
  | "webManifest"
  | "mcpOAuthCallback";

export const PUBLIC_HELPER_EXACT_ROUTES = [
  { method: "GET", path: "/health", handler: "health" },
  { method: "GET", path: "/", handler: "root" },
  {
    method: "GET",
    path: "/browser-gateway.js",
    handler: "browserGatewayJs",
  },
  {
    method: "GET",
    path: "/browser-gateway.css",
    handler: "browserGatewayCss",
  },
  {
    method: "GET",
    path: "/browser-gateway-monaco.js",
    handler: "browserGatewayMonacoJs",
  },
  {
    method: "GET",
    path: "/browser-gateway-monaco.css",
    handler: "browserGatewayMonacoCss",
  },
  {
    method: "GET",
    path: "/browser-gateway-notifications.js",
    handler: "browserGatewayNotificationsWorker",
  },
  { method: "GET", path: "/codicon.css", handler: "codiconCss" },
  { method: "GET", path: "/codicon.ttf", handler: "codiconFont" },
  { method: "GET", path: "/favicon.ico", handler: "appIcon" },
  { method: "GET", path: "/agentlink-icon.png", handler: "appIcon" },
  { method: "GET", path: "/apple-touch-icon.png", handler: "appIcon" },
  { method: "GET", path: "/agentlink-icon.svg", handler: "appIconSvg" },
  { method: "GET", path: "/site.webmanifest", handler: "webManifest" },
  // Loopback-only at dispatch; must match NODE_HOST_MCP_OAUTH_CALLBACK_PATH.
  { method: "GET", path: "/mcp/oauth/callback", handler: "mcpOAuthCallback" },
] as const satisfies readonly HelperExactRoute<PublicHelperRouteHandler>[];

export function matchPublicHelperRoute(
  method: string,
  pathname: string,
): HelperRouteMatch<PublicHelperRouteHandler> | null {
  if (method !== "GET") return null;
  const exact = matchExactRoute(PUBLIC_HELPER_EXACT_ROUTES, method, pathname);
  if (exact) return exact;
  if (
    /^\/browser-gateway-chunks\/[a-zA-Z0-9_-]+-[a-zA-Z0-9]+\.js$/.test(pathname)
  ) {
    return { handler: "browserGatewayChunk" };
  }
  if (/^\/monaco-[a-z-]+\.worker\.js$/.test(pathname)) {
    return { handler: "monacoWorker" };
  }
  if (/^\/monaco-[a-z-]+\.worker\.js\.map$/.test(pathname)) {
    return { handler: "monacoWorkerMap" };
  }
  if (pathname.startsWith("/codicon.ttf")) {
    return { handler: "codiconFont" };
  }
  return null;
}

function matchExactRoute<THandler extends string>(
  routes: readonly HelperExactRoute<THandler>[],
  method: string,
  pathname: string,
): HelperRouteMatch<THandler> | null {
  return (
    routes.find(
      (route) => route.method === method && route.path === pathname,
    ) ?? null
  );
}
