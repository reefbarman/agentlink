/**
 * Spawn-time check that a background delegation does not explicitly ask for
 * capabilities the child will not have. Read-only children cannot run network
 * commands, and children whose mode or tool profile excludes MCP cannot reach
 * MCP servers. Without this check the mismatch only surfaced after the child
 * had started and spent its run on refused calls.
 *
 * Detection is deliberately narrow: only command-shaped network CLI calls and
 * explicit MCP requests (bridge use, `server__tool` names, or
 * "<server> MCP" phrases for configured servers) count. Dispatch-time policy
 * stays authoritative; this only rejects work that cannot succeed.
 */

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
  | { kind: "network_command"; reference: string }
  | { kind: "mcp_bridge"; reference: string }
  | { kind: "mcp_server"; reference: string; server: string };

const MAX_GAPS = 6;
const MAX_REFERENCE_CHARS = 80;

const NETWORK_COMMAND_PATTERN =
  /(?<![\w./-])(?:gh\s+(?:api|pr|issue|run|repo|release|workflow|search|gist|label|cache|secret|variable)\b[^\n`"']*|curl\s+[^\s`"']+|wget\s+[^\s`"']+|git\s+(?:fetch|pull|push|clone|ls-remote)\b[^\n`"']*)/gi;

const SCOPED_PR_READ_PATTERN = /^gh\s+pr\s+(?:view|diff)\b/i;

const MCP_BRIDGE_PATTERN = /\b(?:find_mcp_tools|call_mcp_tool)\b/g;

function requestsBridge(prefix: string): boolean {
  const cue =
    /\b(use|call|run|invoke|using|via|with|through)\s+(?:both\s+)?(?:the\s+)?(?:MCP\s+tools?\s+)?[`"']?$/i.exec(
      prefix,
    );
  if (!cue) return false;
  const before = prefix.slice(0, cue.index).trimEnd();
  if (/\b(?:not|never|don['’]t|that|which|who)$/i.test(before)) return false;
  // Prepositions alone also describe code ("the issue with ...").
  if (/^(?:via|with|through)$/i.test(cue[1])) {
    return /(?:^|[.!?;:\n])\s*(?:please\s+|then\s+)?(?:use|call|run|invoke|query|fetch|search|read|check|verify|get|list|look up)\b[^.!?;:\n]*$/i.test(
      before,
    );
  }
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    const key = `${gap.kind}:${gap.reference.toLowerCase()}`;
    if (seen.has(key) || gaps.length >= MAX_GAPS) return;
    seen.add(key);
    gaps.push(gap);
  };

  if (capabilities.commandsReadOnly) {
    for (const match of message.matchAll(NETWORK_COMMAND_PATTERN)) {
      const reference = trimReference(match[0]);
      if (
        capabilities.scopedGithubPrReads &&
        SCOPED_PR_READ_PATTERN.test(reference)
      ) {
        continue;
      }
      push({ kind: "network_command", reference });
    }
  }

  const { mcpServers } = capabilities;
  if (mcpServers !== "all") {
    if (mcpServers.size === 0) {
      // A name alone may be the subject of a review. Carry an explicit
      // request across a list like "via find_mcp_tools/call_mcp_tool".
      let previousEnd = 0;
      let requested = false;
      for (const match of message.matchAll(MCP_BRIDGE_PATTERN)) {
        const prefix = message.slice(previousEnd, match.index);
        requested =
          requestsBridge(prefix) ||
          (requested && /^[`"']?\s*(?:\/|,|and|or)\s*[`"']?$/i.test(prefix));
        previousEnd = match.index + match[0].length;
        if (requested) push({ kind: "mcp_bridge", reference: match[0] });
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
  context: { mode: string; toolProfile?: string },
): string {
  const network = gaps.filter((gap) => gap.kind === "network_command");
  const mcp = gaps.filter((gap) => gap.kind !== "network_command");
  const scope = context.toolProfile
    ? `the ${context.toolProfile} tool profile`
    : `${context.mode} mode`;
  const parts: string[] = [
    `Background spawn rejected before launch: the message asks for capabilities this agent would not have (${scope}).`,
  ];
  if (network.length) {
    parts.push(
      `It can only run read-only commands, so network commands are refused: ${network
        .map((gap) => `\`${gap.reference}\``)
        .join(", ")}.`,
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
