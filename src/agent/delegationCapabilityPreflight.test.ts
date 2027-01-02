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
  it.each([
    "Review `find_mcp_tools` and `call_mcp_tool`.",
    "Review the changes in `call_mcp_tool`.",
    "Review this diff: `call_mcp_tool` now returns structured errors.",
    "Review how `call_mcp_tool` handles timeouts.",
    "Review the issue with `call_mcp_tool`.",
    "Review how results returned via `call_mcp_tool` are truncated.",
    "Check callers that use `call_mcp_tool`.",
    "Do not use call_mcp_tool.",
  ])("allows bridge names as review subjects: %s", (message) => {
    expect(findDelegationCapabilityGaps(message, readOnlyNoMcp)).toEqual([]);
  });

  it.each([
    "Run `find_mcp_tools` and `call_mcp_tool`.",
    "Use both `find_mcp_tools` and `call_mcp_tool`.",
    "Use the MCP tools find_mcp_tools and call_mcp_tool.",
  ])("flags both requested tools: %s", (message) => {
    expect(findDelegationCapabilityGaps(message, readOnlyNoMcp)).toEqual([
      { kind: "mcp_bridge", reference: "find_mcp_tools" },
      { kind: "mcp_bridge", reference: "call_mcp_tool" },
    ]);
  });

  it.each(["through", "via", "with"])("flags a query %s a bridge", (via) => {
    expect(
      findDelegationCapabilityGaps(
        `Query the catalog ${via} call_mcp_tool.`,
        readOnlyNoMcp,
      ),
    ).toEqual([{ kind: "mcp_bridge", reference: "call_mcp_tool" }]);
  });

  it("distinguishes bridge code under review from a request to use it", () => {
    const review = "Review `find_mcp_tools` and the `call_mcp_tool` handler.";
    expect(findDelegationCapabilityGaps(review, readOnlyNoMcp)).toEqual([]);
    expect(
      findDelegationCapabilityGaps(
        `${review} Then use call_mcp_tool to verify the result.`,
        readOnlyNoMcp,
      ),
    ).toEqual([{ kind: "mcp_bridge", reference: "call_mcp_tool" }]);
  });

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
