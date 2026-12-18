import { describe, expect, it } from "vitest";
import { reviewPortableMcpConfig } from "./portableMcpConfig.js";

describe("portable MCP config review", () => {
  it("normalizes Copilot local transport without carrying approvals or literal credentials", () => {
    const result = reviewPortableMcpConfig(
      JSON.stringify({
        mcpServers: {
          local: {
            type: "local",
            command: "/opt/hidden-dir/bin/node",
            args: ["server.js"],
            env: {
              TOKEN: "${MCP_TOKEN}",
              API_KEY: "inline-credential",
              KEY_WITH_DEFAULT: "${API_KEY:-default-credential}",
            },
            tools: ["*"],
            toolPolicy: "allow",
            allowedTools: ["write"],
            disabled: false,
          },
        },
        extra: "ignored",
      }),
    );
    expect(result.notes).toEqual([expect.stringContaining("top-level")]);
    expect(result.rows).toEqual([
      {
        name: "local",
        endpoint: "Command: node",
        notes: expect.arrayContaining([
          expect.stringContaining("Unsupported fields"),
          expect.stringContaining("Literal env"),
          expect.stringContaining("Unsupported variable"),
        ]),
        server: {
          type: "stdio",
          name: "local",
          command: "/opt/hidden-dir/bin/node",
          args: ["server.js"],
          env: { mode: "replace", set: { TOKEN: "${MCP_TOKEN}" } },
          disabled: true,
        },
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /inline-credential|default-credential|allowedTools|toolPolicy/,
    );
  });

  it("keeps a supported Bearer reference but only previews the URL origin", () => {
    const result = reviewPortableMcpConfig(
      JSON.stringify({
        remote: {
          type: "streamable-http",
          url: "https://example.test:8443/path-is-hidden",
          headers: {
            Authorization: "Bearer ${MCP_TOKEN}",
            "X-Api-Key": "do-not-copy",
          },
        },
      }),
    );
    expect(result.rows[0]).toMatchObject({
      endpoint: "https://example.test:8443",
      server: {
        type: "http",
        url: "https://example.test:8443/path-is-hidden",
        headers: {
          mode: "replace",
          set: { Authorization: "Bearer ${MCP_TOKEN}" },
        },
        disabled: true,
      },
    });
    expect(JSON.stringify(result)).not.toContain("do-not-copy");
  });

  it.each([
    [{ url: "https://user:inline-secret@example.test/mcp" }, "userinfo"],
    [{ url: "https://example.test/mcp?token=inline-secret" }, "query"],
    [{ url: "https://example.test/mcp#inline-secret" }, "fragment"],
    [{ command: "node", args: ["${workspaceFolder}/server.js"] }, "Variables"],
    [
      { command: "node", args: ["--api-key", "inline-secret"] },
      "inline credentials",
    ],
  ])("does not import unsafe or unresolved endpoints (%j)", (entry, reason) => {
    const row = reviewPortableMcpConfig(
      JSON.stringify({ mcpServers: { blocked: entry } }),
    ).rows[0];
    expect(row.server).toBeUndefined();
    expect(row.notes.join(" ")).toContain(reason);
    expect(JSON.stringify(row)).not.toContain("inline-secret");
  });

  it("supports comments and reports malformed files without echoing input", () => {
    expect(
      reviewPortableMcpConfig(
        '{ // comment\n"mcpServers": {"local": {"command":"node"},},}',
      ).rows[0].server?.name,
    ).toBe("local");
    expect(reviewPortableMcpConfig('{"apiKey": "inline-secret",')).toEqual({
      rows: [],
      notes: ["The file is not valid JSON or JSONC."],
    });
  });
});
