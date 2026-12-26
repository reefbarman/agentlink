import { describe, expect, it } from "vitest";
import {
  describeDelegationCapabilityGaps,
  findDelegationCapabilityGaps,
  type DelegationCapabilities,
} from "./delegationCapabilityPreflight.js";

const readOnlyNoMcp: DelegationCapabilities = {
  commandsReadOnly: true,
  scopedGithubPrReads: false,
  mcpServers: new Set(),
  knownMcpServers: ["linear", "internal-slack", "AICP Dev Postgres"],
};

describe("findDelegationCapabilityGaps", () => {
  it("flags command-shaped network CLIs for read-only children", () => {
    const gaps = findDelegationCapabilityGaps(
      "Using gh, run `gh pr list --repo speakeasy-api/mcp-setup-docs --state all` and `gh api repos/x/y/pulls/3/comments`, then git fetch origin.",
      readOnlyNoMcp,
    );
    expect(gaps.map((gap) => gap.reference)).toEqual([
      "gh pr list --repo speakeasy-api/mcp-setup-docs --state all",
      "gh api repos/x/y/pulls/3/comments",
      "git fetch origin.",
    ]);
  });

  it("ignores network commands when the child has normal command approval", () => {
    expect(
      findDelegationCapabilityGaps("Run `gh pr view 12 --repo a/b`.", {
        ...readOnlyNoMcp,
        commandsReadOnly: false,
      }),
    ).toEqual([]);
  });

  it("allows scoped gh pr view/diff reads but not other gh calls", () => {
    const gaps = findDelegationCapabilityGaps(
      "Run `gh pr view 710 --repo speakeasy-api/aicp --json title` and `gh pr diff 710 --repo speakeasy-api/aicp`, then `gh api repos/speakeasy-api/aicp/pulls/710/comments`.",
      { ...readOnlyNoMcp, scopedGithubPrReads: true },
    );
    expect(gaps).toEqual([
      {
        kind: "network_command",
        reference: "gh api repos/speakeasy-api/aicp/pulls/710/comments",
      },
    ]);
  });

  it("does not treat prose mentions of GitHub or gh as commands", () => {
    expect(
      findDelegationCapabilityGaps(
        "Summarise the GitHub workflow; the gh CLI is authenticated. Read src/gh/api.ts.",
        readOnlyNoMcp,
      ),
    ).toEqual([]);
  });

  it("flags MCP bridge tools and named servers outside the child's scope", () => {
    const gaps = findDelegationCapabilityGaps(
      "Use the `linear` MCP server via find_mcp_tools/call_mcp_tool, then internal-slack__slack_search and query AICP Dev Postgres MCP.",
      { ...readOnlyNoMcp, commandsReadOnly: false },
    );
    expect(gaps).toEqual([
      { kind: "mcp_bridge", reference: "find_mcp_tools" },
      { kind: "mcp_bridge", reference: "call_mcp_tool" },
      { kind: "mcp_server", reference: "`linear` MCP", server: "linear" },
      {
        kind: "mcp_server",
        reference: "internal-slack__slack_search",
        server: "internal-slack",
      },
      {
        kind: "mcp_server",
        reference: "AICP Dev Postgres MCP",
        server: "AICP Dev Postgres",
      },
    ]);
  });

  it("accepts servers in scope and children with full MCP access", () => {
    const message =
      "Use the linear MCP server via call_mcp_tool and linear__list_issues.";
    expect(
      findDelegationCapabilityGaps(message, {
        ...readOnlyNoMcp,
        mcpServers: new Set(["linear"]),
      }),
    ).toEqual([]);
    expect(
      findDelegationCapabilityGaps(message, {
        ...readOnlyNoMcp,
        mcpServers: "all",
      }),
    ).toEqual([]);
  });

  it("does not match unconfigured or partial server names", () => {
    expect(
      findDelegationCapabilityGaps(
        "Check the linear-history MCP and notion__search.",
        readOnlyNoMcp,
      ),
    ).toEqual([]);
  });
});

describe("describeDelegationCapabilityGaps", () => {
  const longRead =
    "gh pr view 1 --repo org/repo --json number,title,baseRefName,headRefName,statusCheckRollup";
  const describeReads = (message: string) =>
    describeDelegationCapabilityGaps(
      findDelegationCapabilityGaps(message, readOnlyNoMcp),
      { mode: "ask", approvalBlockedPrTargets: new Set(["org/repo#1"]) },
    );

  it.each([
    `Run \`${longRead}\`.`,
    "Run gh pr view 1 --repo org/repo and summarise it",
    "Run gh pr view 1 --repo org/repo and gh pr diff 1 --repo org/repo",
    "Run gh pr view 1 --repo org/repo.",
    "Run gh pr diff https://github.com/org/repo/pull/1, then report back.",
  ])("recognizes an approval-only refusal in %s", (message) => {
    expect(describeReads(message)).toContain("Approve for Me");
  });

  it("keeps display references short without hiding other blockers", () => {
    expect(describeReads(longRead)).toContain(`${longRead.slice(0, 79)}…`);
    for (const message of [
      `\`${longRead}\` and \`${longRead},reviews\``,
      "Run gh pr view 2 --repo org/repo and summarise it",
      "Run gh pr view 1 --repo org/repo --json reviews.",
      "Run gh pr view 1 --repo org/repo and git fetch origin",
      "Run gh pr view 1 --repo org/repo and gh pr diff 2 --repo org/repo",
    ]) {
      expect(describeReads(message)).not.toContain("Approve for Me");
    }
  });

  it("checks blockers beyond the six displayed examples", () => {
    const reads = ["title", "number", "url", "state", "body", "files"]
      .map((field) => `gh pr view 1 --repo org/repo --json ${field}`)
      .join("\n");
    expect(describeReads(reads)).toContain("Approve for Me");
    for (const extra of ["git fetch origin", "call_mcp_tool"]) {
      const text = describeReads(`${reads}\n${extra}`);
      expect(text).not.toContain("Approve for Me");
      expect(text.match(/`gh pr view/g)).toHaveLength(6);
    }
  });

  it("names each gap and the recovery options", () => {
    const text = describeDelegationCapabilityGaps(
      [
        { kind: "network_command", reference: "gh pr list --repo a/b" },
        { kind: "mcp_server", reference: "linear MCP", server: "linear" },
      ],
      { mode: "ask" },
    );
    expect(text).toContain("rejected before launch");
    expect(text).toContain("`gh pr list --repo a/b`");
    expect(text).toContain("'linear'");
    expect(text).toContain('taskClass "readonly-research"');
    expect(text).toContain('add "ask" to the server\'s "modes" list');
  });

  it("omits mode advice when a tool profile decides MCP access", () => {
    const text = describeDelegationCapabilityGaps(
      [{ kind: "mcp_bridge", reference: "call_mcp_tool" }],
      { mode: "review", toolProfile: "review" },
    );
    expect(text).toContain("the review tool profile");
    expect(text).toContain("no MCP access");
    expect(text).not.toContain("modes");
  });
});
