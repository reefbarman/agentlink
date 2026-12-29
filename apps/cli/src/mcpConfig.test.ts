import {
  decideProjectMcpServer,
  resolveProjectMcpConfigs,
  revokeProjectMcpServer,
} from "@agentlink/node-host";
import {
  cliMcpGlobalConfigPath,
  cliMcpProjectConfigPath,
  cliProjectMcpFileRequest,
  ensureCliMcpGlobalConfig,
  guardCliMcpSignIn,
  inspectCliMcpProjectConfig,
  loadCliMcpConfiguration,
  loadCliMcpServerConfigs,
  loadCliSharedMcpServerConfigs,
  trustCliProjectMcpServer,
} from "./mcpConfig.js";
import { describe, expect, it, vi } from "vitest";

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

describe("CLI MCP configuration", () => {
  it("creates private empty host config and gives project declarations zero authority", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const dataRoot = path.join(parent, "data");
    const projectRoot = path.join(parent, "project");
    await fs.mkdir(path.join(projectRoot, ".agentlink"), { recursive: true });
    await fs.writeFile(
      cliMcpProjectConfigPath(projectRoot),
      JSON.stringify({
        schemaVersion: 1,
        servers: [
          {
            id: "records",
            transport: "streamable-http",
            url: "https://mcp.example.test/rpc",
            headers: {
              Authorization: { credential: "records-token" },
            },
          },
        ],
      }),
    );
    try {
      const configPath = await ensureCliMcpGlobalConfig(dataRoot);
      expect(configPath).toBe(cliMcpGlobalConfigPath(dataRoot));
      expect((await fs.stat(configPath)).mode & 0o777).toBe(0o600);
      await expect(
        loadCliMcpConfiguration(dataRoot, projectRoot),
      ).resolves.toMatchObject({ servers: [] });

      await trustCliProjectMcpServer(dataRoot, "records");
      const trusted = await loadCliMcpConfiguration(dataRoot, projectRoot);
      expect(trusted.servers).toEqual([
        expect.objectContaining({
          id: "records",
          source: "project",
          headers: {
            Authorization: { credential: "records-token" },
          },
        }),
      ]);
      expect(JSON.stringify(trusted)).not.toContain("secret-value");
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("adds approved .mcp.json servers behind shared and legacy names", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    const dataRoot = path.join(parent, "data");
    const options = { dataRoot, projectRoot, environment: {}, enabled: true };
    try {
      await fs.mkdir(projectRoot);
      await fs.writeFile(
        path.join(projectRoot, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            local: { command: "node" },
            legacy: { command: "node" },
          },
        }),
      );
      expect(await loadCliMcpServerConfigs(options)).toEqual([]);

      const request = await cliProjectMcpFileRequest(options);
      for (const name of ["local", "legacy"]) {
        const { rows } = await resolveProjectMcpConfigs(request);
        const row = rows.find((candidate) => candidate.name === name)!;
        await decideProjectMcpServer(request, row.review!, "approved");
      }
      const names = async (overrides: Partial<typeof options> = {}) =>
        (await loadCliMcpServerConfigs({ ...options, ...overrides })).map(
          ({ name }) => name,
        );
      expect(await names()).toEqual(["local", "legacy"]);

      const globalPath = await ensureCliMcpGlobalConfig(dataRoot);
      await fs.writeFile(
        globalPath,
        JSON.stringify({
          schemaVersion: 1,
          trustedProjectServerIds: [],
          servers: [{ id: "legacy" }],
        }),
      );
      expect(await names()).toEqual(["local"]);

      await fs.writeFile(globalPath, "{");
      expect(await names()).toEqual([]);
      expect(await names({ enabled: false })).toEqual([]);
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("stops an open sign-in once its .mcp.json approval is revoked", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    const options = {
      dataRoot: path.join(parent, "data"),
      projectRoot,
      environment: {},
      enabled: true,
    };
    try {
      await fs.mkdir(projectRoot);
      await fs.writeFile(
        path.join(projectRoot, ".mcp.json"),
        JSON.stringify({
          mcpServers: { remote: { url: "https://example.test/mcp" } },
        }),
      );
      const request = await cliProjectMcpFileRequest(options);
      const { rows } = await resolveProjectMcpConfigs(request);
      await decideProjectMcpServer(request, rows[0]!.review!, "approved");
      const [server] = await loadCliMcpServerConfigs(options);
      const baseFetch = vi.fn(async () => new Response("ok"));
      const signIn = guardCliMcpSignIn(options, server!, baseFetch);
      await signIn.assertCurrent();
      await signIn.fetch("https://example.test/token");
      expect(baseFetch).toHaveBeenCalledOnce();

      await revokeProjectMcpServer(request, "remote");
      await expect(signIn.assertCurrent()).rejects.toThrow("Sign-in stopped");
      await expect(signIn.fetch("https://example.test/token")).rejects.toThrow(
        "Sign-in stopped",
      );
      expect(baseFetch).toHaveBeenCalledOnce();
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("does not grant legacy authority to a shared project config", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    const dataRoot = path.join(parent, "data");
    await fs.mkdir(path.join(projectRoot, ".agentlink"), { recursive: true });
    try {
      await fs.writeFile(
        cliMcpProjectConfigPath(projectRoot),
        JSON.stringify({
          mcpServers: { records: { command: "node", args: ["server.js"] } },
        }),
      );
      await trustCliProjectMcpServer(dataRoot, "records");
      expect(await inspectCliMcpProjectConfig(projectRoot)).toEqual({
        sharedServerNames: ["records"],
      });
      expect(
        await loadCliMcpConfiguration(dataRoot, projectRoot),
      ).toMatchObject({
        servers: [],
      });
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("marks project patches as project-owned even when they override a global server", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    await fs.mkdir(path.join(projectRoot, ".agentlink"), { recursive: true });
    try {
      await fs.writeFile(
        cliMcpProjectConfigPath(projectRoot),
        JSON.stringify({
          mcpServers: { records: { command: "node", args: ["server.js"] } },
        }),
      );
      expect(
        (await loadCliSharedMcpServerConfigs(projectRoot, {})).find(
          (config) => config.name === "records",
        ),
      ).toMatchObject({
        sourceProjectRoots: [await fs.realpath(projectRoot)],
      });
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("accepts comments in a legacy project document", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    await fs.mkdir(path.join(projectRoot, ".agentlink"), { recursive: true });
    try {
      await fs.writeFile(
        cliMcpProjectConfigPath(projectRoot),
        '{ // legacy config\n "schemaVersion": 1, "servers": [] }',
      );
      expect(await inspectCliMcpProjectConfig(projectRoot)).toMatchObject({
        legacyConfigPath: cliMcpProjectConfigPath(projectRoot),
        sharedServerNames: [],
      });
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("rejects ambiguous shared and legacy declarations", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    const projectRoot = path.join(parent, "project");
    await fs.mkdir(path.join(projectRoot, ".agentlink"), { recursive: true });
    try {
      await fs.writeFile(
        cliMcpProjectConfigPath(projectRoot),
        JSON.stringify({ schemaVersion: 1, servers: [], mcpServers: {} }),
      );
      await expect(inspectCliMcpProjectConfig(projectRoot)).rejects.toThrow(
        /Project MCP config is invalid/,
      );
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("rejects invalid server IDs before modifying trust", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cli-mcp-config-"));
    try {
      await expect(trustCliProjectMcpServer(parent, "bad id")).rejects.toThrow(
        "MCP server ID is invalid",
      );
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });
});
