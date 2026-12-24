import * as os from "os";
import * as path from "path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalManager } from "../approvals/ApprovalManager.js";
import type { ApprovalPanelProvider } from "../approvals/ApprovalPanelProvider.js";
import type { ToolResult } from "@agentlink/protocol/tool-result";

const {
  statMock,
  readdirMock,
  execRipgrepFilesMock,
  getRipgrepBinPathMock,
  resolveAndValidatePathMock,
  approveOutsideWorkspaceAccessMock,
} = vi.hoisted(() => ({
  statMock: vi.fn(),
  readdirMock: vi.fn(),
  execRipgrepFilesMock: vi.fn(),
  getRipgrepBinPathMock: vi.fn(),
  resolveAndValidatePathMock: vi.fn(),
  approveOutsideWorkspaceAccessMock: vi.fn(),
}));

vi.mock("fs/promises", () => ({
  default: {
    stat: statMock,
    readdir: readdirMock,
  },
  stat: statMock,
  readdir: readdirMock,
}));

vi.mock("../util/ripgrep.js", () => ({
  execRipgrepFiles: execRipgrepFilesMock,
  getRipgrepBinPath: getRipgrepBinPathMock,
}));

vi.mock("../util/paths.js", () => ({
  resolveAndValidatePath: resolveAndValidatePathMock,
}));

vi.mock("./pathAccessUI.js", () => ({
  approveOutsideWorkspaceAccess: approveOutsideWorkspaceAccessMock,
}));

function textResult(result: ToolResult): string {
  const item = result.content[0];
  if (item?.type !== "text") throw new Error("Expected text result");
  return item.text;
}

describe("handleListFiles", () => {
  const sessionId = "session-list-files";
  const approvalManager = {
    isPathTrusted: vi.fn(() => true),
  } as unknown as ApprovalManager;
  const approvalPanel = {} as ApprovalPanelProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    resolveAndValidatePathMock.mockReturnValue({
      absolutePath: "/workspace/docs",
      inWorkspace: true,
    });
    statMock.mockResolvedValue({ isDirectory: () => true });
    getRipgrepBinPathMock.mockResolvedValue("rg");
    execRipgrepFilesMock.mockResolvedValue({
      files: [path.join("/workspace/docs", "ignored", "manual.pdf")],
      warnings: [],
      exitCode: 0,
      truncated: false,
    });
  });

  it("returns stable shallow listing output", async () => {
    readdirMock.mockResolvedValue([
      { name: "README.md", isDirectory: () => false },
      { name: "src", isDirectory: () => true },
    ]);

    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      { path: "docs" },
      approvalManager,
      approvalPanel,
      sessionId,
    );

    expect(readdirMock).toHaveBeenCalledWith("/workspace/docs", {
      withFileTypes: true,
    });
    const payload = {
      path: "docs",
      entries: "README.md\nsrc/",
      count: 2,
      truncated: false,
    };
    expect(JSON.parse(textResult(result))).toEqual(payload);
    expect(result).toMatchObject({ data: payload, isError: false });
  });

  it("returns rejected output when outside-workspace access is denied", async () => {
    resolveAndValidatePathMock.mockReturnValue({
      absolutePath: "/outside/docs",
      inWorkspace: false,
    });
    const rejectingApprovalManager = {
      isPathTrusted: vi.fn(() => false),
    } as unknown as ApprovalManager;
    approveOutsideWorkspaceAccessMock.mockResolvedValue({
      approved: false,
      reason: "outside workspace",
    });

    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      { path: "/outside/docs" },
      rejectingApprovalManager,
      approvalPanel,
      sessionId,
    );

    expect(approveOutsideWorkspaceAccessMock).toHaveBeenCalledWith(
      "/outside/docs",
      rejectingApprovalManager,
      approvalPanel,
      sessionId,
    );
    expect(statMock).not.toHaveBeenCalled();
    expect(JSON.parse(textResult(result))).toEqual({
      status: "rejected",
      path: "/outside/docs",
      reason: "outside workspace",
    });
  });

  it("bypasses outside-workspace approval for exact agent instruction artifacts", async () => {
    const instructionPath = "/Users/tester/.claude/CLAUDE.md";
    resolveAndValidatePathMock.mockReturnValue({
      absolutePath: instructionPath,
      inWorkspace: false,
    });
    statMock.mockResolvedValue({ isDirectory: () => false });
    const rejectingApprovalManager = {
      isPathTrusted: vi.fn(() => false),
    } as unknown as ApprovalManager;

    const { handleListFiles } = await import("./listFiles.js");
    const result = await handleListFiles(
      { path: instructionPath },
      rejectingApprovalManager,
      approvalPanel,
      sessionId,
    );

    expect(approveOutsideWorkspaceAccessMock).not.toHaveBeenCalled();
    expect(rejectingApprovalManager.isPathTrusted).not.toHaveBeenCalled();
    expect(JSON.parse(textResult(result))).toMatchObject({
      error:
        "Path is a file, not a directory — use read_file to read its contents",
      path: instructionPath,
    });
  });

  it("bypasses outside-workspace approval for AgentLink temporary artifacts", async () => {
    const outputPath = path.join(
      os.tmpdir(),
      "agentlink-output-123",
      "output.txt",
    );
    resolveAndValidatePathMock.mockReturnValue({
      absolutePath: outputPath,
      inWorkspace: false,
    });
    statMock.mockResolvedValue({ isDirectory: () => false });
    const rejectingApprovalManager = {
      isPathTrusted: vi.fn(() => false),
    } as unknown as ApprovalManager;
    approveOutsideWorkspaceAccessMock.mockResolvedValue({ approved: false });

    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      { path: outputPath },
      rejectingApprovalManager,
      approvalPanel,
      sessionId,
    );

    expect(approveOutsideWorkspaceAccessMock).not.toHaveBeenCalled();
    expect(statMock).toHaveBeenCalledWith(outputPath);
    expect(JSON.parse(textResult(result))).toEqual({
      error:
        "Path is a file, not a directory — use read_file to read its contents",
      path: outputPath,
    });
    expect(result).toMatchObject({
      isError: true,
      error: {
        kind: "tool_error",
        message:
          "Path is a file, not a directory — use read_file to read its contents",
      },
    });
  });

  it("reports a missing AgentLink artifact path without prompting", async () => {
    const missingPath = "/missing/T/agentlink-output-abc123";
    resolveAndValidatePathMock.mockReturnValue({
      absolutePath: missingPath,
      inWorkspace: false,
    });
    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      { path: missingPath },
      { isPathTrusted: vi.fn(() => false) } as unknown as ApprovalManager,
      approvalPanel,
      sessionId,
    );

    expect(approveOutsideWorkspaceAccessMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      data: {
        error: expect.stringContaining(`File not found: ${missingPath}`),
        path: missingPath,
      },
    });
  });

  it("rejects retired query before resolving or listing a path", async () => {
    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      { path: "docs", query: "semantic source" } as never,
      approvalManager,
      approvalPanel,
      sessionId,
    );

    expect(result.error?.message).toBe(
      "Unsupported parameter 'query' for list_files.",
    );
    expect(resolveAndValidatePathMock).not.toHaveBeenCalled();
    expect(statMock).not.toHaveBeenCalled();
    expect(readdirMock).not.toHaveBeenCalled();
    expect(execRipgrepFilesMock).not.toHaveBeenCalled();
  });

  it.each(
    [[], [path.join("/workspace/docs", "NOTICE")]].map((files) => ({ files })),
  )(
    "returns partial recursive results $files with a traversal warning",
    async ({ files }) => {
      execRipgrepFilesMock.mockResolvedValue({
        files,
        warnings: ["rg: broken-link: No such file or directory (os error 2)"],
        exitCode: 2,
        truncated: false,
      });
      const { handleListFiles } = await import("./listFiles.js");

      const result = await handleListFiles(
        {
          path: "docs",
          recursive: true,
          pattern: "NOTICE*",
          include_ignored: true,
        },
        approvalManager,
        approvalPanel,
        sessionId,
      );

      expect(JSON.parse(textResult(result))).toMatchObject({
        entries: files.length ? "NOTICE" : "",
        count: files.length,
        warnings: [
          "Some paths could not be inspected; partial listing results are shown.",
          "rg: broken-link: No such file or directory (os error 2)",
        ],
      });
    },
  );

  it("passes --no-ignore for recursive listings when include_ignored is true", async () => {
    const { handleListFiles } = await import("./listFiles.js");

    const result = await handleListFiles(
      {
        path: "docs",
        recursive: true,
        pattern: "*.pdf",
        include_ignored: true,
      },
      approvalManager,
      approvalPanel,
      sessionId,
    );

    expect(execRipgrepFilesMock).toHaveBeenCalledOnce();
    const [, args] = execRipgrepFilesMock.mock.calls[0];
    expect(args).toContain("--no-ignore");
    expect(args).toContain("*.pdf");

    const parsed = JSON.parse(textResult(result));
    expect(parsed).toMatchObject({
      path: "docs",
      entries: "ignored/manual.pdf",
      count: 1,
      truncated: false,
      include_ignored: true,
    });
  });
});
