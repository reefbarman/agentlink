/**
 * Spawn-time check that a background delegation does not explicitly ask for
 * capabilities the child will not have. Read-only children cannot run network
 * commands, and children whose mode or tool profile excludes MCP cannot reach
 * MCP servers. Without this check the mismatch only surfaced after the child
 * had started and spent its run on refused calls.
 *
 * Detection is deliberately narrow: only command-shaped network CLI calls and
 * explicit MCP references (bridge tool names, `server__tool` names, or
 * "<server> MCP" phrases for configured servers) count. Dispatch-time policy
 * stays authoritative; this only rejects work that cannot succeed.
 */

import { parseBackgroundPrRead } from "../approvals/backgroundPrRead.js";

export interface DelegationCapabilities {
  /** The child's execute_command only accepts recognized read-only commands. */
  commandsReadOnly: boolean;
  /** Scoped `gh pr view`/`gh pr diff` reads were granted for human-named PRs. */
  scopedGithubPrReads: boolean;
  /** MCP servers the child can reach: every server, or this (possibly empty) set. */
  mcpServers: "all" | ReadonlySet<string>;
  /** Configured MCP server names, used to recognize explicit references. */
  knownMcpServers: readonly string[];
}

export type DelegationCapabilityGap =
  | { kind: "network_command"; reference: string; prTarget?: string }
  | { kind: "mcp_bridge"; reference: string }
  | { kind: "mcp_server"; reference: string; server: string };

const MAX_DISPLAYED_GAPS = 6;
const MAX_REFERENCE_CHARS = 80;

const NETWORK_COMMAND_PATTERN =
  /(?<![\w./-])(?:gh\s+(?:api|pr|issue|run|repo|release|workflow|search|gist|label|cache|secret|variable)\b[^\n`"']*|curl\s+[^\s`"']+|wget\s+[^\s`"']+|git\s+(?:fetch|pull|push|clone|ls-remote)\b[^\n`"']*)/gi;

const SCOPED_PR_READ_PATTERN = /^gh\s+pr\s+(?:view|diff)\b/i;

const MCP_BRIDGE_PATTERN = /\b(?:find_mcp_tools|call_mcp_tool)\b/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// For refusal guidance only. The network matcher includes trailing prose for
// unquoted commands; never use these inferred boundaries for execution.
function mentionedPrTarget(value: string): string | undefined {
  if (!SCOPED_PR_READ_PATTERN.test(value)) return undefined;
  // The longest supported form has eight tokens: gh pr view N --repo R --json F.
  // Bound prefix checks independently of the length of the surrounding prose.
  let tokens = 0;
  for (const word of value.matchAll(/\S+/g)) {
    if (++tokens > 8) break;
    const end = word.index + word[0].length;
    const rest = value.slice(end).trimStart();
    if (rest && !/^[A-Za-z]/.test(rest)) continue;
    const prefix = value.slice(0, end).replace(/[.,;:!?)]$/, "");
    const candidate = parseBackgroundPrRead(prefix);
    if (!candidate) continue;
    // A second network request or unsupported option is another blocker.
    if (rest.match(NETWORK_COMMAND_PATTERN) || /\s-|[&|;]/.test(rest)) {
      return undefined;
    }
    return candidate.target;
  }
  return undefined;
}

function trimReference(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > MAX_REFERENCE_CHARS
    ? `${compact.slice(0, MAX_REFERENCE_CHARS - 1)}…`
    : compact;
}

function serverReferencePattern(server: string): RegExp {
  const name = escapeRegExp(server);
  const quote = "[`\"']?";
  // `server__tool`, "server MCP", or "MCP server server".
  return new RegExp(
    `(?<![\\w-])${name}__[A-Za-z0-9_-]+|(?<![\\w-])${quote}${name}${quote}\\s+MCP\\b|\\bMCP\\s+server\\s+${quote}${name}(?![\\w-])`,
    "i",
  );
}

export function findDelegationCapabilityGaps(
  message: string,
  capabilities: DelegationCapabilities,
): DelegationCapabilityGap[] {
  const gaps: DelegationCapabilityGap[] = [];
  const seen = new Set<string>();
  const push = (gap: DelegationCapabilityGap) => {
    const target = gap.kind === "network_command" ? gap.prTarget : undefined;
    const key = `${gap.kind}:${target ?? ""}:${gap.reference.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    gaps.push(gap);
  };

  if (capabilities.commandsReadOnly) {
    for (const match of message.matchAll(NETWORK_COMMAND_PATTERN)) {
      const prRead = SCOPED_PR_READ_PATTERN.test(trimReference(match[0]));
      if (capabilities.scopedGithubPrReads && prRead) continue;
      // A single unquoted match can contain several PR reads. Check each
      // target independently when explaining an already rejected request.
      const mentions = prRead
        ? match[0].split(/\s(?=gh\s+pr\s+(?:view|diff)\b)/i)
        : [match[0]];
      for (const mention of mentions) {
        push({
          kind: "network_command",
          reference: trimReference(mention),
          prTarget: mentionedPrTarget(mention),
        });
      }
    }
  }

  const { mcpServers } = capabilities;
  if (mcpServers !== "all") {
    if (mcpServers.size === 0) {
      for (const match of message.matchAll(MCP_BRIDGE_PATTERN)) {
        push({ kind: "mcp_bridge", reference: match[0] });
      }
    }
    for (const server of capabilities.knownMcpServers) {
      if (!server.trim() || mcpServers.has(server)) continue;
      const match = serverReferencePattern(server).exec(message);
      if (match) {
        push({
          kind: "mcp_server",
          reference: trimReference(match[0]),
          server,
        });
      }
    }
  }
  return gaps;
}

/** Coordinator-facing rejection text naming each gap and the recovery options. */
export function describeDelegationCapabilityGaps(
  gaps: readonly DelegationCapabilityGap[],
  context: {
    mode: string;
    toolProfile?: string;
    approvalBlockedPrTargets?: ReadonlySet<string>;
  },
): string {
  const displayed = gaps.slice(0, MAX_DISPLAYED_GAPS);
  const network = displayed.filter((gap) => gap.kind === "network_command");
  const mcp = displayed.filter((gap) => gap.kind !== "network_command");
  const scope = context.toolProfile
    ? `the ${context.toolProfile} tool profile`
    : `${context.mode} mode`;
  const parts: string[] = [
    `Background spawn rejected before launch: the message asks for capabilities this agent would not have (${scope}).`,
  ];
  if (network.length) {
    const targets = context.approvalBlockedPrTargets;
    const approvalOnly =
      targets?.size &&
      gaps.every(
        (gap) =>
          gap.kind === "network_command" &&
          gap.prTarget &&
          targets.has(gap.prTarget),
      );
    const reason = approvalOnly
      ? "Approve for Me is off in the parent session. These scoped GitHub PR reads require it"
      : "It can only run read-only commands, so network commands are refused";
    parts.push(
      `${reason}: ${network.map((gap) => `\`${gap.reference}\``).join(", ")}.`,
    );
  }
  if (mcp.length) {
    const servers = [
      ...new Set(
        mcp.flatMap((gap) => (gap.kind === "mcp_server" ? [gap.server] : [])),
      ),
    ];
    parts.push(
      servers.length
        ? `These MCP servers are not available to it: ${servers.map((name) => `'${name}'`).join(", ")}.`
        : "It has no MCP access, so find_mcp_tools and call_mcp_tool are unavailable.",
    );
    if (!context.toolProfile) {
      parts.push(
        `For MCP reads, use taskClass "readonly-research" (read-only MCP tools only), or add "${context.mode}" to the server's "modes" list in mcp.json.`,
      );
    }
  }
  parts.push(
    "Run those reads yourself and include the results in the message, remove the references if they are not needed, or delegate with a mode or profile that allows them.",
  );
  return parts.join(" ");
}
