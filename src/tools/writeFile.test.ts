import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import type {
  EditReviewProvider,
  WriteApprovalPolicyProvider,
} from "../core/capabilities/editReview.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyEditDurability } from "../core/editDurability.js";
import { createHash } from "node:crypto";

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: [] as Array<{ uri: { fsPath: string } }>,
  },
}));

describe("handleWriteFile", () => {
  let tempDir: string;
  let workspaceDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-write-file-")),
    );
    workspaceDir = path.join(tempDir, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    (
      vscode.workspace as unknown as {
        workspaceFolders: Array<{ uri: { fsPath: string } }>;
      }
    ).workspaceFolders = [{ uri: { fsPath: workspaceDir } }];
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  function toolJson(
    result: Awaited<
      ReturnType<typeof import("./writeFile.js").handleWriteFile>
    >,
  ) {
    const text =
      result.content[0]?.type === "text" ? result.content[0].text : "";
    return JSON.parse(text) as Record<string, unknown>;
  }

  function durable(content: string) {
    const hash = createHash("sha256").update(content).digest("hex");
    return {
      finalContent: content,
      durability: {
        status: "durable" as const,
        outcome: "exact" as const,
        policy: "allow_transform" as const,
        baseline_exists: true,
        final_exists: true,
        disk_changed: true,
        baseline_content_hash: "baseline",
        approved_content_hash: hash,
        expected_disk_content_hash: hash,
        editor_content_hash: hash,
        final_content_hash: hash,
        requires_reread: false,
      },
    };
  }

  function createApprovalPolicy(
    canAutoApprove: boolean,
  ): WriteApprovalPolicyProvider {
    return {
      canAutoApprove: vi.fn(() => canAutoApprove),
      recordDecision: vi.fn(),
    };
  }

  it("returns explicit unavailable before mutation when no edit-review provider exists", async () => {
    const filePath = path.join(workspaceDir, "src", "unavailable.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "old", "utf-8");
    const policy = createApprovalPolicy(true);

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "src/unavailable.ts", content: "new" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      { writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({
      error: "Edit review is unavailable in this runtime",
      path: "src/unavailable.ts",
      reason: "edit_review_unavailable",
    });
    expect(policy.canAutoApprove).not.toHaveBeenCalled();
    expect(fs.readFileSync(filePath, "utf-8")).toBe("old");
  });

  it("allows review mode to write inside the host temporary directory", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: path.join(tempDir, "review.md"),
        operation: "auto-approved" as const,
        ...durable("review body"),
      })),
    };
    const policy = createApprovalPolicy(true);
    const filePath = path.join(tempDir, "review.md");

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: filePath, content: "review body" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "review",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({ status: "accepted" });
    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        absolutePath: filePath,
        outsideWorkspace: true,
        content: "review body",
      }),
    );
  });

  it("keeps auto-approved step timings out of visible content and in host telemetry", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: "src/timed.ts",
        operation: "auto-approved" as const,
        commit_path: "editor_save" as const,
        ...durable("timed"),
        timing: {
          lockWaitMs: 1,
          prepareMs: 2,
          baselineDiagnosticsMs: 30,
          editorSyncMs: 0,
          commitMs: 400,
          newDiagnosticsMs: 500.4,
          totalMs: 934,
        },
      })),
    };
    const filePath = path.join(workspaceDir, "src", "timed.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "src/timed.ts", content: "timed" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: createApprovalPolicy(true),
      },
    );

    expect(toolJson(result)).toMatchObject({ status: "accepted" });
    expect(toolJson(result)).not.toHaveProperty("timing");
    expect(JSON.stringify(result.content)).not.toContain("Ms");
    expect(result.telemetryMetrics).toEqual({
      editTimingSamples: 1,
      editLockWaitMs: 1,
      editPrepareMs: 2,
      editBaselineDiagnosticsMs: 30,
      editEditorSyncMs: 0,
      editCommitMs: 400,
      editNewDiagnosticsMs: 500,
      editTotalMs: 934,
      editSlowestStep: "new_diagnostics",
    });
  });

  it("keeps normal approval review for review-mode temporary writes", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async (params) => {
        params.onApprovalPresented?.();
        return {
          status: "accepted" as const,
          path: path.join(tempDir, "review.md"),
          operation: "created" as const,
          ...durable("review body"),
          decision: "accept" as const,
        };
      }),
    };
    const policy = createApprovalPolicy(false);
    const onApprovalPrompt = vi.fn();
    const filePath = path.join(tempDir, "review.md");

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: filePath, content: "review body" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "review",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: policy,
        onApprovalPrompt,
      },
    );

    expect(toolJson(result)).toMatchObject({
      status: "accepted",
      authorization: {
        allowed: true,
        basis: "human",
        decision: "accept",
      },
    });
    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "interactive", outsideWorkspace: true }),
    );
    expect(onApprovalPrompt).toHaveBeenCalledOnce();
  });

  it("rejects rewriting structured-config secrets with the redaction placeholder", async () => {
    const filePath = path.join(workspaceDir, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const original =
      '[otel.exporter.otlp-http.headers]\nGram-Key = "FAKE_REAL_KEY"\n';
    fs.writeFileSync(filePath, original, "utf-8");
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: ".codex/config.toml",
        ...durable("ok"),
      })),
    };
    const policy = createApprovalPolicy(true);
    const { handleWriteFile } = await import("./writeFile.js");
    const write = (content: string) =>
      handleWriteFile(
        { path: ".codex/config.toml", content },
        {} as never,
        {} as never,
        "session-1",
        undefined,
        "code",
        { editReviewProvider, writeApprovalPolicyProvider: policy },
      );

    const rejected = await write(
      'sandbox_mode = "read-only"\n[otel.exporter.otlp-http.headers]\nGram-Key = "[REDACTED]"\n',
    );
    expect(toolJson(rejected)).toMatchObject({
      reason: "redaction_placeholder_overwrite",
      redacted_keys: ["Gram-Key"],
    });
    expect(editReviewProvider.reviewAndApply).not.toHaveBeenCalled();
    expect(fs.readFileSync(filePath, "utf-8")).toBe(original);

    // Writes that carry real values, or ordinary files, still go to review.
    await write(
      'sandbox_mode = "read-only"\n[otel.exporter.otlp-http.headers]\nGram-Key = "FAKE_ROTATED_KEY"\n',
    );
    fs.writeFileSync(path.join(workspaceDir, "notes.md"), "old", "utf-8");
    await handleWriteFile(
      { path: "notes.md", content: 'value = "[REDACTED]"' },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );
    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledTimes(2);
  });

  it("rejects relative review-mode paths even when they resolve under the host temporary directory", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(),
    };
    const policy = createApprovalPolicy(true);

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "../review.md", content: "review body" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "review",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({
      reason: "review_mode_temporary_write_only",
      temporaryDirectory: os.tmpdir(),
    });
    expect(policy.canAutoApprove).not.toHaveBeenCalled();
    expect(editReviewProvider.reviewAndApply).not.toHaveBeenCalled();
  });

  it("rejects review-mode writes outside the host temporary directory", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(),
    };
    const policy = createApprovalPolicy(true);
    const filePath = path.join(workspaceDir, "review.md");

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: filePath, content: "review body" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "review",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({
      error:
        "Review mode can only use write_file for files inside the host temporary directory",
      path: "review.md",
      reason: "review_mode_temporary_write_only",
      temporaryDirectory: os.tmpdir(),
    });
    expect(policy.canAutoApprove).not.toHaveBeenCalled();
    expect(editReviewProvider.reviewAndApply).not.toHaveBeenCalled();
  });

  it("delegates auto-approved writes to the edit-review provider", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: "plans/existing.md",
        operation: "auto-approved" as const,
        ...durable("updated plan"),
      })),
    };
    const policy = createApprovalPolicy(true);

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "plans/existing.md", content: "updated plan" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "architect",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({
      status: "accepted",
      path: "plans/existing.md",
      operation: "auto-approved",
    });
    expect(policy.canAutoApprove).toHaveBeenCalledWith({
      sessionId: "session-1",
      absolutePath: path.join(workspaceDir, "plans", "existing.md"),
      relativePath: "plans/existing.md",
      inWorkspace: true,
      mode: "architect",
    });
    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "auto",
        absolutePath: path.join(workspaceDir, "plans", "existing.md"),
        relativePath: "plans/existing.md",
        content: "updated plan",
        outsideWorkspace: false,
        sessionId: "session-1",
      }),
    );
  });

  describe("expected_content_hash", () => {
    const sha = (text: string) =>
      createHash("sha256").update(text).digest("hex");

    // Mimics a provider: run prepareContent with the locked disk content and
    // write only when it continues.
    function lockingProvider(lockedContent: string) {
      const written: string[] = [];
      const editReviewProvider: EditReviewProvider = {
        reviewAndApply: vi.fn(async (params) => {
          const prepared = params.prepareContent
            ? await params.prepareContent(lockedContent)
            : { status: "continue" as const, content: params.content };
          if (prepared.status === "abort") return prepared.result;
          written.push(prepared.content);
          return {
            status: "accepted" as const,
            path: params.relativePath,
            operation: "auto-approved" as const,
            ...durable(prepared.content),
          };
        }),
      };
      return { editReviewProvider, written };
    }

    describe("restore_file", () => {
      it("restores a recorded approved proposal without save participants", async () => {
        const { saveApprovedProposal } =
          await import("../util/approvedProposalArtifacts.js");
        const target = path.join(workspaceDir, "manager.js");
        const artifact = await saveApprovedProposal(target, "approved\n");
        const { editReviewProvider, written } = lockingProvider("formatted\n");
        const { handleWriteFile } = await import("./writeFile.js");

        const result = await handleWriteFile(
          {
            path: "manager.js",
            restore_file: artifact!,
            expected_content_hash: sha("formatted\n"),
          },
          {} as never,
          {} as never,
          "session-1",
          undefined,
          "code",
          {
            editReviewProvider,
            writeApprovalPolicyProvider: createApprovalPolicy(true),
          },
        );

        expect(toolJson(result)).toMatchObject({ status: "accepted" });
        expect(written).toEqual(["approved\n"]);
        expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: "approved\n",
            saveWithoutFormatting: true,
          }),
        );
      });

      it.each([
        [
          "an unknown artifact",
          () => Promise.resolve(path.join(tempDir, "forged.approved")),
          "manager.js",
          "restore_file_unknown",
        ],
        [
          "another file's artifact",
          async () => {
            const { saveApprovedProposal } =
              await import("../util/approvedProposalArtifacts.js");
            return (await saveApprovedProposal(
              path.join(workspaceDir, "other.js"),
              "other\n",
            ))!;
          },
          "manager.js",
          "restore_file_target_mismatch",
        ],
      ])("refuses %s", async (_label, artifact, target, reason) => {
        const { editReviewProvider } = lockingProvider("formatted\n");
        const { handleWriteFile } = await import("./writeFile.js");
        const result = await handleWriteFile(
          {
            path: target,
            restore_file: await artifact(),
            expected_content_hash: sha("formatted\n"),
          },
          {} as never,
          {} as never,
          "session-1",
          undefined,
          "code",
          {
            editReviewProvider,
            writeApprovalPolicyProvider: createApprovalPolicy(true),
          },
        );
        expect(toolJson(result)).toMatchObject({ reason });
        expect(editReviewProvider.reviewAndApply).not.toHaveBeenCalled();
      });

      it("requires an expected hash and exactly one content source", async () => {
        const { editReviewProvider } = lockingProvider("formatted\n");
        const { handleWriteFile } = await import("./writeFile.js");
        const call = (params: Record<string, string>) =>
          handleWriteFile(
            { path: "manager.js", ...params },
            {} as never,
            {} as never,
            "session-1",
            undefined,
            "code",
            {
              editReviewProvider,
              writeApprovalPolicyProvider: createApprovalPolicy(true),
            },
          ).then(toolJson);

        await expect(
          call({ restore_file: path.join(tempDir, "x.approved") }),
        ).resolves.toMatchObject({ reason: "restore_requires_expected_hash" });
        await expect(call({})).resolves.toMatchObject({
          reason: "invalid_content_source",
        });
        await expect(
          call({ content: "x", restore_file: "y" }),
        ).resolves.toMatchObject({ reason: "invalid_content_source" });
        expect(editReviewProvider.reviewAndApply).not.toHaveBeenCalled();
      });
    });

    it("writes when the locked content still matches the expected hash", async () => {
      const { editReviewProvider, written } = lockingProvider("base\n");
      const { handleWriteFile } = await import("./writeFile.js");
      const result = await handleWriteFile(
        {
          path: "notes.md",
          content: "rewritten\n",
          expected_content_hash: sha("base\n").toUpperCase(),
        },
        {} as never,
        {} as never,
        "session-1",
        undefined,
        "code",
        {
          editReviewProvider,
          writeApprovalPolicyProvider: createApprovalPolicy(true),
        },
      );
      expect(result.isError).toBeFalsy();
      expect(written).toEqual(["rewritten\n"]);
    });

    it("refuses a stale rewrite and reports both hashes without writing", async () => {
      const { editReviewProvider, written } = lockingProvider(
        "base\nconcurrent edit\n",
      );
      const { handleWriteFile } = await import("./writeFile.js");
      const result = await handleWriteFile(
        {
          path: "notes.md",
          content: "rewritten\n",
          expected_content_hash: sha("base\n"),
        },
        {} as never,
        {} as never,
        "session-1",
        undefined,
        "code",
        {
          editReviewProvider,
          writeApprovalPolicyProvider: createApprovalPolicy(true),
        },
      );
      expect(result.isError).toBe(true);
      expect(written).toEqual([]);
      expect(toolJson(result)).toMatchObject({
        reason: "content_hash_mismatch",
        expected_content_hash: sha("base\n"),
        current_content_hash: sha("base\nconcurrent edit\n"),
      });
    });

    it("leaves prepareContent unset when no hash is supplied", async () => {
      const { editReviewProvider } = lockingProvider("base\n");
      const { handleWriteFile } = await import("./writeFile.js");
      await handleWriteFile(
        { path: "notes.md", content: "rewritten\n" },
        {} as never,
        {} as never,
        "session-1",
        undefined,
        "code",
        {
          editReviewProvider,
          writeApprovalPolicyProvider: createApprovalPolicy(true),
        },
      );
      expect(
        vi.mocked(editReviewProvider.reviewAndApply).mock.calls[0][0]
          .prepareContent,
      ).toBeUndefined();
    });
  });

  it("forwards save_without_formatting to the edit-review boundary", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: "src/example.ts",
        operation: "auto-approved" as const,
        ...durable("new"),
      })),
    };
    const policy = createApprovalPolicy(true);
    const { handleWriteFile } = await import("./writeFile.js");

    await handleWriteFile(
      {
        path: "src/example.ts",
        content: "new",
        save_without_formatting: true,
      },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({ saveWithoutFormatting: true }),
    );
  });

  it("returns exact automatic write authorization evidence", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: "src/example.ts",
        operation: "auto-approved" as const,
        ...durable("new"),
      })),
    };
    const authorization = {
      allowed: true as const,
      basis: "write_rule" as const,
      scope: "project" as const,
      rule: { pattern: "src/**", mode: "glob" as const },
    };
    const policy: WriteApprovalPolicyProvider = {
      getAuthorization: vi.fn(() => authorization),
      canAutoApprove: vi.fn(() => true),
      recordDecision: vi.fn(),
    };

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "src/example.ts", content: "new" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({ authorization });
  });

  it("records scoped trust after interactive accept-session decisions", async () => {
    const approvalPanel = {};
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async (params) => {
        params.onApprovalPresented?.();
        return {
          status: "accepted" as const,
          path: "src/example.ts",
          operation: "modified" as const,
          ...durable("new"),
          decision: "accept-session" as const,
          writeApprovalResponse: { decision: "accept-session" },
        };
      }),
    };
    const policy = createApprovalPolicy(false);
    const onApprovalPrompt = vi.fn();

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "src/example.ts", content: "new" },
      {} as never,
      approvalPanel as never,
      "session-1",
      undefined,
      "code",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: policy,
        onApprovalPrompt,
      },
    );

    expect(toolJson(result)).toMatchObject({
      status: "accepted",
      path: "src/example.ts",
      operation: "modified",
      authorization: {
        allowed: true,
        basis: "human",
        decision: "accept-session",
      },
    });
    expect(toolJson(result)).not.toHaveProperty("finalContent");
    expect(toolJson(result)).not.toHaveProperty("decision");
    expect(policy.recordDecision).toHaveBeenCalledWith({
      decision: "accept-session",
      sessionId: "session-1",
      absolutePath: expect.any(String),
      relativePath: "src/example.ts",
      inWorkspace: true,
      writeApprovalResponse: { decision: "accept-session" },
    });
    expect(editReviewProvider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "interactive",
        approvalPanel,
      }),
    );
    expect(onApprovalPrompt).toHaveBeenCalledWith({
      authorization: {
        allowed: false,
        basis: "none",
        reason: "legacy_policy_provider",
      },
      sessionId: "session-1",
      absolutePath: path.join(workspaceDir, "src", "example.ts"),
      relativePath: "src/example.ts",
      inWorkspace: true,
      mode: "code",
    });
  });

  it("does not report an approval card before the review provider presents one", async () => {
    const onApprovalPrompt = vi.fn();
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        error: "Review preparation failed",
        reason: "prepare_failed",
      })),
    };

    const { handleWriteFile } = await import("./writeFile.js");
    await handleWriteFile(
      { path: "src/example.ts", content: "new" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: createApprovalPolicy(false),
        onApprovalPrompt,
      },
    );

    expect(onApprovalPrompt).not.toHaveBeenCalled();
  });

  it("does not record trust for interactive rejections", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "rejected_by_user" as const,
        path: "src/rejected.ts",
        reason: "Needs a smaller diff",
        decision: "reject" as const,
      })),
    };
    const policy = createApprovalPolicy(false);

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      { path: "src/rejected.ts", content: "new" },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      { editReviewProvider, writeApprovalPolicyProvider: policy },
    );

    expect(toolJson(result)).toMatchObject({
      status: "rejected_by_user",
      path: "src/rejected.ts",
      reason: "Needs a smaller diff",
    });
    expect(toolJson(result)).not.toHaveProperty("decision");
    expect(policy.recordDecision).not.toHaveBeenCalled();
  });

  it("does not add write-risk warnings when rejected", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "rejected_by_user" as const,
        path: "src/rejected.test.ts",
        reason: "Use apply_diff instead",
        decision: "reject" as const,
      })),
    };

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      {
        path: "src/rejected.test.ts",
        content: "vi.mock('x', () => ({ value }));\nconst value = 1;\n",
      },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: createApprovalPolicy(false),
      },
    );

    expect(toolJson(result)).toMatchObject({
      status: "rejected_by_user",
      path: "src/rejected.test.ts",
      reason: "Use apply_diff instead",
    });
    expect(toolJson(result)).not.toHaveProperty("warnings");
  });

  it.each([30, 1_000])(
    "preserves save-participant warnings alongside write-risk warnings (%i lines)",
    async (lineCount) => {
      const baseline = `vi.mock('example')\n${Array.from({ length: lineCount }, (_, i) => `value${i}\n`).join("")}`;
      const approved = baseline.replace("value0\n", "changed0\n");
      const saved = approved.replace(/\n/g, ";\n");
      const classification = classifyEditDurability({
        relativePath: "src/example.test.ts",
        baselineExists: true,
        baselineContent: baseline,
        approvedContent: approved,
        editorContent: saved,
        disk: { status: "readable", content: saved },
      });
      const editReviewProvider: EditReviewProvider = {
        reviewAndApply: vi.fn(async () => ({
          status: "accepted" as const,
          path: "src/example.test.ts",
          durability: classification.durability,
          ...classification.formatOnSaveReport,
        })),
      };
      const { handleWriteFile } = await import("./writeFile.js");
      const result = toolJson(
        await handleWriteFile(
          { path: "src/example.test.ts", content: approved },
          {} as never,
          {} as never,
          "session-1",
          undefined,
          "code",
          {
            editReviewProvider,
            writeApprovalPolicyProvider: createApprovalPolicy(true),
          },
        ),
      );
      expect(result.warnings).toEqual([
        ...classification.formatOnSaveReport!.warnings!,
        expect.stringContaining("Vitest mock factories are hoisted"),
      ]);
      expect(result).toMatchObject({
        format_on_save_changed_lines: {
          added: lineCount + 1,
          removed: lineCount + 1,
        },
        durability: { requires_reread: true },
      });
    },
  );

  it("adds write-risk warnings to provider results", async () => {
    const editReviewProvider: EditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        status: "accepted" as const,
        path: "src/example.test.ts",
        operation: "modified" as const,
        ...durable("vi.mock('x', () => ({ value }));\nconst value = 1;\n"),
      })),
    };

    const { handleWriteFile } = await import("./writeFile.js");
    const result = await handleWriteFile(
      {
        path: "src/example.test.ts",
        content: "vi.mock('x', () => ({ value }));\nconst value = 1;\n",
      },
      {} as never,
      {} as never,
      "session-1",
      undefined,
      "code",
      {
        editReviewProvider,
        writeApprovalPolicyProvider: createApprovalPolicy(false),
      },
    );

    expect(toolJson(result).warnings).toEqual([
      expect.stringContaining("Vitest mock factories are hoisted"),
    ]);
  });
});
