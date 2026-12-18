import { parseJsonWithComments } from "@agentlink/protocol/jsonc";
import {
  canonicalDraftToWriteDraft,
  validateMcpServerConfig,
} from "@agentlink/protocol/mcp-config-validation";
import type { McpManagerServerWriteDraft } from "@agentlink/protocol/mcp-manager";
import { isHighConfidenceSecretKey } from "../shared/structuredSecretRedaction.js";

interface PortableMcpRow {
  name: string;
  endpoint?: string;
  notes: string[];
  server?: McpManagerServerWriteDraft;
}

const CONNECTION_FIELDS = new Set([
  "type",
  "command",
  "args",
  "cwd",
  "url",
  "serverUrl",
  "env",
  "headers",
  "timeout",
  "disabled",
]);
const VARIABLE = /\$(?:\{|[a-z_]\w*)|%[a-z_]\w*%|\{\{/i;
const ENV_REFERENCE = /^\$\{[a-z_]\w*\}$/i;
const BEARER_REFERENCE = /^Bearer \$\{[a-z_]\w*\}$/i;
const HIDDEN_CREDENTIAL = "Literal env or header values will not be copied.";
const UNSUPPORTED_VARIABLE =
  "Unsupported variable syntax in env or headers will not be copied.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function portableSecretRecord(
  value: unknown,
  headers: boolean,
  notes: Set<string>,
): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => {
      if (
        typeof entry !== "string" ||
        ENV_REFERENCE.test(entry) ||
        (headers && BEARER_REFERENCE.test(entry))
      )
        return true;
      notes.add(
        VARIABLE.test(entry) ? UNSUPPORTED_VARIABLE : HIDDEN_CREDENTIAL,
      );
      return false;
    }),
  );
}

function mayContainCredential(arg: string): boolean {
  const key = arg.replace(/^--?/, "").split(/[:=]/, 1)[0];
  if (
    isHighConfidenceSecretKey(key) ||
    /^(?:token|auth|authorization|cookie|credential|secret)$/i.test(key)
  )
    return true;
  return /(?:^|[\s=])https?:\/\/[^\s/]*@|(?:^|[\s=])https?:\/\/\S+[?#]|\bBearer\s+/i.test(
    arg,
  );
}

function reviewRow(name: string, entry: unknown): PortableMcpRow {
  const notes = new Set<string>();
  const displayName = /^[\w.-]{1,100}$/.test(name.trim())
    ? name.trim()
    : "(invalid or long server name)";
  if (!isRecord(entry))
    return {
      name: displayName,
      notes: ["Server configuration must be an object."],
    };
  const config = Object.fromEntries(
    Object.entries(entry).filter(([field]) => CONNECTION_FIELDS.has(field)),
  );
  if (Object.keys(config).length !== Object.keys(entry).length)
    notes.add("Unsupported fields or approval settings will not be copied.");
  if (config.type === "local") config.type = "stdio";
  config.env = portableSecretRecord(config.env, false, notes);
  config.headers = portableSecretRecord(config.headers, true, notes);
  config.disabled = true;
  const review = validateMcpServerConfig(name, config);
  for (const diagnostic of review.diagnostics) {
    if (diagnostic.severity !== "info") notes.add(diagnostic.message);
  }
  const draft = review.draft;
  if (!draft || !review.valid) return { name: displayName, notes: [...notes] };
  const row: PortableMcpRow = { name: displayName, notes: [] };
  const url = draft.url ? new URL(draft.url) : undefined;
  if (url) row.endpoint = url.origin;
  else if (draft.command) {
    const executable = draft.command.split(/[\\/]/).at(-1) ?? "";
    row.endpoint = /^[\w. +()-]{1,100}$/.test(executable)
      ? `Command: ${executable}`
      : "Command hidden";
  }
  let blocked = false;
  if (
    [draft.command, draft.cwd, draft.url, ...(draft.args ?? [])].some(
      (value) => value && VARIABLE.test(value),
    )
  ) {
    notes.add(
      "Variables in command, arguments, working directory, or URL are not supported.",
    );
    blocked = true;
  }
  if (url && (url.search || url.hash)) {
    notes.add(
      "URLs with a query or fragment may contain credentials and are not imported.",
    );
    blocked = true;
  }
  if (
    draft.args?.some(mayContainCredential) ||
    (draft.command && /[\r\n\0]/.test(draft.command))
  ) {
    notes.add(
      "The command or arguments may contain inline credentials or unsupported characters.",
    );
    blocked = true;
  }
  return {
    ...row,
    notes: [...notes],
    ...(!blocked && { server: canonicalDraftToWriteDraft(draft) }),
  };
}

/** Review portable JSON/JSONC without interpolating or displaying credentials. */
export function reviewPortableMcpConfig(raw: string): {
  rows: PortableMcpRow[];
  notes: string[];
} {
  let parsed: unknown;
  try {
    parsed = parseJsonWithComments(raw);
  } catch {
    return { rows: [], notes: ["The file is not valid JSON or JSONC."] };
  }
  if (
    !isRecord(parsed) ||
    (Object.hasOwn(parsed, "mcpServers") && !isRecord(parsed.mcpServers))
  ) {
    return {
      rows: [],
      notes: ["Expected a server map or an mcpServers object."],
    };
  }
  if (Object.hasOwn(parsed, "servers")) {
    return {
      rows: [],
      notes: ["The VS Code servers wrapper is not a portable MCP config."],
    };
  }
  const wrapper = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  const notes =
    wrapper && Object.keys(parsed).length > 1
      ? ["Unsupported top-level fields will not be copied."]
      : [];
  const rows = Object.entries(wrapper ?? parsed).map(([name, entry]) =>
    reviewRow(name, entry),
  );
  return { rows, notes };
}
