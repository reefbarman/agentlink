import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { QuickPickItem } from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reviewPortableMcpImport } from "./portableMcpImport.js";

const vscode = vi.hoisted(() => ({
  workspace: {
    isTrusted: true,
    workspaceFolders: [] as {
      uri: { scheme: string; fsPath: string; toString(): string };
    }[],
    textDocuments: [] as {
      isDirty: boolean;
      uri: { scheme: string; fsPath: string };
    }[],
  },
  window: {
    showWorkspaceFolderPick: vi.fn(),
    showQuickPick: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
  },
}));
vi.mock("vscode", () => vscode);

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
}

let fixture: string;
let root: string;
let home: string;
let source: string;
let destination: string;

beforeEach(async () => {
  vi.resetAllMocks();
  fixture = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "portable-mcp-import-")),
  );
  root = path.join(fixture, "workspace");
  await fs.mkdir(root);
  home = path.join(fixture, "home");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("COPILOT_HOME", undefined);
  source = path.join(root, ".mcp.json");
  destination = path.join(root, ".agentlink", "mcp.json");
  const folder = {
    uri: { scheme: "file", fsPath: root, toString: () => `file://${root}` },
  };
  vscode.workspace.isTrusted = true;
  vscode.workspace.textDocuments = [];
  vscode.workspace.workspaceFolders = [folder];
  vscode.window.showWorkspaceFolderPick.mockResolvedValue(folder);
  vscode.window.showQuickPick.mockImplementation(
    async (items: QuickPickItem[]) => items,
  );
  vscode.window.showWarningMessage.mockImplementation(
    async (_message, options, action) => (options?.modal ? action : undefined),
  );
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(fixture, { recursive: true, force: true });
});

describe("reviewPortableMcpImport", () => {
  it("keeps each source in its own scope, imports only selected rows disabled, and preserves conflicts", async () => {
    const copilotHome = path.join(fixture, "configured-copilot");
    vi.stubEnv("COPILOT_HOME", copilotHome);
    await writeJson(source, {
      mcpServers: {
        existing: { command: "ignore" },
        alreadyGlobal: { command: "ignore" },
        unselected: { command: "skip" },
        local: {
          command: "node",
          args: ["private-path.js"],
          env: { TOKEN: "literal-secret" },
        },
      },
    });
    await writeJson(path.join(copilotHome, "mcp-config.json"), {
      mcpServers: {
        remote: {
          type: "http",
          url: "https://example.test/hidden-path",
          headers: { Authorization: "literal-secret" },
        },
        alreadyGlobal: { command: "ignore" },
      },
    });
    await writeJson(path.join(home, ".agentlink", "mcp.json"), {
      mcpServers: { alreadyGlobal: { command: "keep-global" } },
    });
    await writeJson(destination, {
      mcpServers: { existing: { command: "keep", toolPolicy: "allow" } },
      other: true,
    });
    vscode.window.showQuickPick
      .mockResolvedValueOnce("Workspace .mcp.json")
      .mockImplementationOnce(async (items: QuickPickItem[]) => {
        expect(JSON.stringify(items)).not.toMatch(
          /literal-secret|private-path/,
        );
        expect(items).toEqual([
          expect.objectContaining({ label: "unselected" }),
          expect.objectContaining({
            label: "local",
            description: "Workspace .mcp.json · Command: node",
            detail: expect.stringContaining("Literal env"),
          }),
        ]);
        return items.filter(({ label }) => label === "local");
      });

    await reviewPortableMcpImport();

    const saved = JSON.parse(await fs.readFile(destination, "utf8"));
    expect(saved).toMatchObject({
      other: true,
      mcpServers: {
        existing: { command: "keep", toolPolicy: "allow" },
        local: { command: "node", args: ["private-path.js"], disabled: true },
      },
    });
    expect(Object.keys(saved.mcpServers)).toEqual(["existing", "local"]);
    expect(JSON.stringify(saved)).not.toContain("literal-secret");
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("already configured"),
    );
    expect(vscode.window.showQuickPick).toHaveBeenNthCalledWith(
      1,
      ["Workspace .mcp.json", "Copilot mcp-config.json"],
      expect.anything(),
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("workspace AgentLink"),
      expect.objectContaining({ detail: expect.stringContaining(destination) }),
      "Copy Disabled to .agentlink/mcp.json",
    );

    vscode.window.showQuickPick
      .mockResolvedValueOnce("Copilot mcp-config.json")
      .mockImplementationOnce(async (items: QuickPickItem[]) => {
        expect(JSON.stringify(items)).not.toMatch(/literal-secret|hidden-path/);
        expect(items).toEqual([
          expect.objectContaining({
            label: "remote",
            description: "Copilot mcp-config.json · https://example.test",
          }),
        ]);
        return items;
      });
    await reviewPortableMcpImport();
    const globalTarget = path.join(home, ".agentlink", "mcp.json");
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("global AgentLink"),
      expect.objectContaining({
        detail: expect.stringContaining(globalTarget),
      }),
      "Import Disabled",
    );
    const globalSaved = await fs.readFile(globalTarget, "utf8");
    expect(JSON.parse(globalSaved)).toMatchObject({
      mcpServers: {
        alreadyGlobal: { command: "keep-global" },
        remote: { url: "https://example.test/hidden-path", disabled: true },
      },
    });
    expect(globalSaved).not.toContain("literal-secret");
    expect(JSON.parse(await fs.readFile(destination, "utf8"))).toEqual(saved);
  });

  it("discovers the Copilot fallback and never writes if confirmation is dismissed", async () => {
    await writeJson(path.join(home, ".copilot", "mcp-config.json"), {
      mcpServers: { example: { type: "local", command: "node" } },
    });
    vscode.window.showWarningMessage.mockResolvedValue(undefined);
    await reviewPortableMcpImport();
    expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
      [expect.objectContaining({ label: "example" })],
      expect.anything(),
    );
    await expect(
      fs.stat(path.join(home, ".agentlink", "mcp.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not even select a folder in an untrusted workspace", async () => {
    vscode.workspace.isTrusted = false;
    await reviewPortableMcpImport();
    expect(vscode.window.showWorkspaceFolderPick).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")(
    "allows linked inherited config but protects a dirty destination opened via an alias",
    async () => {
      const alias = path.join(fixture, "alias");
      await fs.symlink(root, alias);
      await writeJson(source, {
        mcpServers: { candidate: { command: "node" } },
      });
      await writeJson(destination, { mcpServers: {} });
      await writeJson(path.join(home, "dotfiles", "mcp.json"), {
        mcpServers: {},
      });
      await fs.symlink(path.join(home, "dotfiles"), path.join(home, ".claude"));
      vscode.workspace.textDocuments.push({
        isDirty: true,
        uri: {
          scheme: "file",
          fsPath: path.join(alias, ".agentlink", "mcp.json"),
        },
      });
      await reviewPortableMcpImport();
      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
      vscode.workspace.textDocuments = [];
      await reviewPortableMcpImport();
      expect(
        JSON.parse(await fs.readFile(destination, "utf8")).mcpServers.candidate
          .disabled,
      ).toBe(true);
    },
  );

  it("does not overwrite configuration changed during confirmation", async () => {
    await writeJson(source, { mcpServers: { candidate: { command: "node" } } });
    const concurrent = { mcpServers: { concurrent: { command: "existing" } } };
    vscode.window.showWarningMessage.mockImplementation(
      async (_message, options) => {
        if (!options?.modal) return undefined;
        await writeJson(destination, concurrent);
        return "Copy Disabled to .agentlink/mcp.json";
      },
    );
    await reviewPortableMcpImport();
    expect(JSON.parse(await fs.readFile(destination, "utf8"))).toEqual(
      concurrent,
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("changed during review"),
    );
  });

  it.skipIf(process.platform === "win32")(
    "refuses a symlinked target directory added during confirmation",
    async () => {
      const outside = path.join(fixture, "outside");
      await fs.mkdir(outside);
      await writeJson(source, {
        mcpServers: { candidate: { command: "node" } },
      });
      vscode.window.showWarningMessage.mockImplementation(
        async (_message, options) => {
          if (!options?.modal) return undefined;
          await fs.symlink(outside, path.dirname(destination));
          return "Copy Disabled to .agentlink/mcp.json";
        },
      );
      await reviewPortableMcpImport();
      expect(await fs.readdir(outside)).toEqual([]);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining("linked config files"),
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not discover servers from a symlinked source file",
    async () => {
      const outside = path.join(fixture, "unrelated.json");
      await writeJson(outside, {
        mcpServers: { candidate: { command: "node" } },
      });
      await fs.symlink(outside, source);
      await reviewPortableMcpImport();
      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining("Workspace .mcp.json: could not read"),
      );
    },
  );
});
