import { afterEach, describe, expect, it } from "vitest";
import {
  askAgentMcpConfigSources,
  globalMcpConfigSources,
  loadMcpConfigsFromSources,
  projectMcpConfigSources,
  readMcpConfig,
  resolveMcpServerCwd,
} from "./mcpConfig.js";

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

async function source(root: string, directory: string, config: unknown) {
  const target = path.join(root, directory, "mcp.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(config));
  return target;
}

describe("shared MCP config", () => {
  it("reads the same global, project and projectless source precedence", async () => {
    const home = path.join(os.tmpdir(), "mcp-home");
    const project = path.join(os.tmpdir(), "mcp-project");
    expect(globalMcpConfigSources(home)).toEqual(
      [".agents", ".claude", ".agentlink"].map((directory) =>
        path.join(home, directory, "mcp.json"),
      ),
    );
    expect(projectMcpConfigSources(project).at(-1)).toBe(
      path.join(project, ".agentlink", "mcp.json"),
    );
    expect(askAgentMcpConfigSources(home).at(-1)).toBe(
      path.join(home, ".agentlink", "ask-agent", "mcp.json"),
    );
  });

  it("resolves workspace cwd after overrides without changing global provenance", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-cwd-"));
    roots.push(root);
    const scoped = { command: "node", cwd: "${workspaceFolder}" };
    const global = await source(root, "global", {
      mcpServers: { untouched: scoped, partial: scoped, replaced: scoped },
    });
    const project = await source(root, ".agentlink", {
      mcpServers: { partial: { args: ["--verbose"] }, replaced: { cwd: "." } },
    });
    const sources = [global, project];
    expect(await loadMcpConfigsFromSources(sources)).toMatchObject([
      { name: "replaced", command: "node", cwd: root },
    ]);
    const configs = await loadMcpConfigsFromSources(
      sources,
      {},
      {
        root,
        sources: [project],
      },
    );
    expect(configs[0]).toMatchObject({ name: "untouched", cwd: root });
    expect(configs[0]?.sourceProjectRoots).toBeUndefined();
    expect(configs[1]).toMatchObject({
      name: "partial",
      args: ["--verbose"],
      cwd: root,
      sourceProjectRoots: [root],
    });
  });

  it("reads extra modes as trimmed strings and lets later sources replace them", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-modes-"));
    roots.push(root);
    const global = await source(root, "global", {
      mcpServers: {
        slack: { command: "slack-mcp", modes: [" review ", 3, "", "ask"] },
        linear: { command: "linear-mcp" },
      },
    });
    const project = await source(root, "project", {
      mcpServers: { slack: { modes: ["review"] } },
    });
    const globalOnly = await loadMcpConfigsFromSources([global], {});
    expect(globalOnly.find((server) => server.name === "slack")?.modes).toEqual(
      ["review", "ask"],
    );
    expect(
      globalOnly.find((server) => server.name === "linear")?.modes,
    ).toBeUndefined();
    const merged = await loadMcpConfigsFromSources([global, project], {});
    expect(merged.find((server) => server.name === "slack")?.modes).toEqual([
      "review",
    ]);
  });

  it("merges patches and interpolates environment values without duplicating a source", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-shared-"));
    roots.push(root);
    const global = await source(root, "global", {
      mcpServers: {
        records: {
          command: "node",
          args: ["server.js"],
          env: { TOKEN: "${TOKEN}" },
          headers: { Authorization: "Bearer ${TOKEN}" },
        },
      },
    });
    const project = await source(root, "project", {
      mcpServers: {
        records: { allowedTools: ["lookup"], toolDisclosure: "deferred" },
      },
    });
    expect(
      await loadMcpConfigsFromSources([global, project, global], {
        TOKEN: "secret",
      }),
    ).toEqual([
      expect.objectContaining({
        name: "records",
        command: "node",
        args: ["server.js"],
        env: { TOKEN: "secret" },
        headers: { Authorization: "Bearer secret" },
        toolDisclosure: "deferred",
        allowedTools: ["lookup"],
      }),
    ]);
    expect(await readMcpConfig(project)).toMatchObject({ status: "available" });
    expect(
      await loadMcpConfigsFromSources(
        [global, project],
        { TOKEN: "secret" },
        { root, sources: [project] },
      ),
    ).toEqual([
      expect.objectContaining({
        name: "records",
        sourceProjectRoots: [root],
        provenance: expect.objectContaining({ kind: "native" }),
      }),
    ]);
  });

  it("resolves a relative stdio cwd against the config's owning folder", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-shared-"));
    roots.push(root);
    const file = await source(root, ".agentlink", {
      mcpServers: {
        relative: { command: "bash", args: ["drawthings.sh"], cwd: "scripts" },
        dot: { command: "node", cwd: "." },
        absolute: { command: "node", cwd: "/opt/mcp" },
        home: { command: "node", cwd: "~/mcp" },
        unset: { command: "node" },
      },
    });
    const configs = await loadMcpConfigsFromSources(
      [file],
      {},
      {
        root,
        sources: [file],
      },
    );
    expect(
      Object.fromEntries(configs.map((cfg) => [cfg.name, cfg.cwd])),
    ).toEqual({
      relative: path.join(root, "scripts"),
      dot: root,
      absolute: "/opt/mcp",
      home: path.join(os.homedir(), "mcp"),
      unset: undefined,
    });
    expect(resolveMcpServerCwd("~", file, "/home/u")).toBe("/home/u");
    // Ask Agent's config lives one level deeper but still belongs to home.
    expect(
      resolveMcpServerCwd(
        "tools",
        "/home/u/.agentlink/ask-agent/mcp.json",
        "/home/u",
      ),
    ).toBe("/home/u/tools");
  });

  it("keeps the DCR override through partial config overlays", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-dcr-"));
    roots.push(root);
    const global = await source(root, "global", {
      mcpServers: {
        records: {
          type: "http",
          url: "https://example.test",
          oauthForceDcr: true,
        },
      },
    });
    const project = await source(root, "project", {
      mcpServers: { records: { timeout: 10 } },
    });
    const [config] = await loadMcpConfigsFromSources([global, project]);
    expect(config.oauthForceDcr).toBe(true);
  });

  it("treats a server with a url and no type or command as HTTP", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-shared-"));
    roots.push(root);
    const global = await source(root, "global", {
      mcpServers: {
        remote: { url: "https://example.test/mcp" },
        local: { command: "node" },
        both: { command: "node", url: "https://example.test/mcp" },
        explicit: { type: "stdio", url: "https://example.test/mcp" },
        sse: { type: "sse", url: "https://example.test/sse" },
      },
    });
    const project = await source(root, "project", {
      mcpServers: { remote: { timeout: 10 } },
    });
    const configs = await loadMcpConfigsFromSources([global, project], {});
    expect(
      Object.fromEntries(configs.map((cfg) => [cfg.name, cfg.type])),
    ).toEqual({
      remote: "http",
      local: "stdio",
      both: "stdio",
      explicit: "stdio",
      sse: "sse",
    });
  });

  it("reads the per-server protocol override", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-shared-"));
    roots.push(root);
    const file = await source(root, "global", {
      mcpServers: {
        pinned: { command: "node", protocol: "2026-07-28" },
        old: { command: "node", protocol: "legacy" },
        unknown: { command: "node", protocol: "2025-11-25" },
        unset: { command: "node" },
      },
    });
    const configs = await loadMcpConfigsFromSources([file], {});
    expect(
      Object.fromEntries(configs.map((cfg) => [cfg.name, cfg.protocol])),
    ).toEqual({
      pinned: "2026-07-28",
      old: "legacy",
      unknown: "auto",
      unset: undefined,
    });
    // Unset stays absent so existing configs compare equal across reloads.
    expect("protocol" in JSON.parse(JSON.stringify(configs[3]))).toBe(false);
  });

  it("does not classify home-as-project sources as project authority", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-shared-"));
    roots.push(home);
    const global = await source(home, ".agentlink", {
      mcpServers: { records: { command: "node" } },
    });
    const project = path.join(home, ".agentlink", "mcp.json");
    expect(
      await loadMcpConfigsFromSources(
        [global, project],
        {},
        { root: home, sources: [project] },
      ),
    ).toEqual([expect.objectContaining({ name: "records" })]);
    expect(
      (
        await loadMcpConfigsFromSources(
          [global, project],
          {},
          { root: home, sources: [project] },
        )
      )[0]?.sourceProjectRoots,
    ).toBeUndefined();
  });
});
