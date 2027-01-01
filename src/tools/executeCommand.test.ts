import * as os from "node:os";

import {
  AgentTerminalProviderRouter,
  SandboxAvailabilityError,
} from "../terminal/sandbox/AgentTerminalProviderRouter.js";
import {
  NativeCommandEnvironmentError,
  NativeShellLaunchError,
  NativeShellStartupTimeoutError,
} from "../terminal/native/NativeAgentExecutionError.js";
import {
  SandboxHelperFailure,
  SandboxPreCommandLaunchError,
  SandboxProtectedRootDriftError,
  SandboxPtyLaunchError,
  SandboxStructuralProtectionError,
} from "../terminal/sandbox/SandboxRuntimeProvider.js";
import {
  SandboxPreparationDriftError,
  TerminalTargetRecoveryError,
} from "../core/capabilities/terminalTargetError.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCommandReviewTurnCircuit,
  createRetainedCommandReviewDenials,
} from "../approvals/commandApprovalReview.js";

import type { CommandApprovalReviewer } from "../approvals/commandApprovalReview.js";
import type { ConfinementPreparingTerminalProvider } from "../core/capabilities/terminal.js";
import { SandboxCapabilityLaunchError } from "../core/capabilities/SandboxCapabilityLaunchError.js";
import { SandboxPreparationError } from "../terminal/sandbox/SandboxPreparationError.js";
import { evaluateCommandRulePolicy } from "../approvals/commandRulePolicy.js";
import fs from "node:fs";

vi.mock("node:os", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:os")>();
  return { ...original, homedir: () => "/Users/test", tmpdir: () => "/tmp" };
});

const {
  getWorkspaceRoots,
  tryGetFirstWorkspaceRoot,
  validateCommand,
  validateInteractiveCommand,
  classifyPredictableGitMetadataWriter,
  resolveBaselineProtectedGitMetadataForCwd,
  executeCommand,
  terminalProvider,
  getConfiguration,
} = vi.hoisted(() => ({
  getWorkspaceRoots: vi.fn(),
  tryGetFirstWorkspaceRoot: vi.fn(),
  validateCommand: vi.fn(),
  validateInteractiveCommand: vi.fn(),
  classifyPredictableGitMetadataWriter: vi.fn(),
  resolveBaselineProtectedGitMetadataForCwd: vi.fn(),
  executeCommand: vi.fn(),
  terminalProvider: {
    prepareExecution: vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "default-audit",
        route:
          routeContext.requiredAuthority === "sandbox"
            ? ("sandbox" as const)
            : ("native" as const),
        executionSurface:
          routeContext.requiredAuthority === "sandbox"
            ? ("verified-sandbox" as const)
            : ("agentlink-native" as const),
        confinement:
          routeContext.requiredAuthority === "sandbox"
            ? ("verified-baseline" as const)
            : ("native-unsandboxed" as const),
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy:
          routeContext.requiredAuthority === "sandbox"
            ? ("sandbox-baseline-v2" as const)
            : ("native-legacy-v1" as const),
        preparedAt: 100,
      },
      execute: async () => terminalProvider.executeCommand(options),
      dispose: vi.fn(),
    })),
    executeCommand: vi.fn((options) => executeCommand(options)),
    getBackgroundState: vi.fn(),
    interruptTerminal: vi.fn(),
    getRecentlyClosedTerminals: vi.fn(),
    listTerminals: vi.fn(),
    closeTerminals: vi.fn(),
  },
  getConfiguration: vi.fn(() => ({
    get: vi.fn((key: string, fallback?: unknown) => {
      if (key === "masterBypass") return true;
      return fallback;
    }),
  })),
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration,
  },
}));

vi.mock("../util/paths.js", () => ({
  canonicalizePath: (inputPath: string) => inputPath,
  getWorkspaceRoots,
  isPathWithinRoot: (filePath: string, rootPath: string) =>
    filePath === rootPath || filePath.startsWith(`${rootPath}/`),
  tryGetFirstWorkspaceRoot,
}));

vi.mock("../util/pipeValidator.js", () => ({
  validateCommand,
}));

vi.mock("../util/interactiveValidator.js", () => ({
  validateInteractiveCommand,
}));

vi.mock("../util/gitMetadataWriterClassifier.js", () => ({
  classifyPredictableGitMetadataWriter,
}));

vi.mock("../terminal/sandbox/gitMetadataProtection.js", () => ({
  resolveBaselineProtectedGitMetadataForCwd,
}));

function textPayload(result: {
  content: Array<{ type: string; text?: string }>;
}) {
  const textItem = result.content[0];
  expect(textItem.type).toBe("text");
  if (textItem.type !== "text" || typeof textItem.text !== "string") {
    throw new Error("Expected text result");
  }
  return JSON.parse(textItem.text);
}

describe("handleExecuteCommand", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.clearAllMocks();
    terminalProvider.listTerminals.mockReset();
    terminalProvider.listTerminals.mockReturnValue([]);
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return true;
        return fallback;
      }),
    });
    getWorkspaceRoots.mockReturnValue(["/workspace"]);
    tryGetFirstWorkspaceRoot.mockReturnValue("/workspace");
    validateCommand.mockReturnValue(null);
    validateInteractiveCommand.mockReturnValue(null);
    classifyPredictableGitMetadataWriter.mockReturnValue(null);
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue(undefined);
    executeCommand.mockResolvedValue({
      exit_code: 0,
      output: "ok",
      output_captured: true,
      terminal_id: "term_1",
      command_sent: true,
    });
  });

  it.each(["run-once", "reject", "cancelled"] as const)(
    "records human approval wait before %s through the production panel",
    async (decision) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((_key: string, fallback?: unknown) => fallback),
      });
      const { ApprovalPanelProvider } =
        await import("../approvals/ApprovalPanelProvider.js");
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const panel = new ApprovalPanelProvider(
        {} as never,
        {
          setPendingCount: vi.fn(),
          showAlert: () => ({ dispose: vi.fn() }),
        } as never,
      );
      let card:
        | {
            id: string;
            respond: Parameters<NonNullable<typeof panel.onForwardApproval>>[1];
          }
        | undefined;
      panel.onForwardApproval = ({ request }, respond) => {
        card = { id: request.id, respond };
      };
      const recordExecutionAudit = vi.fn();
      const controller = new AbortController();
      const pending = handleExecuteCommand(
        { command: "npm test" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        panel,
        "audit-wait",
        undefined,
        {
          terminalProvider: { ...terminalProvider, recordExecutionAudit },
          getCommandApprovalPolicy: () => "manual",
          toolAbortSignal: controller.signal,
        },
      );
      try {
        await vi.waitFor(() => expect(card).toBeDefined());
        const requested = recordExecutionAudit.mock.calls
          .map(([event]) => event)
          .find((event) => event.type === "human_approval_requested");
        expect(requested).toMatchObject({ auditId: "default-audit" });
        expect(
          recordExecutionAudit.mock.calls.map(([event]) => event.type),
        ).not.toContain("human_approval_responded");
        expect(executeCommand).not.toHaveBeenCalled();
        if (decision === "cancelled") controller.abort();
        else
          card!.respond({
            type: "decision",
            id: card!.id,
            approvalKind: "command",
            decision,
          });
        await pending;
        const responded = recordExecutionAudit.mock.calls
          .map(([event]) => event)
          .find((event) => event.type === "human_approval_responded");
        expect(responded).toMatchObject({
          auditId: requested.auditId,
          resultStatus: decision,
        });
        expect(responded.occurredAt).toBeGreaterThanOrEqual(
          requested.occurredAt,
        );
        expect(executeCommand).toHaveBeenCalledTimes(
          decision === "run-once" ? 1 : 0,
        );
      } finally {
        panel.dispose();
        await pending;
      }
    },
  );

  it.each([true, "unknown"] as const)(
    "preserves sandbox helper failure evidence with launch=%s",
    async (launched) => {
      const error = new SandboxHelperFailure(
        "Sandbox helper emitted an invalid event frame",
        "protocol_validation",
        {
          channelId: "channel-failed",
          commandId: "command-failed",
          generation: 7,
        },
        launched,
      );
      error.retainedOutput = {
        output: "x".repeat(9000) + "last output",
        complete: true,
        finalized: true,
        total_bytes: 9011,
        retained_bytes: 9011,
        dropped_bytes: 0,
      };
      executeCommand.mockRejectedValueOnce(error);
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const payload = textPayload(
        await handleExecuteCommand(
          { command: "npm test" },
          { isCommandApproved: () => true } as never,
          { isRecentlyApproved: () => true } as never,
          "helper-failure",
          undefined,
          { terminalProvider },
        ),
      );
      expect(payload).toMatchObject({
        status: "failed",
        error_code: "sandbox_helper_failed",
        helper_failure_category: "protocol_validation",
        terminal_id: "channel-failed",
        command_id: "command-failed",
        process_launched: launched,
        retry_safe: false,
        may_have_side_effects: "unknown",
        output_preview_truncated: true,
      });
      expect(payload.output).toHaveLength(8000);
      expect(payload.output).toMatch(/last output$/);
      expect(payload.retry_guidance).toBeUndefined();
    },
  );

  it("reports the approved edited command on helper failure", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    executeCommand.mockRejectedValueOnce(
      new SandboxHelperFailure(
        "disposed",
        "process_disposed",
        {
          channelId: "edited-terminal",
          commandId: "edited-command",
          generation: 1,
        },
        true,
      ),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const payload = textPayload(
      await handleExecuteCommand(
        { command: "npm test" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval: () => ({
            promise: Promise.resolve({
              decision: "edit",
              editedCommand: "npm run build",
            }),
          }),
        } as never,
        "helper-edited",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "manual" },
      ),
    );
    expect(payload).toMatchObject({
      status: "failed",
      command: "npm run build",
      original_command: "npm test",
      command_modified: true,
      process_launched: true,
    });
    expect(executeCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: "npm run build" }),
    );
  });

  it("redacts helper failure output and transport messages before previewing", async () => {
    const error = new SandboxHelperFailure(
      "helper failed\nAPI_TOKEN=private-value\n",
      "transport_closed",
      { channelId: "failed", commandId: "failed-command", generation: 1 },
      true,
    );
    error.retainedOutput = {
      output: "API_TOKEN=private-value\nlast output\n",
      complete: true,
      finalized: true,
      total_bytes: 40,
      retained_bytes: 40,
      dropped_bytes: 0,
    };
    executeCommand.mockRejectedValueOnce(error);
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const payload = textPayload(
      await handleExecuteCommand(
        { command: "npm test" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "helper-redaction",
        undefined,
        { terminalProvider },
      ),
    );
    expect(payload.output).toContain("API_TOKEN=[REDACTED]");
    expect(payload.error).toContain("API_TOKEN=[REDACTED]");
    expect(JSON.stringify(payload)).not.toContain("private-value");
  });

  it.each([
    "/workspace/.git/ORIG_HEAD.lock",
    "/parent/.git/worktrees/linked/index.lock",
  ])("prioritises protected Git recovery for %s", async (lock) => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValueOnce({
      exit_code: 128,
      output: `fatal: Unable to create '${lock}': Operation not permitted`,
      output_captured: true,
      terminal_id: "git-failed",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const payload = textPayload(
      await handleExecuteCommand(
        { command: "git merge --ff-only origin/main" },
        {
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { isRecentlyApproved: () => true } as never,
        "git-lock-failure",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      ),
    );
    expect(payload.retry_guidance).toMatchObject({
      code: "protected_git_metadata",
      automatic_retry: false,
      options: [
        expect.objectContaining({
          action: "reviewed_native_retry",
          sandbox_permissions: "require_escalated",
        }),
      ],
    });
    expect(JSON.stringify(payload.retry_guidance)).not.toContain(
      "temporary_home",
    );
  });

  it("keeps other tabs executable and their approval cards actionable while one tab waits", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    const { ApprovalPanelProvider } =
      await import("../approvals/ApprovalPanelProvider.js");
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const panel = new ApprovalPanelProvider(
      {} as never,
      {
        setPendingCount: vi.fn(),
        showAlert: () => ({ dispose: vi.fn() }),
      } as never,
    );
    const cards = new Map<
      string,
      {
        id: string;
        respond: Parameters<NonNullable<typeof panel.onForwardApproval>>[1];
      }
    >();
    panel.onForwardApproval = ({ sessionId, request }, respond) => {
      cards.set(sessionId, { id: request.id, respond });
    };
    const manager = {
      isCommandApproved: (sessionId: string) => sessionId === "allowed-tab",
      findMatchingCommandRule: vi.fn(),
    };
    const providers = {
      terminalProvider,
      getCommandApprovalPolicy: () => "manual" as const,
    };
    const pending = handleExecuteCommand(
      { command: "npm test" },
      manager as never,
      panel,
      "waiting-tab",
      undefined,
      providers,
    );
    const calls = [pending];
    try {
      await vi.waitFor(() => expect(cards.has("waiting-tab")).toBe(true));
      const sameTab = handleExecuteCommand(
        { command: "npm run build" },
        manager as never,
        panel,
        "waiting-tab",
        undefined,
        providers,
      );
      calls.push(sameTab);
      const allowed = handleExecuteCommand(
        { command: "pwd" },
        manager as never,
        panel,
        "allowed-tab",
        undefined,
        providers,
      );
      calls.push(allowed);
      await vi.waitFor(() => expect(executeCommand).toHaveBeenCalledOnce());
      expect(textPayload(await allowed)).toMatchObject({
        exit_code: 0,
        approval: { by: "explicit_rule" },
      });
      expect(executeCommand.mock.calls[0][0].command).toBe("pwd");

      const other = handleExecuteCommand(
        { command: "npm run lint" },
        manager as never,
        panel,
        "other-tab",
        undefined,
        providers,
      );
      calls.push(other);
      await vi.waitFor(() => expect(cards.has("other-tab")).toBe(true));
      const otherCard = cards.get("other-tab")!;
      expect(
        otherCard.respond({
          type: "decision",
          id: otherCard.id,
          approvalKind: "command",
          decision: "reject",
        }),
      ).toBe(true);
      expect(textPayload(await other)).toMatchObject({
        status: "rejected_by_user",
      });
      expect(executeCommand).toHaveBeenCalledOnce();

      const first = cards.get("waiting-tab")!;
      first.respond({
        type: "decision",
        id: first.id,
        approvalKind: "command",
        decision: "reject",
      });
      await pending;
      await vi.waitFor(() =>
        expect(cards.get("waiting-tab")?.id).not.toBe(first.id),
      );
      const next = cards.get("waiting-tab")!;
      next.respond({
        type: "decision",
        id: next.id,
        approvalKind: "command",
        decision: "reject",
      });
      await sameTab;
    } finally {
      // Reject future cards too, so a failed assertion cannot strand a gate waiter.
      panel.onForwardApproval = ({ request }, respond) => {
        respond({
          type: "decision",
          id: request.id,
          approvalKind: request.kind,
          decision: "reject",
        });
      };
      panel.dispose();
      await Promise.all(calls);
    }
  });

  it.each([
    "git merge --ff-only origin/main",
    "printf 'y\\nn\\n' | git -c color.ui=false add --patch -- src/a.ts && printf 'n\\ny\\n' | git -c color.ui=false add --patch -- src/b.ts",
  ])(
    "recognizes %s through the production classifier before launch",
    async (command) => {
      const actual = await vi.importActual<
        typeof import("../util/gitMetadataWriterClassifier.js")
      >("../util/gitMetadataWriterClassifier.js");
      classifyPredictableGitMetadataWriter.mockImplementation(
        actual.classifyPredictableGitMetadataWriter,
      );
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });

      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command, cwd: "/workspace" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-patch-prelaunch",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      expect(textPayload(result)).toMatchObject({
        status: "retry_required",
        capability_code: "protected_git_metadata",
        command,
        command_sent: false,
        process_launched: false,
        required_sandbox_permissions: "require_escalated",
      });
      expect(executeCommand).not.toHaveBeenCalled();
    },
  );

  it("preserves internal Git failure evidence despite a zero shell exit code", async () => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValue({
      exit_code: 0,
      output:
        "fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted\nerror: 'git apply' failed\n",
      output_captured: true,
      terminal_id: "term_patch_denial",
      command_sent: true,
      process_launched: true,
    });
    const command =
      "printf 'y\\n' | git -c color.ui=false add --patch -- src/a.ts";
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command, cwd: "/workspace", output_grep: "no-match" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-patch-postlaunch",
      undefined,
      { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
    );
    expect(textPayload(result)).toMatchObject({
      exit_code: 0,
      capability_code: "protected_git_metadata",
      failure_evidence: { code: "git_apply_failed" },
      retry_guidance: {
        automatic_retry: false,
        options: [
          expect.objectContaining({
            command,
            sandbox_permissions: "require_escalated",
          }),
        ],
      },
    });
    expect(executeCommand).toHaveBeenCalledOnce();
  });

  it.each([undefined, "no-match"])(
    "preserves a masked Git denial with output_grep=%s",
    async (output_grep) => {
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
        deniedWrite: ["/workspace/.git"],
      });
      executeCommand.mockResolvedValue({
        exit_code: 0,
        output:
          "fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted\nmain\n",
        output_captured: true,
        terminal_id: "term_switch_denial",
        command_sent: true,
        process_launched: true,
      });
      const command =
        "git status --short; git switch main && git merge --ff-only origin/main; git branch --show-current; git status --short";
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command, cwd: "/workspace", output_grep },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-switch-postlaunch",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        exit_code: 0,
        capability_code: "protected_git_metadata",
        protected_path: "/workspace/.git",
        failure_evidence: { code: "protected_git_write_denied" },
        retry_guidance: {
          automatic_retry: false,
          options: [
            expect.objectContaining({
              command,
              sandbox_permissions: "require_escalated",
              reviewed_native_execution: true,
            }),
          ],
        },
      });
      if (output_grep) expect(payload.output).not.toContain("index.lock");
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      name: "relative FETCH_HEAD",
      marker: "/workspace/.git",
      deniedWrite: ["/workspace/.git"],
      output: "error: cannot open '.git/FETCH_HEAD': Permission denied\nmain\n",
    },
    {
      name: "linked-worktree metadata",
      marker: "/workspace/.git",
      deniedWrite: ["/workspace/.git", "/primary/.git/worktrees/linked"],
      output:
        "fatal: Unable to create '/primary/.git/worktrees/linked/index.lock': Operation not permitted\nmain\n",
    },
  ])(
    "recognizes a masked denial for $name",
    async ({ marker, deniedWrite, output }) => {
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker,
        deniedWrite,
      });
      executeCommand.mockResolvedValue({
        exit_code: 0,
        output,
        output_captured: true,
        terminal_id: "term_git_denial",
        command_sent: true,
        process_launched: true,
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        {
          command: "git fetch origin main; git status --short",
          cwd: "/workspace",
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-git-masked-path",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      expect(textPayload(result)).toMatchObject({
        exit_code: 0,
        capability_code: "protected_git_metadata",
        failure_evidence: { code: "protected_git_write_denied" },
      });
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      name: "quoted fixture without a denial",
      output: "expected fixture text: /workspace/.git/index.lock",
    },
    {
      name: "unrelated repository",
      output:
        "fatal: Unable to create '/other/.git/index.lock': Operation not permitted",
    },
    {
      name: "similar path prefix",
      output:
        "fatal: Unable to create '/workspace/.git-other/index.lock': Operation not permitted",
    },
    {
      name: "path and denial on separate lines",
      output: "/workspace/.git/index.lock\nfatal: Operation not permitted",
    },
    {
      name: "prefixed fixture diagnostic",
      output:
        "fixture: fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted",
    },
    {
      name: "unfinished command",
      output:
        "fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted",
      state: { exit_code: null, is_running: true },
    },
    {
      name: "unlaunched command",
      output:
        "fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted",
      state: { process_launched: false },
    },
    {
      name: "native execution",
      output:
        "fatal: Unable to create '/workspace/.git/index.lock': Operation not permitted",
      policy: "manual" as const,
    },
  ])(
    "does not classify masked Git failure evidence for $name",
    async ({ output, state, policy }) => {
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
        deniedWrite: ["/workspace/.git"],
      });
      executeCommand.mockResolvedValue({
        exit_code: 0,
        output,
        output_captured: true,
        terminal_id: "term_git_non_denial",
        command_sent: true,
        process_launched: true,
        ...state,
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "git switch main; git status --short", cwd: "/workspace" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-git-masked-negative",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => policy ?? "approve-for-me",
        },
      );
      expect(textPayload(result)).not.toHaveProperty(
        "capability_code",
        "protected_git_metadata",
      );
      expect(textPayload(result)).not.toHaveProperty("failure_evidence");
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it("adds protected Git recovery after an unclassified sandbox denial", async () => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output:
        "error: unable to create '/workspace/.git/index.lock': Operation not permitted",
      output_captured: true,
      terminal_id: "term_git_denial",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "hk fix", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-postlaunch",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      capability_code: "protected_git_metadata",
      protected_path: "/workspace/.git",
      retry_guidance: {
        code: "protected_git_metadata",
        automatic_retry: false,
        options: [
          expect.objectContaining({
            sandbox_permissions: "require_escalated",
            command: "hk fix",
          }),
        ],
      },
    });
  });

  it("adds protected Git recovery when a script is denied a write under .git", async () => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValue({
      exit_code: 2,
      output:
        "Error: EPERM: operation not permitted, mkdir '/workspace/.git/agentlink-preflight/0cec65d2'",
      output_captured: true,
      terminal_id: "term_git_script_denial",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm run preflight", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-script-denial",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      exit_code: 2,
      capability_code: "protected_git_metadata",
      retry_guidance: {
        code: "protected_git_metadata",
        options: [
          expect.objectContaining({
            sandbox_permissions: "require_escalated",
            command: "npm run preflight",
          }),
        ],
      },
    });
  });

  it("does not treat a denial on a .git-prefixed sibling path as protected", async () => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output:
        "Error: EPERM: operation not permitted, open '/workspace/.github/workflows/ci.yml'",
      output_captured: true,
      terminal_id: "term_git_sibling",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm run gen", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-sibling",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).not.toHaveProperty("retry_guidance");
  });

  it("does not trust a quoted protected path without a denial signature", async () => {
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output: "expected fixture text: /workspace/.git/index.lock",
      output_captured: true,
      terminal_id: "term_git_quote",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "rg index.lock", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-quote",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).not.toHaveProperty("retry_guidance");
  });

  it("returns native escalation guidance for a git init chain against the protected absent marker", async () => {
    const command =
      "git init -b main && git remote add origin git@github-personal:owner/repo.git && git status --short --branch";
    classifyPredictableGitMetadataWriter.mockReturnValue({
      kind: "predictable_git_metadata_writer",
      subcommands: ["init", "remote"],
    });
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
      markerExists: false,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-init-preflight",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(resolveBaselineProtectedGitMetadataForCwd).toHaveBeenCalledWith(
      "/workspace",
      ["/workspace"],
      { includeAbsentWorkspaceMarker: true },
    );
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      command,
      capability_code: "protected_git_metadata",
      git_subcommands: ["init", "remote"],
      protected_path: "/workspace/.git",
      required_sandbox_permissions: "require_escalated",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
    });
  });

  it.each([
    {
      command:
        "git apply --cached --check /tmp/notes.patch && git apply --cached /tmp/notes.patch && git add -- src/a.ts",
      subcommands: ["apply", "add"],
    },
    {
      command: "git apply --index --check --apply /tmp/notes.patch",
      subcommands: ["apply"],
    },
    {
      command:
        "git diff --cached --quiet && git diff -- src/a.ts | python3 -c 'import sys; print(sys.stdin.read())' | git apply --cached && git add -- docs/a.md",
      subcommands: ["apply", "add"],
    },
    {
      command:
        "git add src/a.ts && git diff --cached --stat && git diff --cached --name-only && git ls-files plans && git commit -m fix",
      subcommands: ["add", "commit"],
    },
    {
      command:
        'git diff --cached --check && git diff --cached --stat && git diff --stat && test -z "$(git ls-files plans)" && test -z "$(git diff --cached --name-only -- plans)" && git commit -m "feat: add desktop MCP management and harden agent recovery"',
      subcommands: ["commit"],
    },
    {
      command:
        "git ls-files -z plans | xargs -0 git add -- && git commit -m 'stage tracked plan files'",
      subcommands: ["add", "commit"],
    },
    {
      command:
        "git status --short --branch && git config --local user.email example@example.com && git remote add origin git@github-personal:owner/repo.git && git var GIT_AUTHOR_IDENT && git remote -v && git add -A && git diff --cached --check",
      subcommands: ["config", "remote", "add"],
    },
  ])(
    "preflights a mixed Git chain using the production classifier: $command",
    async ({ command, subcommands }) => {
      const actual = await vi.importActual<
        typeof import("../util/gitMetadataWriterClassifier.js")
      >("../util/gitMetadataWriterClassifier.js");
      classifyPredictableGitMetadataWriter.mockImplementation(
        actual.classifyPredictableGitMetadataWriter,
      );
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-git-chain-preflight",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "retry_required",
        command,
        capability_code: "protected_git_metadata",
        ...(subcommands.length === 1
          ? { git_subcommand: subcommands[0] }
          : { git_subcommands: subcommands }),
        required_sandbox_permissions: "require_escalated",
        reason:
          "The workspace sandbox keeps this repository's Git metadata read-only. Retry the exact command with native escalation; an applicable native allow rule or fresh review must authorize it.",
        command_sent: false,
        process_launched: false,
        retry_safe: true,
        failure_stage: "validation",
      });
    },
  );

  it.each([
    'git apply --cached --check "$AL_FILE(patch)" && git apply --cached "$AL_FILE(patch)" && git add -- src/a.ts',
    "git apply --index --check --apply $AL_FILE(patch)",
    "cat $AL_FILE(patch) | git apply --cached",
  ])(
    "preflights inline apply without leaving stale retry paths: %s",
    async (command) => {
      const actual = await vi.importActual<
        typeof import("../util/gitMetadataWriterClassifier.js")
      >("../util/gitMetadataWriterClassifier.js");
      classifyPredictableGitMetadataWriter.mockImplementation(
        actual.classifyPredictableGitMetadataWriter,
      );
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const files = [
        { name: "patch", content: "distinctive patch bytes\n", ext: "diff" },
      ];
      const result = await handleExecuteCommand(
        { command, files },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-inline-apply-preflight",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      const prepared =
        await terminalProvider.prepareExecution.mock.results[0].value;
      const filePath =
        terminalProvider.prepareExecution.mock.calls[0][0].sandboxInlineFiles[0]
          .path;
      expect(prepared.dispose).toHaveBeenCalledOnce();
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
      expect(fs.existsSync(filePath)).toBe(false);
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        status: "retry_required",
        capability_code: "protected_git_metadata",
        command_template: command,
        command_sent: false,
        process_launched: false,
        inline_files: [
          {
            name: "patch",
            bytes: Buffer.byteLength(files[0].content),
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        ],
        retry_guidance: {
          automatic_retry: false,
          message: expect.stringContaining("original files payload"),
          options: [
            {
              action: "resubmit_inline_files",
              command,
              sandbox_permissions: "require_escalated",
              requires_original_files: true,
            },
          ],
        },
      });
      expect(payload.reason).toContain("Follow retry_guidance");
      expect(payload.reason).not.toContain("Retry the exact command");
      expect(payload.retry_guidance.options[0].command).not.toContain(filePath);
      expect(JSON.stringify(payload)).not.toContain(files[0].content.trim());
    },
  );

  it.each([
    ["--cached", false],
    ["--index", false],
    ["--cached", true],
    ["--index", true],
  ] as const)(
    "does not request native metadata access for %s checks (inline %s)",
    async (mode, inline) => {
      const actual = await vi.importActual<
        typeof import("../util/gitMetadataWriterClassifier.js")
      >("../util/gitMetadataWriterClassifier.js");
      classifyPredictableGitMetadataWriter.mockImplementation(
        actual.classifyPredictableGitMetadataWriter,
      );
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        {
          command: `git apply ${mode} --check ${inline ? "$AL_FILE(patch)" : "/tmp/check.patch"}`,
          ...(inline
            ? { files: [{ name: "patch", content: "check fixture" }] }
            : {}),
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-apply-check-only",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      );
      expect(textPayload(result)).toMatchObject({
        exit_code: 0,
        security: { route: "sandbox" },
      });
      expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
      expect(terminalProvider.executeCommand).toHaveBeenCalledOnce();
    },
  );

  it("requires a new invocation rather than restoring an edited inline template", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    const actual = await vi.importActual<
      typeof import("../util/gitMetadataWriterClassifier.js")
    >("../util/gitMetadataWriterClassifier.js");
    classifyPredictableGitMetadataWriter.mockImplementation(
      actual.classifyPredictableGitMetadataWriter,
    );
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    const prepareExecution = vi.fn(async (options, context) =>
      terminalProvider.prepareExecution(options, {
        ...context,
        requiredAuthority: "sandbox",
      }),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      {
        command: "cat $AL_FILE(patch)",
        files: [{ name: "patch", content: "edited patch bytes" }],
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: `${prepareExecution.mock.calls[0][0].command} | git apply --cached`,
          }),
        })),
      } as never,
      "session-edit-inline-apply",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "manual",
      },
    );
    const payload = textPayload(result);
    expect(payload).toMatchObject({
      status: "retry_required",
      original_command: "cat $AL_FILE(patch)",
      command_sent: false,
      process_launched: false,
      retry_guidance: {
        automatic_retry: false,
        options: [],
        message: expect.stringContaining("new explicit invocation"),
      },
    });
    expect(payload.command_template).toBeUndefined();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    const prepared = await prepareExecution.mock.results[0].value;
    expect(prepared.dispose).toHaveBeenCalledOnce();
    expect(
      fs.existsSync(
        prepareExecution.mock.calls[0][0].sandboxInlineFiles[0].path,
      ),
    ).toBe(false);
  });

  it.each(["forbidden", "read-only"] as const)(
    "keeps %s restrictions ahead of apply preflight",
    async (restriction) => {
      const actual = await vi.importActual<
        typeof import("../util/gitMetadataWriterClassifier.js")
      >("../util/gitMetadataWriterClassifier.js");
      classifyPredictableGitMetadataWriter.mockImplementation(
        actual.classifyPredictableGitMetadataWriter,
      );
      const command = "git apply --cached --check /tmp/notes.patch";
      const rules = {
        session:
          restriction === "forbidden"
            ? [
                {
                  pattern: command,
                  mode: "exact" as const,
                  decision: "forbidden" as const,
                },
              ]
            : [],
        project: [],
        global: [],
      };
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command },
        {
          evaluateCommandRules: (_sessionId: string, text: string) =>
            evaluateCommandRulePolicy(rules, text),
          isCommandApproved: () => true,
        } as never,
        { isRecentlyApproved: () => true } as never,
        "session-restricted-apply",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          ...(restriction === "read-only"
            ? { commandExecutionPolicy: "read-only" as const }
            : {}),
        },
      );
      expect(textPayload(result)).toMatchObject({
        status: "rejected",
        command_sent: false,
      });
      expect(classifyPredictableGitMetadataWriter).not.toHaveBeenCalled();
      expect(terminalProvider.prepareExecution).not.toHaveBeenCalled();
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    },
  );

  it("returns native escalation guidance after resolving a protected Git writer to the sandbox", async () => {
    classifyPredictableGitMetadataWriter.mockReturnValue({
      kind: "predictable_git_metadata_writer",
      subcommands: ["commit"],
    });
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git commit -m fix" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-preflight",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(classifyPredictableGitMetadataWriter).toHaveBeenCalledWith({
      command: "git commit -m fix",
      hasEnvironmentOverrides: false,
      hasInlineFiles: false,
    });
    expect(resolveBaselineProtectedGitMetadataForCwd).toHaveBeenCalledWith(
      "/workspace",
      ["/workspace"],
      { includeAbsentWorkspaceMarker: false },
    );
    expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      command: "git commit -m fix",
      capability_code: "protected_git_metadata",
      git_subcommand: "commit",
      protected_path: "/workspace/.git",
      required_sandbox_permissions: "require_escalated",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "validation",
    });
  });

  it.each([
    {
      command: "git add src/a.ts && git commit -m fix",
      subcommands: ["add", "commit"],
      sandbox_permissions: undefined,
      reason: undefined,
    },
    {
      command: "git fetch --depth=1 origin",
      subcommands: ["fetch"],
      sandbox_permissions: "require_managed_network" as const,
      reason: "Refresh the reviewed remote refs.",
    },
    {
      command: "git rebase main",
      subcommands: ["rebase"],
      sandbox_permissions: undefined,
      reason: undefined,
    },
  ])(
    "returns escalation guidance for protected writer $command",
    async ({ command, subcommands, sandbox_permissions, reason }) => {
      classifyPredictableGitMetadataWriter.mockReturnValue({
        kind: "predictable_git_metadata_writer",
        subcommands,
      });
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command, sandbox_permissions, reason },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        `session-git-${subcommands.join("-")}`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          networkApprovalReviewer: {
            review: async () => ({
              outcome: "allow",
              risk: "medium",
              userAuthorization: "high",
              rationale: "The destination is user-requested",
              model: "review-model",
              status: "reviewed",
            }),
          },
        },
      );

      expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        status: "retry_required",
        command,
        capability_code: "protected_git_metadata",
        protected_path: "/workspace/.git",
        required_sandbox_permissions: "require_escalated",
        command_sent: false,
        process_launched: false,
        retry_safe: true,
      });
      if (subcommands.length === 1) {
        expect(payload.git_subcommand).toBe(subcommands[0]);
        expect(payload.git_subcommands).toBeUndefined();
      } else {
        expect(payload.git_subcommands).toEqual(subcommands);
        expect(payload.git_subcommand).toBeUndefined();
      }
    },
  );

  it.each([
    {
      guard: "environment overrides",
      params: { command: "git status --short", env: { CI: "1" } },
      expectedCommand: "git status --short",
      hasEnvironmentOverrides: true,
      hasInlineFiles: false,
    },
    {
      guard: "inline files",
      params: {
        command: "git status --short $AL_FILE(input)",
        files: [{ name: "input", content: "fixture" }],
      },
      expectedCommand: expect.stringMatching(/^git status --short /),
      hasEnvironmentOverrides: false,
      hasInlineFiles: true,
    },
  ])(
    "bypasses Git metadata resolution for non-writers with $guard",
    async ({
      params,
      expectedCommand,
      hasEnvironmentOverrides,
      hasInlineFiles,
    }) => {
      const { handleExecuteCommand } = await import("./executeCommand.js");

      await handleExecuteCommand(
        params,
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        `session-git-bypass-${hasInlineFiles ? "files" : "env"}`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      expect(classifyPredictableGitMetadataWriter).toHaveBeenCalledWith({
        command: expectedCommand,
        hasEnvironmentOverrides,
        hasInlineFiles,
      });
      expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
      expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    },
  );

  it("executes a classified writer when the cwd has no protected baseline Git metadata", async () => {
    classifyPredictableGitMetadataWriter.mockReturnValue({
      kind: "predictable_git_metadata_writer",
      subcommands: ["add"],
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "git add src/index.ts" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-unprotected",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(resolveBaselineProtectedGitMetadataForCwd).toHaveBeenCalledOnce();
    expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    expect(terminalProvider.executeCommand).toHaveBeenCalledOnce();
  });

  it("fails closed after route preparation when Git metadata resolution fails", async () => {
    classifyPredictableGitMetadataWriter.mockReturnValue({
      kind: "predictable_git_metadata_writer",
      subcommands: ["add"],
    });
    resolveBaselineProtectedGitMetadataForCwd.mockRejectedValue(
      new Error("invalid Git metadata marker"),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git add src/index.ts" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-resolution-error",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("invalid Git metadata marker"),
      capability_code: "protected_git_metadata",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "validation",
    });
  });

  it("does not preflight Git metadata when preparation selects a native route", async () => {
    classifyPredictableGitMetadataWriter.mockReturnValue({
      kind: "predictable_git_metadata_writer",
      subcommands: ["commit"],
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "git commit -m fix" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-git-native-route",
      undefined,
      { terminalProvider },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    expect(classifyPredictableGitMetadataWriter).not.toHaveBeenCalled();
    expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
    expect(terminalProvider.executeCommand).toHaveBeenCalledOnce();
  });

  it("prepares exact execution before master bypass and consumes the same lease", async () => {
    const order: string[] = [];
    const execute = vi.fn(async () => {
      order.push("execute");
      return {
        exit_code: 0,
        output: "prepared",
        output_captured: true,
        terminal_id: "prepared-1",
      };
    });
    const dispose = vi.fn(() => order.push("dispose"));
    const prepareExecution = vi.fn(async () => {
      order.push("prepare");
      return {
        security: {
          auditId: "audit-1",
          route: "sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          executionSurface: "verified-sandbox" as const,
          requiredAuthority: "sandbox" as const,
          permissionIntent: "default" as const,
          approvalRequirement: "policy" as const,
          authorityReason: "approval-policy" as const,
          approvalPolicySnapshot: "on-request" as const,
          approvalReviewerSnapshot: "auto-review" as const,
          executionPresetSnapshot: "workspace-write" as const,
          commandApprovalPolicySnapshot: "approve-for-me" as const,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose,
      };
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      { isCommandApproved: () => false } as never,
      { isRecentlyApproved: () => false } as never,
      "session-prepared-master",
      undefined,
      {
        terminalProvider: {
          ...terminalProvider,
          prepareExecution,
        },
      },
    );

    expect(order).toEqual(["prepare", "execute"]);
    expect(prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "npm test",
        cwd: "/workspace",
        sandboxSessionId: "session-prepared-master",
        sandboxCapabilityRequest: undefined,
        onManagedNetworkRequest: undefined,
      }),
      {
        requiredAuthority: "native-agent",
        permissionIntent: "default",
        approvalRequirement: "policy",
        authorityReason: "approval-policy",
        approvalPolicySnapshot: "on-request" as const,
        approvalReviewerSnapshot: "user" as const,
        executionPresetSnapshot: "native-manual" as const,
        commandApprovalPolicySnapshot: "manual",
      },
    );
    expect(dispose).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      output: "prepared",
      approval: { by: "master_bypass" },
      security: { auditId: "audit-1", route: "sandbox" },
    });
  });

  it("disposes prepared execution when the user rejects approval", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const execute = vi.fn();
    const dispose = vi.fn();
    const prepareExecution = vi.fn(async () => ({
      security: {
        auditId: "audit-rejected",
        route: "sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        executionSurface: "verified-sandbox" as const,
        requiredAuthority: "sandbox" as const,
        permissionIntent: "default" as const,
        approvalRequirement: "policy" as const,
        authorityReason: "approval-policy" as const,
        approvalPolicySnapshot: "on-request" as const,
        approvalReviewerSnapshot: "auto-review" as const,
        executionPresetSnapshot: "workspace-write" as const,
        commandApprovalPolicySnapshot: "approve-for-me" as const,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute,
      dispose,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm install package" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({ decision: "reject" }),
        })),
      } as never,
      "session-prepared-reject",
      undefined,
      {
        terminalProvider: {
          ...terminalProvider,
          prepareExecution,
        },
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(textPayload(result)).toMatchObject({ status: "rejected_by_user" });
    expect(prepareExecution).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes and re-prepares the exact descriptor after a human edit", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const firstDispose = vi.fn();
    const secondExecute = vi.fn(async () => ({
      exit_code: 0,
      output: "edited",
      output_captured: true,
      terminal_id: "edited-1",
    }));
    const security = {
      auditId: "audit-edit",
      route: "sandbox" as const,
      confinement: "verified-baseline" as const,
      routeReason: "verified-local-macos" as const,
      executionSurface: "verified-sandbox" as const,
      requiredAuthority: "sandbox" as const,
      approvalPolicySnapshot: "on-request" as const,
      approvalReviewerSnapshot: "auto-review" as const,
      executionPresetSnapshot: "workspace-write" as const,
      commandApprovalPolicySnapshot: "approve-for-me" as const,
      executionPolicy: "sandbox-baseline-v2" as const,
      preparedAt: 100,
      sandbox: {
        attestationId: "attestation-1",
        attestationVersion: "sandbox-behavior-v1",
        policyVersion: "policy-v1",
        profileId: "workspace-write",
        backend: "seatbelt" as const,
        architecture: "arm64" as const,
        capabilities: {
          backend: "seatbelt",
          processTree: true,
          filesystemRead: "isolated" as const,
          filesystemWrite: "strict" as const,
          network: "blocked" as const,
          privateHome: true,
          privateTmp: false,
          hostIpcBlocked: false,
          resourceLimits: "partial" as const,
          warnings: [],
        },
      },
    };
    const prepareExecution = vi
      .fn()
      .mockResolvedValueOnce({
        security,
        execute: vi.fn(),
        dispose: firstDispose,
      })
      .mockResolvedValueOnce({
        security: { ...security, auditId: "audit-edited" },
        execute: secondExecute,
        dispose: vi.fn(),
      });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: "npm test -- --runInBand",
          }),
        })),
      } as never,
      "session-edit-reprepare",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(prepareExecution.mock.calls[0][0].command).toBe("npm test");
    expect(prepareExecution.mock.calls[1][0].command).toBe(
      "npm test -- --runInBand",
    );
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(secondExecute).toHaveBeenCalledTimes(1);
    expect(textPayload(result)).toMatchObject({
      output: "edited",
      command_modified: true,
      command: "npm test -- --runInBand",
      security: { auditId: "audit-edited" },
    });
  });

  it("reports the edited effective command when native shell startup times out", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const baseSecurity = {
      auditId: "audit-edit-timeout",
      route: "native" as const,
      confinement: "native-unsandboxed" as const,
      routeReason: "verified-local-macos" as const,
      executionSurface: "agentlink-native" as const,
      requiredAuthority: "native-agent" as const,
      approvalPolicySnapshot: "on-request" as const,
      approvalReviewerSnapshot: "user" as const,
      executionPresetSnapshot: "native-manual" as const,
      commandApprovalPolicySnapshot: "manual" as const,
      executionPolicy: "native-legacy-v1" as const,
      preparedAt: 100,
    };
    const firstDispose = vi.fn();
    const prepareExecution = vi
      .fn()
      .mockResolvedValueOnce({
        security: baseSecurity,
        execute: vi.fn(),
        dispose: firstDispose,
      })
      .mockResolvedValueOnce({
        security: { ...baseSecurity, auditId: "audit-edited-timeout" },
        execute: vi.fn(async () => {
          throw new Error("Native Agent shell integration startup timed out");
        }),
        dispose: vi.fn(),
      });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: "npm test -- --runInBand",
          }),
        })),
      } as never,
      "session-edited-native-startup-timeout",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(firstDispose).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "native_shell_startup_timeout",
      command: "npm test -- --runInBand",
      original_command: "npm test",
      command_modified: true,
      command_sent: false,
      process_launched: false,
      retry_guidance: { code: "native_shell_startup_timeout" },
    });
  });

  it("returns Git escalation guidance for a human-edited writer and revokes the first lease", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    classifyPredictableGitMetadataWriter.mockImplementation(({ command }) =>
      command === "git commit -m fix"
        ? {
            kind: "predictable_git_metadata_writer",
            subcommands: ["commit"],
          }
        : null,
    );
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    const dispose = vi.fn();
    const execute = vi.fn();
    const recordExecutionAudit = vi.fn();
    const prepareExecution = vi.fn(async () => ({
      security: {
        auditId: "audit-before-git-edit",
        route: "sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        executionSurface: "verified-sandbox" as const,
        requiredAuthority: "sandbox" as const,
        permissionIntent: "default" as const,
        approvalRequirement: "policy" as const,
        authorityReason: "approval-policy" as const,
        approvalPolicySnapshot: "on-request" as const,
        approvalReviewerSnapshot: "user" as const,
        executionPresetSnapshot: "workspace-write" as const,
        commandApprovalPolicySnapshot: "manual" as const,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute,
      dispose,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: "git commit -m fix",
          }),
        })),
      } as never,
      "session-edit-to-git",
      undefined,
      {
        terminalProvider: {
          ...terminalProvider,
          prepareExecution,
          recordExecutionAudit,
        },
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(classifyPredictableGitMetadataWriter.mock.calls).toEqual([
      [
        {
          command: "npm test",
          hasEnvironmentOverrides: false,
          hasInlineFiles: false,
        },
      ],
      [
        {
          command: "git commit -m fix",
          hasEnvironmentOverrides: false,
          hasInlineFiles: false,
        },
      ],
    ]);
    expect(resolveBaselineProtectedGitMetadataForCwd).toHaveBeenCalledOnce();
    expect(prepareExecution).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(recordExecutionAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preparation_revoked",
        auditId: "audit-before-git-edit",
        resultStatus: "protected_git_metadata",
      }),
    );
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      command: "git commit -m fix",
      original_command: "npm test",
      capability_code: "protected_git_metadata",
      required_sandbox_permissions: "require_escalated",
      command_sent: false,
      process_launched: false,
    });
  });

  it("does not repeat Git preflight when approval leaves the command unchanged", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({ decision: "run-once" }),
        })),
      } as never,
      "session-unchanged-preflight",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(classifyPredictableGitMetadataWriter).toHaveBeenCalledOnce();
    expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
    expect(terminalProvider.prepareExecution).toHaveBeenCalledOnce();
    expect(terminalProvider.executeCommand).toHaveBeenCalledOnce();
  });

  it("re-prepares an edited native escalation without changing authority", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const firstExecute = vi.fn();
    const firstDispose = vi.fn();
    const secondExecute = vi.fn(async () => ({
      exit_code: 0,
      output: "edited native build",
      output_captured: true,
      terminal_id: "native-edited-1",
      execution_mode: "native_pty" as const,
    }));
    const secondDispose = vi.fn();
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId:
          options.command === "dotnet build"
            ? "audit-native-edit-first"
            : "audit-native-edit-second",
        route: "native" as const,
        executionSurface: "agentlink-native" as const,
        confinement: "native-unsandboxed" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "native-legacy-v1" as const,
        preparedAt: options.command === "dotnet build" ? 100 : 101,
      },
      execute:
        options.command === "dotnet build" ? firstExecute : secondExecute,
      dispose:
        options.command === "dotnet build" ? firstDispose : secondDispose,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({
        decision: "edit",
        editedCommand: "dotnet build --no-restore",
      }),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "The exact native command needs human confirmation",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "dotnet build",
        sandbox_permissions: "require_escalated",
        reason: "The SDK requires a host facility.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-native-edit",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(classifyPredictableGitMetadataWriter).not.toHaveBeenCalled();
    expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(
      prepareExecution.mock.calls.map(([options, routeContext]) => ({
        command: options.command,
        requiredAuthority: routeContext.requiredAuthority,
        permissionIntent: routeContext.permissionIntent,
      })),
    ).toEqual([
      {
        command: "dotnet build",
        requiredAuthority: "native-agent",
        permissionIntent: "native-escalation",
      },
      {
        command: "dotnet build --no-restore",
        requiredAuthority: "native-agent",
        permissionIntent: "native-escalation",
      },
    ]);
    expect(firstDispose).toHaveBeenCalledOnce();
    expect(firstExecute).not.toHaveBeenCalled();
    expect(secondExecute).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      output: "edited native build",
      command_modified: true,
      original_command: "dotnet build",
      command: "dotnet build --no-restore",
      security: {
        auditId: "audit-native-edit-second",
        route: "native",
        requiredAuthority: "native-agent",
        permissionIntent: "native-escalation",
      },
    });
  });

  it("rejects an edited command when its sandbox grant changes", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const firstDispose = vi.fn();
    const secondDispose = vi.fn();
    const execute = vi.fn();
    const security = {
      auditId: "audit-sandbox",
      route: "sandbox" as const,
      confinement: "verified-baseline" as const,
      routeReason: "verified-local-macos" as const,
      executionSurface: "verified-sandbox" as const,
      requiredAuthority: "sandbox" as const,
      permissionIntent: "additional-permissions" as const,
      approvalRequirement: "explicit-permissions" as const,
      authorityReason: "additional-permissions" as const,
      approvalPolicySnapshot: "on-request" as const,
      approvalReviewerSnapshot: "auto-review" as const,
      executionPresetSnapshot: "workspace-write" as const,
      commandApprovalPolicySnapshot: "approve-for-me" as const,
      executionPolicy: "sandbox-baseline-v2" as const,
      preparedAt: 100,
      sandbox: {
        attestationId: "attestation-1",
        attestationVersion: "sandbox-behavior-v1",
        policyVersion: "policy-v1",
        profileId: "workspace-write",
        backend: "seatbelt" as const,
        architecture: "arm64" as const,
        capabilities: { network: "proxy-only" as const },
        grant: { grantId: "grant-1", auditId: "network-audit-1" },
      },
    };
    const prepareExecution = vi
      .fn()
      .mockResolvedValueOnce({
        security,
        execute,
        dispose: firstDispose,
      })
      .mockResolvedValueOnce({
        security: {
          ...security,
          auditId: "audit-sandbox-edited",
          preparedAt: 101,
          sandbox: {
            ...security.sandbox,
            grant: { grantId: "grant-2", auditId: "network-audit-2" },
          },
        },
        execute,
        dispose: secondDispose,
      });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: "npm test -- --runInBand",
          }),
        })),
      } as never,
      "session-edit-basis-change",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("security basis changed"),
    });
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(secondDispose).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("forces and forwards a temporary HOME through the sandbox terminal request", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test", temporary_home: true },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-temporary-home",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "npm test",
        temporaryHome: true,
        sandboxSessionId: "session-temporary-home",
      }),
      expect.objectContaining({
        requiredAuthority: "sandbox",
        permissionIntent: "default",
      }),
    );
    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(executeCommand).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "human" },
      security: { route: "sandbox" },
    });
  });

  it.each([
    {
      case: "manual approval policy",
      params: { command: "npm test", temporary_home: true as const },
      policy: "manual" as const,
      reason: "requires Approve for Me",
    },
    {
      case: "native escalation",
      params: {
        command: "npm test",
        temporary_home: true as const,
        sandbox_permissions: "require_escalated" as const,
        reason: "Needs native execution",
      },
      policy: "approve-for-me" as const,
      reason: "cannot be combined",
    },
    {
      case: "background execution",
      params: {
        command: "npm test",
        temporary_home: true as const,
        background: true,
      },
      policy: "approve-for-me" as const,
      reason: "limited to foreground",
    },
    {
      case: "explicit HOME override",
      params: { command: "npm test", env: { HOME: "/tmp/home" } },
      policy: "approve-for-me" as const,
      reason: "Use temporary_home=true",
    },
  ])(
    "rejects temporary-home incompatible $case before preparation",
    async ({ params, policy, reason }) => {
      const prepareExecution = vi.fn();
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        params,
        { isCommandApproved: () => false } as never,
        { enqueueCommandApproval } as never,
        `session-temporary-home-${policy}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => policy,
        },
      );

      expect(textPayload(result)).toMatchObject({
        status: "rejected",
        reason: expect.stringContaining(reason),
        command_sent: false,
      });
      expect(prepareExecution).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
    },
  );

  it("allows a HOME override on a reviewed manual native route", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test", env: { HOME: "/tmp/home" } },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-manual-home",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      expect.any(String),
      "npm test",
      expect.objectContaining({ bypassRecentApproval: true }),
    );
    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ env: { HOME: "/tmp/home" } }),
      expect.objectContaining({ requiredAuthority: "native-agent" }),
    );
    expect(textPayload(result)).toMatchObject({
      approval: { by: "human" },
      security: { route: "native" },
    });
  });

  it("returns explicit unavailable output before validation or approvals when no terminal provider is supplied", async () => {
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "go test ./..." },
      {
        isCommandApproved: vi.fn(() => false),
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: vi.fn(() => false),
        enqueueCommandApproval,
      } as never,
      "session-unavailable",
    );

    expect(validateCommand).not.toHaveBeenCalled();
    expect(validateInteractiveCommand).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toEqual({
      error:
        "Command execution is unavailable in this runtime. Provide a TerminalProvider to enable execute_command.",
      command: "go test ./...",
      command_sent: false,
    });
  });

  it("requires a reason before preparing native escalation", async () => {
    const prepareExecution = vi.fn();
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "dotnet build",
        sandbox_permissions: "require_escalated",
        reason: "   ",
      },
      { isCommandApproved: () => true } as never,
      { enqueueCommandApproval } as never,
      "session-escalation-no-reason",
      undefined,
      { terminalProvider: { ...terminalProvider, prepareExecution } },
    );

    expect(textPayload(result)).toEqual({
      status: "rejected",
      command: "dotnet build",
      reason:
        'sandbox_permissions="require_escalated" requires a non-empty reason explaining why the additional authority is needed.',
      command_sent: false,
    });
    expect(prepareExecution).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
  });

  it("does not execute native escalation when approval resolves after cancellation", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    let resolveApproval!: (response: { decision: "run-once" }) => void;
    const approvalPromise = new Promise<{ decision: "run-once" }>((resolve) => {
      resolveApproval = resolve;
    });
    const enqueueCommandApproval = vi.fn(() => ({ promise: approvalPromise }));
    const nativeExecute = vi.fn();
    const nativeDispose = vi.fn();
    const recordExecutionAudit = vi.fn();
    const prepareExecution = vi.fn(async (_options, routeContext) => ({
      security: {
        auditId: "audit-native-cancelled",
        route: "native" as const,
        executionSurface: "agentlink-native" as const,
        confinement: "native-unsandboxed" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "native-legacy-v1" as const,
        preparedAt: 100,
      },
      execute: nativeExecute,
      dispose: nativeDispose,
    }));
    const controller = new AbortController();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const execution = handleExecuteCommand(
      {
        command: "dotnet build",
        sandbox_permissions: "require_escalated",
        reason: "The SDK requires a host facility.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-native-cancelled",
      undefined,
      {
        terminalProvider: {
          ...terminalProvider,
          prepareExecution,
          recordExecutionAudit,
        },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: {
          review: async () => ({
            outcome: "deny",
            risk: "high",
            userAuthorization: "unknown",
            rationale: "Native execution needs human confirmation",
            model: "review-model",
            status: "reviewed",
          }),
        },
        isSessionActive: () => true,
        toolAbortSignal: controller.signal,
      },
    );

    await vi.waitFor(() =>
      expect(enqueueCommandApproval).toHaveBeenCalledOnce(),
    );
    controller.abort();
    resolveApproval({ decision: "run-once" });

    await expect(execution.then(textPayload)).resolves.toMatchObject({
      status: "cancelled",
      command: "dotnet build",
      reason: "Command approval was cancelled before execution",
      security: {
        auditId: "audit-native-cancelled",
        route: "native",
        requiredAuthority: "native-agent",
      },
      command_sent: false,
    });
    expect(prepareExecution).toHaveBeenCalledOnce();
    expect(prepareExecution.mock.calls[0][1]).toMatchObject({
      requiredAuthority: "native-agent",
      permissionIntent: "native-escalation",
    });
    expect(nativeExecute).not.toHaveBeenCalled();
    expect(nativeDispose).toHaveBeenCalledOnce();
    expect(recordExecutionAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "execution_cancelled",
        auditId: "audit-native-cancelled",
        route: "native",
        resultStatus: "approval_cancelled",
      }),
    );
  });

  it("uses the standard command approval card when fresh native review denies", async () => {
    const addCommandRule = vi.fn(() => true);
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Native execution needs human confirmation",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({
        decision: "run-once",
        rules: [
          {
            pattern: "dotnet build",
            mode: "exact",
            decision: "allow",
            scope: "project",
          },
        ],
      }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "dotnet build",
        sandbox_permissions: "require_escalated",
        reason: "The SDK needs a host facility unavailable in the sandbox.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(() => ({
          rule: {
            pattern: "dotnet build",
            mode: "exact",
            decision: "allow",
          },
          scope: "project",
        })),
        addCommandRule,
      } as never,
      { enqueueCommandApproval } as never,
      "session-native-escalation",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ command: "dotnet build", cwd: "/workspace" }),
      {
        requiredAuthority: "native-agent",
        permissionIntent: "native-escalation",
        approvalRequirement: "explicit-escalation",
        authorityReason: "explicit-escalation",
        approvalPolicySnapshot: "on-request" as const,
        approvalReviewerSnapshot: "auto-review" as const,
        executionPresetSnapshot: "workspace-write" as const,
        commandApprovalPolicySnapshot: "approve-for-me",
      },
    );
    expect(review).toHaveBeenCalledOnce();
    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      "dotnet build",
      "dotnet build",
      expect.objectContaining({
        reason: "The SDK needs a host facility unavailable in the sandbox.",
        cwd: "/workspace",
        sessionId: "session-native-escalation",
        commandReview: expect.objectContaining({
          outcome: "deny",
          status: "reviewed",
          rationale: "Native execution needs human confirmation",
        }),
        subCommands: [
          expect.objectContaining({
            command: "dotnet build",
            existingRule: {
              pattern: "dotnet build",
              mode: "exact",
              decision: "allow",
              scope: "project",
            },
          }),
        ],
        security: expect.objectContaining({
          route: "native",
          permissionIntent: "native-escalation",
        }),
      }),
    );
    expect(addCommandRule).toHaveBeenCalledWith(
      "session-native-escalation",
      { pattern: "dotnet build", mode: "exact", decision: "allow" },
      "project",
      "/workspace",
    );
    expect(textPayload(result)).toMatchObject({
      approval: { by: "human" },
      security: {
        route: "native",
        requiredAuthority: "native-agent",
        permissionIntent: "native-escalation",
      },
    });
  });

  it("does not let tier approval authorize explicit native escalation", async () => {
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "medium" as const,
      userAuthorization: "unknown" as const,
      rationale: "Native execution needs human confirmation",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "pwd",
        sandbox_permissions: "require_escalated",
        reason: "Inspect the native working directory.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-safe-native-escalation",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(review).toHaveBeenCalledOnce();
    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "human" },
      security: { permissionIntent: "native-escalation" },
    });
    expect(textPayload(result).approval).not.toMatchObject({ by: "tier" });
  });

  it("reuses a matching recent native approval before reviewing explicit escalation", async () => {
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn();
    const isCommandRecentlyApproved = vi.fn(() => true);
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "dotnet build",
        sandbox_permissions: "require_escalated",
        reason: "The SDK needs a host facility unavailable in the sandbox.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { isCommandRecentlyApproved, enqueueCommandApproval } as never,
      "session-native-escalation-recent",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(isCommandRecentlyApproved).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "dotnet build",
        cwd: "/workspace",
        sessionId: "session-native-escalation-recent",
        security: expect.objectContaining({
          requiredAuthority: "native-agent",
          permissionIntent: "native-escalation",
        }),
        commandPolicyFingerprint: expect.any(String),
      }),
    );
    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "recent_approval" },
      security: {
        route: "native",
        permissionIntent: "native-escalation",
      },
    });
  });

  it.each([
    {
      ruleKind: "exact allow",
      rule: {
        pattern: "dotnet build",
        mode: "exact" as const,
        decision: "allow" as const,
      },
    },
    {
      ruleKind: "regex allow",
      rule: {
        pattern: "^dotnet build$",
        mode: "regex" as const,
        decision: "allow" as const,
      },
    },
    {
      ruleKind: "legacy allow",
      rule: {
        pattern: "dotnet build",
        mode: "exact" as const,
      },
    },
  ])(
    "honors a matching $ruleKind rule before reviewing explicit escalation",
    async ({ rule }) => {
      const enqueueCommandApproval = vi.fn();
      const review = vi.fn();
      const rules = {
        session: [],
        project: [rule],
        global: [],
      };
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command: "dotnet build",
          sandbox_permissions: "require_escalated",
          reason: "The SDK needs a host facility unavailable in the sandbox.",
        },
        {
          evaluateCommandRules: (_sessionId: string, command: string) =>
            evaluateCommandRulePolicy(rules, command),
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        "session-native-escalation-rule",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        approval: { by: "explicit_rule" },
        security: {
          route: "native",
          permissionIntent: "native-escalation",
          authorityReason: "explicit-rule",
        },
      });
    },
  );

  it("passes filesystem evidence about the command to the guardian review", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Bounded artifact cleanup",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "rm -rf shots" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval: vi.fn() } as never,
      "session-review-evidence",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "rm -rf shots",
        evidence: {
          referencedScripts: [],
          deletionTargets: [
            expect.objectContaining({
              target: "shots",
              resolvedPath: "/workspace/shots",
              glob: false,
              insideWorkspace: true,
              exists: false,
            }),
          ],
          deletionTargetsOmitted: 0,
        },
      }),
    );
    expect(textPayload(result)).toMatchObject({
      approval: { by: "model_reviewer" },
    });
  });

  it("passes the session's own edit record for a file restore to the guardian review", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const realOs = await vi.importActual<typeof import("node:os")>("node:os");
    const path = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const repo = fs.realpathSync(
      fs.mkdtempSync(path.join(realOs.tmpdir(), "agentlink-restore-review-")),
    );
    try {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            ...args,
          ],
          { cwd: repo, stdio: "pipe" },
        );
      const file = path.join(repo, "a.ts");
      fs.writeFileSync(file, "const a = 1;\n");
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "initial");
      fs.writeFileSync(file, "const a = 2;\n");
      getWorkspaceRoots.mockReturnValue([repo]);
      tryGetFirstWorkspaceRoot.mockReturnValue(repo);

      const sessionId = "session-restore-evidence";
      const { workHistoryRegistry } =
        await import("../agent/WorkHistoryRegistry.js");
      workHistoryRegistry.runWithCapture({ sessionId }, () =>
        workHistoryRegistry.recordCommittedEdit({
          absolutePath: file,
          displayPath: "a.ts",
          before: { exists: true, content: "const a = 1;\n" },
          after: { exists: true, content: "const a = 2;\n" },
        }),
      );
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "medium" as const,
        rationale: "Task-only restore",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      await handleExecuteCommand(
        { command: "git checkout -- a.ts", cwd: repo },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval: vi.fn() } as never,
        sessionId,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );

      expect(review).toHaveBeenCalledOnce();
      expect(review).toHaveBeenCalledWith(
        expect.objectContaining({
          evidence: expect.objectContaining({
            restoreTargetsOmitted: 0,
            restoreTargets: [
              expect.objectContaining({
                target: "a.ts",
                resolvedPath: file,
                changedFileCount: 1,
                diff: expect.stringContaining("+const a = 2;"),
                sessionEdited: true,
                cleanBeforeSessionEdits: true,
                changedOutsideSessionEdits: false,
              }),
            ],
          }),
        }),
      );
      workHistoryRegistry.dispose(sessionId);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);

  it("clears a retained guardian denial once a human approves the command", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const retained = createRetainedCommandReviewDenials();
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Deletion scope is not confirmed",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi
      .fn()
      .mockReturnValueOnce({
        promise: Promise.resolve({
          decision: "reject",
          rejectionReason: "Not now",
        }),
        commitApprovalRecording: vi.fn(),
      })
      .mockReturnValueOnce({
        promise: Promise.resolve({ decision: "run-once" }),
        commitApprovalRecording: vi.fn(),
      });
    const providers = {
      terminalProvider,
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandApprovalReviewer: { review },
      commandReviewTurnCircuit: createCommandReviewTurnCircuit(),
      retainedCommandReviewDenials: retained,
      isSessionActive: () => true,
    };
    const approvalManager = {
      isCommandApproved: () => false,
      findMatchingCommandRule: vi.fn(),
    } as never;
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const rejected = await handleExecuteCommand(
      { command: "rm -rf shots" },
      approvalManager,
      { enqueueCommandApproval } as never,
      "session-retained-denial",
      undefined,
      providers,
    );
    expect(textPayload(rejected)).toMatchObject({ status: "rejected_by_user" });
    expect(retained.list("session-retained-denial")).toHaveLength(1);

    const approved = await handleExecuteCommand(
      { command: "rm -rf shots" },
      approvalManager,
      { enqueueCommandApproval } as never,
      "session-retained-denial",
      undefined,
      providers,
    );
    expect(retained.list("session-retained-denial")).toEqual([]);
    expect(textPayload(approved)).toMatchObject({ approval: { by: "human" } });
  });

  it("uses explicit all-segment allow rules as native authority in manual mode", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "dotnet build",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      project: [],
      global: [],
    };
    const evaluateCommandRules = vi.fn((_sessionId, command) =>
      evaluateCommandRulePolicy(rules, command),
    );
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      {
        evaluateCommandRules,
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-manual-explicit-native-rule",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "manual",
      },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "explicit_rule" },
      security: { route: "native", authorityReason: "explicit-rule" },
    });
  });

  it("uses the native route under Approve for Me when an allow rule skips approval", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "dotnet build",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      project: [],
      global: [],
    };
    const evaluateCommandRules = vi.fn((_sessionId, command) =>
      evaluateCommandRulePolicy(rules, command),
    );
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      {
        evaluateCommandRules,
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-explicit-native-rule",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ command: "dotnet build" }),
      expect.objectContaining({
        requiredAuthority: "native-agent",
        permissionIntent: "default",
        authorityReason: "explicit-rule",
      }),
    );
    expect(evaluateCommandRules).toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "explicit_rule" },
      security: { route: "native", authorityReason: "explicit-rule" },
    });
  });

  it.each([
    {
      ruleKind: "regex allow",
      rule: {
        pattern: "^npm test$",
        mode: "regex" as const,
        decision: "allow" as const,
      },
    },
    {
      ruleKind: "legacy allow",
      rule: {
        pattern: "npm test",
        mode: "exact" as const,
      },
    },
  ])(
    "uses the native route for $ruleKind rules while skipping approval",
    async ({ rule }) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const rules = {
        session: [rule],
        project: [],
        global: [],
      };
      const evaluateCommandRules = vi.fn((_sessionId, command) =>
        evaluateCommandRulePolicy(rules, command),
      );
      const enqueueCommandApproval = vi.fn();
      const review = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "npm test" },
        {
          evaluateCommandRules,
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        `session-${rule.mode}-sandboxed-rule`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
        expect.objectContaining({ command: "npm test" }),
        expect.objectContaining({
          requiredAuthority: "native-agent",
          authorityReason: "explicit-rule",
        }),
      );
      expect(evaluateCommandRules).toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        approval: { by: "explicit_rule" },
        security: { route: "native", authorityReason: "explicit-rule" },
      });
    },
  );

  it.each([
    {
      ruleKind: "regex allow",
      rule: {
        pattern: "^npm test$",
        mode: "regex" as const,
        decision: "allow" as const,
      },
    },
    {
      ruleKind: "legacy allow",
      rule: {
        pattern: "npm test",
        mode: "exact" as const,
      },
    },
  ])(
    "reuses $ruleKind rules without prompting in manual mode",
    async ({ rule }) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const rules = { session: [rule], project: [], global: [] };
      const evaluateCommandRules = vi.fn((_sessionId, command) =>
        evaluateCommandRulePolicy(rules, command),
      );
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "npm test" },
        {
          evaluateCommandRules,
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        `session-manual-${rule.mode}-rule`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "manual",
        },
      );

      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        approval: { by: "explicit_rule" },
        security: { route: "native", authorityReason: "explicit-rule" },
      });
    },
  );

  it("keeps an unruled command in the sandbox under Approve for Me", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            { session: [], project: [], global: [] },
            command,
          ),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval: vi.fn() } as never,
      "session-unruled-sandbox",
      undefined,
      { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ command: "npm test" }),
      expect.objectContaining({ requiredAuthority: "sandbox" }),
    );
    expect(textPayload(result).security).toMatchObject({ route: "sandbox" });
  });

  it("lets a command allow rule authorize environment overrides without another card", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "dotnet build",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      project: [],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build", env: { CUSTOM_BUILD_MODE: "1" } },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-explicit-rule-env",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ env: { CUSTOM_BUILD_MODE: "1" } }),
      expect.objectContaining({
        requiredAuthority: "native-agent",
        authorityReason: "explicit-rule",
      }),
    );
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "explicit_rule" },
      security: { route: "native", authorityReason: "explicit-rule" },
    });
  });

  it("auto-approves a verification-only compound command despite a partial allow rule", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "npm test",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      project: [],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test && npm run lint" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-partial-rule",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requiredAuthority: "sandbox",
        authorityReason: "approval-policy",
      }),
    );
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "sandbox_verification" },
      security: { route: "sandbox" },
    });
  });

  it.each([
    'git add -A && git commit -m "update" && git push',
    "git restore --staged -- src/index.ts",
    "git restore -S -- .",
  ])("approves routine git workflow without Guardian: %s", async (command) => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const review = vi.fn();
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-routine-git",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result).approval).toEqual({
      by: "routine_tier",
      tier: "sensitive",
    });
  });

  describe("partially rule-allowed commands", () => {
    const rules = {
      session: [],
      project: [
        {
          pattern: "terraform plan",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      global: [],
    };
    const run = async (
      command: string,
      review: CommandApprovalReviewer["review"],
    ) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command },
        {
          evaluateCommandRules: (_sessionId: string, value: string) =>
            evaluateCommandRulePolicy(rules, value),
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        "session-partial-rule",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );
      return { result, enqueueCommandApproval };
    };

    it("judges only segments no Allow rule covers", async () => {
      const review = vi.fn();
      const { result, enqueueCommandApproval } = await run(
        'terraform plan && git commit -m "update"',
        review,
      );

      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result).approval).toEqual({
        by: "routine_tier",
        tier: "sensitive",
        rule_allowed_subcommands: 1,
      });
    });

    it("sends rule coverage to the Guardian when a pipe joins segments", async () => {
      const review = vi.fn().mockResolvedValue({
        outcome: "allow",
        risk: "low",
        userAuthorization: "high",
        rationale: "Rule-allowed plan",
        model: "guardian",
        status: "reviewed",
      });
      const { result } = await run("git log | terraform plan", review);

      expect(review).toHaveBeenCalledOnce();
      expect(review.mock.calls[0]?.[0]).toMatchObject({
        command: "git log | terraform plan",
        ruleAllowedSubCommands: [false, true],
      });
      expect(textPayload(result).approval).toMatchObject({
        by: "model_reviewer",
      });
    });
  });

  it.each([
    'git commit -m "fix" && git push origin HEAD:feature/x',
    "git status --short && git restore --staged -- src/index.ts",
  ])(
    "approves routine git workflow on native escalation: %s",
    async (command) => {
      const review = vi.fn();
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          sandbox_permissions: "require_escalated",
          reason: "Git metadata is read-only in the sandbox.",
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        "session-routine-git-native",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );

      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        approval: { by: "routine_tier", tier: "sensitive" },
        security: { permissionIntent: "native-escalation" },
      });
    },
  );

  it.each([
    "git push --force origin main",
    "git restore -- src/index.ts",
    "git restore -SW -- src/index.ts",
    "git restore --staged --source=HEAD~1 -- src/index.ts",
    String.raw`git restore --staged \--worktree src/index.ts`,
    'git restore --staged "-"W src/index.ts',
    String.raw`git restore --staged \--source=HEAD~3 src/index.ts`,
    "git restore --staged *",
    "git restore --staged -- src/index.ts && git restore -- src/index.ts",
  ])(
    "keeps Guardian review for non-routine Git on native escalation: %s",
    async (command) => {
      const review = vi.fn(async () => ({
        outcome: "deny" as const,
        risk: "high" as const,
        userAuthorization: "unknown" as const,
        rationale: "Discarding unrelated work was not requested",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "reject" }),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          sandbox_permissions: "require_escalated",
          reason: "Clean up task changes.",
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        "session-force-push",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );

      expect(review).toHaveBeenCalledOnce();
      expect(enqueueCommandApproval).toHaveBeenCalledOnce();
      expect(textPayload(result).status).toBe("rejected_by_user");
    },
  );

  it("keeps Guardian review for non-routine commands in approve-for-me", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Requested dependency install",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "reject" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm install left-pad" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-non-routine-install",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledOnce();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "model_reviewer", outcome: "allow" },
    });
  });

  it("does not fast-path routine commands with a retained Guardian denial", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Safe on re-review",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "reject" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: 'git commit -m "retry"' },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-routine-retained-denial",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        retainedCommandReviewDenials: {
          has: () => true,
          retain: vi.fn(),
          clear: vi.fn(),
          clearSession: vi.fn(),
          list: () => [],
        },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "model_reviewer", outcome: "allow" },
    });
  });

  it("does not let safe-tier approval override an explicit prompt rule", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "git status",
          mode: "exact" as const,
          decision: "prompt" as const,
        },
      ],
      project: [],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "reject" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git status" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-safe-prompt-rule",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "safe",
      },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({ status: "rejected_by_user" });
  });

  it("lets prompt override allow and requires a card on the native route", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "npm publish",
          mode: "exact" as const,
          decision: "allow" as const,
        },
      ],
      project: [
        {
          pattern: "npm",
          mode: "prefix" as const,
          decision: "prompt" as const,
        },
      ],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "reject" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm publish" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-prompt-overrides-allow",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ requiredAuthority: "native-agent" }),
    );
    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({ status: "rejected_by_user" });
  });

  it("asks for approval before executing a command covered by a prompt rule natively", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "npm test",
          mode: "exact" as const,
          decision: "prompt" as const,
        },
      ],
      project: [],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { enqueueCommandApproval } as never,
      "session-prompt-native",
      undefined,
      { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ command: "npm test" }),
      expect.objectContaining({ requiredAuthority: "native-agent" }),
    );
    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      approval: { by: "human" },
      security: { route: "native" },
    });
  });

  it("rejects forbidden rules before terminal preparation", async () => {
    const rules = {
      session: [
        {
          pattern: "npm publish",
          mode: "exact" as const,
          decision: "forbidden" as const,
        },
      ],
      project: [],
      global: [],
    };
    const prepareExecution = vi.fn();
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm publish" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
      } as never,
      { enqueueCommandApproval } as never,
      "session-forbidden-rule",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(prepareExecution).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toEqual({
      status: "rejected",
      command: "npm publish",
      reason:
        "Command execution is forbidden by an applicable command policy rule.",
      command_sent: false,
    });
  });

  it("does not retry an ordinary sandbox failure without a structured violation", async () => {
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-ordinary-failure",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => ({
        exit_code: 1,
        output: "permission denied in stderr only",
        output_captured: true,
        terminal_id: "sandbox-ordinary",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }),
      dispose: vi.fn(),
    }));
    const review = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-no-structured-retry",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledTimes(1);
    expect(review).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      output: "permission denied in stderr only",
      terminal_id: "sandbox-ordinary",
    });
    expect(textPayload(result).retry_lineage_id).toBeUndefined();
  });

  it("preserves interactive prompt termination without native retry", async () => {
    const violation = {
      operation: "ipc-connect" as const,
      target: "prompt-helper",
      reason: "synthetic denial metadata must not trigger retry",
      occurredAt: 123,
    };
    const execute = vi.fn(async () => ({
      exit_code: 143,
      output: "Continue?",
      output_captured: true,
      terminal_id: "sandbox-prompt-stop",
      command_sent: true,
      process_launched: true,
      retry_safe: false,
      execution_mode: "sandbox_pty" as const,
      termination_reason: "interactive_prompt" as const,
      interactive_prompt: {
        kind: "confirmation" as const,
        confidence: "high" as const,
        evidence: "Continue?",
      },
      sandbox: {
        policyVersion: "sandbox-v1",
        profileId: "workspace-write",
        backend: "seatbelt" as const,
        capabilities: {
          backend: "seatbelt" as const,
          processTree: true,
          filesystemRead: "policy-denied" as const,
          filesystemWrite: "strict" as const,
          network: "blocked" as const,
          privateHome: true,
          privateTmp: false,
          hostIpcBlocked: false,
          resourceLimits: "partial" as const,
          warnings: [],
        },
        violations: [violation],
      },
    }));
    const prepareExecution = vi.fn(async (_options, routeContext) => ({
      security: {
        auditId: "audit-prompt-stop",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute,
      dispose: vi.fn(),
    }));
    const review = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-prompt-stop",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledOnce();
    expect(review).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      exit_code: 143,
      termination_reason: "interactive_prompt",
      interactive_prompt: {
        kind: "confirmation",
        confidence: "high",
        evidence: "Continue?",
      },
      retry_safe: false,
    });
    expect(textPayload(result).capability_denial).toBeUndefined();
    expect(textPayload(result).retry_lineage_id).toBeUndefined();
    expect(textPayload(result).retry_outcome).toBeUndefined();
  });

  it("requires the human recovery card for a native retry after an unruled sandbox failure", async () => {
    const violation = {
      operation: "ipc-connect" as const,
      target: "NuGet-Migrations",
      reason: "Named mutex requires host IPC",
      occurredAt: 123,
    };
    const sandboxExecute = vi.fn(async () => ({
      exit_code: 1,
      output: "sandbox denied named mutex",
      output_captured: true,
      terminal_id: "sandbox-retry-1",
      command_sent: true,
      process_launched: true,
      retry_safe: false,
      execution_mode: "sandbox_pty" as const,
      sandbox: {
        policyVersion: "policy-v1",
        profileId: "workspace-write",
        backend: "seatbelt",
        capabilities: {
          backend: "seatbelt",
          processTree: true,
          filesystemRead: "host-visible" as const,
          filesystemWrite: "strict" as const,
          network: "blocked" as const,
          privateHome: false,
          privateTmp: false,
          hostIpcBlocked: true,
          resourceLimits: "partial" as const,
          warnings: [],
        },
        violations: [violation],
      },
    }));
    const nativeExecute = vi.fn(async () => ({
      exit_code: 0,
      output: "native build passed",
      output_captured: true,
      terminal_id: "native-retry-1",
      command_sent: true,
      process_launched: true,
      retry_safe: false,
      execution_mode: "native_pty" as const,
    }));
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      const sandbox = routeContext.requiredAuthority === "sandbox";
      return {
        security: {
          auditId: sandbox ? "audit-sandbox-first" : "audit-native-second",
          route: sandbox ? ("sandbox" as const) : ("native" as const),
          executionSurface: sandbox
            ? ("verified-sandbox" as const)
            : ("agentlink-native" as const),
          confinement: sandbox
            ? ("verified-baseline" as const)
            : ("native-unsandboxed" as const),
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: sandbox
            ? ("sandbox-baseline-v2" as const)
            : ("native-legacy-v1" as const),
          preparedAt: sandbox ? 100 : 101,
        },
        execute: sandbox ? sandboxExecute : nativeExecute,
        dispose: vi.fn(),
      };
    });
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale:
        "The exact native retry is justified by the attributed IPC denial",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" as const }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            {
              session: [],
              project: [],
              global: [],
            },
            command,
          ),
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval,
      } as never,
      "session-structured-retry",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(prepareExecution.mock.calls.map((call) => call[0])).toEqual([
      expect.objectContaining({ command: "dotnet build", cwd: "/workspace" }),
      expect.objectContaining({ command: "dotnet build", cwd: "/workspace" }),
    ]);
    expect(prepareExecution.mock.calls[1][1]).toMatchObject({
      requiredAuthority: "native-agent",
      permissionIntent: "native-escalation",
      approvalRequirement: "explicit-escalation",
      approvalReviewerSnapshot: "auto-review",
      executionPresetSnapshot: "workspace-write",
      authorityReason: "explicit-escalation",
    });
    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      "dotnet build",
      "dotnet build",
      expect.objectContaining({
        recoveryAttempt: expect.objectContaining({
          denialOperation: "ipc-connect",
          processLaunched: true,
          mayHaveSideEffects: true,
        }),
        subCommands: [expect.objectContaining({ command: "dotnet build" })],
      }),
    );
    expect(sandboxExecute).toHaveBeenCalledOnce();
    expect(nativeExecute).toHaveBeenCalledOnce();

    const payload = textPayload(result);
    expect(payload).toMatchObject({
      exit_code: 0,
      output: "native build passed",
      terminal_id: "native-retry-1",
      approval: { by: "human" },
      capability_denial: violation,
      retry_outcome: "completed",
      retry_safe: false,
      security: {
        auditId: "audit-native-second",
        route: "native",
        permissionIntent: "native-escalation",
      },
      execution_attempts: [
        {
          attempt: 1,
          route: "sandbox",
          audit_id: "audit-sandbox-first",
          command_sent: true,
          process_launched: true,
          retry_safe: false,
          may_have_side_effects: true,
          capability_denial: violation,
        },
        {
          attempt: 2,
          route: "native",
          audit_id: "audit-native-second",
          command_sent: true,
          process_launched: true,
        },
      ],
    });
    expect(payload.retry_lineage_id).toEqual(expect.any(String));
  });

  it.each([
    ["dangerous command", "rm -rf src", "destructive"],
    ["opaque command", "echo $(whoami)", "opaque_shell"],
    ["unknown command", "custom-tool --flag", "unrecognized_executable"],
    ["unknown package script", "npm run custom", "unrecognized_operation"],
    [
      "compound command with an ineligible subcommand",
      "dotnet build && custom-tool --flag",
      "unrecognized_executable",
    ],
  ])(
    "does not retry a structured sandbox denial for an ineligible %s",
    async (_label, command, riskCode) => {
      const violation = {
        operation: "ipc-connect" as const,
        target: "host-service",
        reason: "Sandbox denied host IPC",
        occurredAt: 321,
      };
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-ineligible-retry",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute: async () => ({
          exit_code: 1,
          output: "sandbox denied host IPC",
          output_captured: true,
          terminal_id: "sandbox-ineligible-retry",
          command_sent: true,
          process_launched: true,
          execution_mode: "sandbox_pty" as const,
          sandbox: {
            policyVersion: "policy-v1",
            profileId: "workspace-write",
            backend: "seatbelt",
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "host-visible" as const,
              filesystemWrite: "strict" as const,
              network: "blocked" as const,
              privateHome: false,
              privateTmp: false,
              hostIpcBlocked: true,
              resourceLimits: "partial" as const,
              warnings: [],
            },
            violations: [violation],
          },
        }),
        dispose: vi.fn(),
      }));
      const review = vi.fn();
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true, enqueueCommandApproval } as never,
        `session-ineligible-retry-${riskCode}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(prepareExecution).toHaveBeenCalledOnce();
      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        exit_code: 1,
        capability_denial: violation,
        retry_outcome: "not_attempted",
        retry_reason: expect.stringContaining(riskCode),
        execution_attempts: [{ attempt: 1, route: "sandbox" }],
      });
    },
  );

  it.each([
    {
      guard: "resource-limit denial",
      command: "dotnet build",
      params: {},
      operation: "resource-limit" as const,
      expectedReason:
        "Resource-limit denials are not retried outside the sandbox.",
    },
    {
      guard: "manual approval policy",
      command: "dotnet build",
      params: {},
      operation: "ipc-connect" as const,
      approvalMode: {
        commandApprovalPolicy: "manual" as const,
        approvalPolicy: "on-request" as const,
        approvalReviewer: "user" as const,
        executionPreset: "workspace-write" as const,
      },
      expectedReason: "Automatic native retry requires Approve for Me.",
    },
    {
      guard: "read-only execution policy",
      command: "git status",
      params: {},
      operation: "ipc-connect" as const,
      commandExecutionPolicy: "read-only" as const,
      expectedReason:
        "Read-only execution policy does not permit native retry.",
    },
    {
      guard: "temporary HOME after a host-home denial",
      command: "dotnet build",
      params: { temporary_home: true as const },
      operation: "file-write" as const,
      expectedReason:
        "Commands using temporary_home cannot switch to native execution because native execution cannot preserve the disposable HOME contract.",
    },
    {
      guard: "temporary HOME after a non-home denial",
      command: "dotnet build",
      params: { temporary_home: true as const },
      operation: "ipc-connect" as const,
      expectedReason:
        "Commands using temporary_home cannot switch to native execution because native execution cannot preserve the disposable HOME contract.",
    },
    {
      guard: "temporary inline files",
      command: "dotnet build --configfile $AL_FILE(input)",
      params: {
        files: [{ name: "input", content: "fixture" }],
      },
      operation: "ipc-connect" as const,
      expectedReason:
        "Commands with temporary inline files cannot be replayed after sandbox completion.",
    },
    {
      guard: "human-edited command",
      command: "dotnet build",
      params: { force: true, force_reason: "Exercise human command edit" },
      operation: "ipc-connect" as const,
      editedCommand: "dotnet build --no-restore",
      expectedReason:
        "Commands edited during approval require a new explicit invocation before native retry.",
    },
    {
      guard: "pinned terminal target",
      command: "dotnet build",
      params: { terminal_name: "Pinned Sandbox" },
      operation: "ipc-connect" as const,
      expectedReason:
        "Commands pinned to a terminal target cannot switch execution authority automatically.",
    },
  ])(
    "does not transition to native for $guard",
    async ({
      command,
      params,
      operation,
      approvalMode,
      commandExecutionPolicy,
      editedCommand,
      expectedReason,
    }) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const violation = {
        operation,
        target: "host-service",
        reason: "Sandbox denied the requested host capability",
        occurredAt: 456,
      };
      const prepareExecution = vi.fn(async (options, routeContext) => ({
        security: {
          auditId: `audit-${options.command}`,
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute: async () => ({
          exit_code: 1,
          output: "sandbox capability denied",
          output_captured: true,
          terminal_id: "sandbox-no-transition",
          command_sent: true,
          process_launched: true,
          execution_mode: "sandbox_pty" as const,
          sandbox: {
            policyVersion: "policy-v1",
            profileId: "workspace-write",
            backend: "seatbelt",
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "host-visible" as const,
              filesystemWrite: "strict" as const,
              network: "blocked" as const,
              privateHome: false,
              privateTmp: false,
              hostIpcBlocked: true,
              resourceLimits: "partial" as const,
              warnings: [],
            },
            violations: [violation],
          },
        }),
        dispose: vi.fn(),
      }));
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve(
          editedCommand
            ? {
                decision: "edit" as const,
                editedCommand,
              }
            : { decision: "run-once" as const },
        ),
        commitApprovalRecording: vi.fn(),
      }));
      const review = vi.fn(async () =>
        editedCommand
          ? {
              outcome: "deny" as const,
              risk: "high" as const,
              userAuthorization: "unknown" as const,
              rationale: "The command needs human editing",
              model: "review-model",
              status: "reviewed" as const,
            }
          : {
              outcome: "allow" as const,
              risk: "medium" as const,
              userAuthorization: "high" as const,
              rationale: "The bounded sandbox attempt is authorized",
              model: "review-model",
              status: "reviewed" as const,
            },
      );
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command, ...params },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval,
        } as never,
        `session-no-transition-${operation}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () =>
            approvalMode?.commandApprovalPolicy ?? "approve-for-me",
          ...(approvalMode
            ? { getCommandApprovalMode: () => approvalMode }
            : {}),
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
          ...(commandExecutionPolicy ? { commandExecutionPolicy } : {}),
        },
      );

      const payload = textPayload(result);
      expect(prepareExecution).toHaveBeenCalledTimes(editedCommand ? 2 : 1);
      expect(
        prepareExecution.mock.calls.every(
          ([, routeContext]) => routeContext.requiredAuthority === "sandbox",
        ),
      ).toBe(true);
      expect(payload).toMatchObject({
        exit_code: 1,
        capability_denial: violation,
        retry_outcome: "not_attempted",
        retry_reason: expectedReason,
        execution_attempts: [{ attempt: 1, route: "sandbox" }],
      });
    },
  );

  it.each([false, true])(
    "does not make a third attempt after retry failure (helper=%s)",
    async (helperFailure) => {
      const violation = {
        operation: "ipc-connect" as const,
        target: "NuGet-Migrations",
        reason: "Named mutex requires host IPC",
        occurredAt: 654,
      };
      const prepareExecution = vi.fn(async (_options, routeContext) => {
        const sandbox = routeContext.requiredAuthority === "sandbox";
        return {
          security: {
            auditId: sandbox ? "audit-terminal-first" : "audit-terminal-second",
            route: sandbox ? ("sandbox" as const) : ("native" as const),
            executionSurface: sandbox
              ? ("verified-sandbox" as const)
              : ("agentlink-native" as const),
            confinement: sandbox
              ? ("verified-baseline" as const)
              : ("native-unsandboxed" as const),
            routeReason: "verified-local-macos" as const,
            ...routeContext,
            executionPolicy: sandbox
              ? ("sandbox-baseline-v2" as const)
              : ("native-legacy-v1" as const),
            preparedAt: sandbox ? 100 : 101,
          },
          execute: async () => {
            if (!sandbox && helperFailure)
              throw new SandboxHelperFailure(
                "disposed",
                "process_disposed",
                {
                  channelId: "retry-terminal",
                  commandId: "retry-command",
                  generation: 2,
                },
                "unknown",
              );
            return sandbox
              ? {
                  exit_code: 1,
                  output: "sandbox denied named mutex",
                  output_captured: true,
                  terminal_id: "sandbox-terminal-retry",
                  command_sent: true,
                  process_launched: true,
                  execution_mode: "sandbox_pty" as const,
                  sandbox: {
                    policyVersion: "policy-v1",
                    profileId: "workspace-write",
                    backend: "seatbelt",
                    capabilities: {
                      backend: "seatbelt",
                      processTree: true,
                      filesystemRead: "host-visible" as const,
                      filesystemWrite: "strict" as const,
                      network: "blocked" as const,
                      privateHome: false,
                      privateTmp: false,
                      hostIpcBlocked: true,
                      resourceLimits: "partial" as const,
                      warnings: [],
                    },
                    violations: [violation],
                  },
                }
              : {
                  exit_code: 1,
                  output: "native build failed",
                  output_captured: true,
                  terminal_id: "native-terminal-retry",
                  command_sent: true,
                  process_launched: true,
                  execution_mode: "native_pty" as const,
                  sandbox: {
                    policyVersion: "policy-v1",
                    profileId: "workspace-write",
                    backend: "seatbelt",
                    capabilities: {
                      backend: "seatbelt",
                      processTree: true,
                      filesystemRead: "host-visible" as const,
                      filesystemWrite: "strict" as const,
                      network: "blocked" as const,
                      privateHome: false,
                      privateTmp: false,
                      hostIpcBlocked: true,
                      resourceLimits: "partial" as const,
                      warnings: [],
                    },
                    violations: [violation],
                  },
                };
          },
          dispose: vi.fn(),
        };
      });
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "medium" as const,
        userAuthorization: "high" as const,
        rationale: "The attributed IPC denial justifies one native retry",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "dotnet build" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval: vi.fn(() => ({
            promise: Promise.resolve({ decision: "run-once" as const }),
            commitApprovalRecording: vi.fn(),
          })),
        } as never,
        "session-terminal-retry",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(prepareExecution).toHaveBeenCalledTimes(2);
      expect(review).not.toHaveBeenCalled();
      if (helperFailure) {
        expect(textPayload(result)).toMatchObject({
          status: "retry_failed",
          command_sent: true,
          process_launched: true,
          retry_safe: false,
          execution_attempts: [
            expect.objectContaining({ attempt: 1, process_launched: true }),
            expect.objectContaining({
              attempt: 2,
              process_launched: "unknown",
              terminal_id: "retry-terminal",
              command_id: "retry-command",
            }),
          ],
        });
        return;
      }
      expect(textPayload(result)).toMatchObject({
        exit_code: 1,
        output: "native build failed",
        retry_outcome: "completed",
        execution_attempts: [
          { attempt: 1, route: "sandbox" },
          { attempt: 2, route: "native" },
        ],
      });
    },
  );

  it("opens the normal human card directly for a native retry", async () => {
    const violation = {
      operation: "file-read" as const,
      target: "/private/host-sdk",
      reason: "Sandbox denied host SDK metadata",
      occurredAt: 456,
    };
    const sandboxExecute = vi.fn(async () => ({
      exit_code: 1,
      output: "sandbox denied read",
      output_captured: true,
      terminal_id: "sandbox-review-denial",
      command_sent: true,
      process_launched: true,
      execution_mode: "sandbox_pty" as const,
      sandbox: {
        policyVersion: "policy-v1",
        profileId: "workspace-write",
        backend: "seatbelt",
        capabilities: {
          backend: "seatbelt",
          processTree: true,
          filesystemRead: "host-visible" as const,
          filesystemWrite: "strict" as const,
          network: "blocked" as const,
          privateHome: false,
          privateTmp: false,
          hostIpcBlocked: true,
          resourceLimits: "partial" as const,
          warnings: [],
        },
        violations: [violation],
      },
    }));
    const nativeExecute = vi.fn();
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      const sandbox = routeContext.requiredAuthority === "sandbox";
      return {
        security: {
          auditId: sandbox ? "audit-denial-first" : "audit-denial-second",
          route: sandbox ? ("sandbox" as const) : ("native" as const),
          executionSurface: sandbox
            ? ("verified-sandbox" as const)
            : ("agentlink-native" as const),
          confinement: sandbox
            ? ("verified-baseline" as const)
            : ("native-unsandboxed" as const),
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: sandbox
            ? ("sandbox-baseline-v2" as const)
            : ("native-legacy-v1" as const),
          preparedAt: 100,
        },
        execute: sandbox ? sandboxExecute : nativeExecute,
        dispose: vi.fn(),
      };
    });
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "The host SDK read needs human confirmation",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({
        decision: "reject",
        rejectionReason: "Use the sandbox-compatible SDK instead",
      }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "dotnet build" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      { isRecentlyApproved: () => true, enqueueCommandApproval } as never,
      "session-retry-human-fallback",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      "dotnet build",
      "dotnet build",
      expect.objectContaining({
        recoveryAttempt: expect.objectContaining({
          denialOperation: "file-read",
          denialReason: "Sandbox denied host SDK metadata",
        }),
        security: expect.objectContaining({ route: "native" }),
      }),
    );
    expect(nativeExecute).not.toHaveBeenCalled();
    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(textPayload(result)).toMatchObject({
      status: "rejected_by_user",
      reason: "Use the sandbox-compatible SDK instead",
      command_sent: true,
      process_launched: true,
      retry_safe: false,
      failure_stage: "approval",
      capability_denial: violation,
      retry_outcome: "approval_denied",
      execution_attempts: [
        { attempt: 1, route: "sandbox", command_sent: true },
        {
          attempt: 2,
          route: "native",
          status: "approval_denied",
          command_sent: false,
          process_launched: false,
        },
      ],
    });
  });

  it("reports network denial without attempting an unconditional native retry", async () => {
    const violation = {
      operation: "network-connect" as const,
      target: "https://registry.npmjs.org",
      reason: "Public network requires managed capability review",
      occurredAt: 789,
    };
    const prepareExecution = vi.fn(async (_options, routeContext) => ({
      security: {
        auditId: "audit-network-denial",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => ({
        exit_code: 1,
        output: "network denied",
        output_captured: true,
        terminal_id: "sandbox-network-denial",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
        sandbox: {
          policyVersion: "policy-v1",
          profileId: "workspace-write",
          backend: "seatbelt",
          capabilities: {
            backend: "seatbelt",
            processTree: true,
            filesystemRead: "host-visible" as const,
            filesystemWrite: "strict" as const,
            network: "blocked" as const,
            privateHome: false,
            privateTmp: false,
            hostIpcBlocked: true,
            resourceLimits: "partial" as const,
            warnings: [],
          },
          violations: [violation],
        },
      }),
      dispose: vi.fn(),
    }));
    const review = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm view vite version" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-network-no-native-retry",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledOnce();
    expect(review).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      capability_denial: violation,
      retry_outcome: "not_attempted",
      retry_reason: expect.stringContaining(
        "Managed network capability review",
      ),
      execution_attempts: [{ attempt: 1, route: "sandbox" }],
    });
  });

  it("returns structured guidance before preparing a sandbox cwd outside the workspace", async () => {
    const prepareExecution = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test", cwd: "/outside/project" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-outside-workspace-cwd",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(prepareExecution).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      command: "npm test",
      cwd: "/outside/project",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "preparation",
      retry_guidance: {
        code: "sandbox_cwd_outside_workspace",
        automatic_retry: false,
        options: [
          { action: "open_or_add_workspace_root" },
          {
            sandbox_permissions: "require_escalated",
            reviewed_native_execution: true,
          },
        ],
      },
    });
  });

  it.each([
    {
      name: "managed network",
      params: {
        command: "npm view vite version",
        cwd: "/outside/project",
        sandbox_permissions: "require_managed_network" as const,
        reason: "Read public package metadata.",
      },
    },
    {
      name: "temporary HOME",
      params: {
        command: "npm test",
        cwd: "/outside/project",
        temporary_home: true as const,
      },
    },
  ])(
    "keeps $name outside-workspace guidance sandbox-only",
    async ({ params }) => {
      const prepareExecution = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        params,
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-outside-workspace-sandbox-only",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      expect(prepareExecution).not.toHaveBeenCalled();
      const payload = textPayload(result);
      expect(payload.retry_guidance).toMatchObject({
        code: "sandbox_cwd_outside_workspace",
        automatic_retry: false,
      });
      expect(payload.retry_guidance.options).toHaveLength(1);
      expect(payload.retry_guidance.options[0]).toMatchObject({
        action: "open_or_add_workspace_root",
      });
    },
  );

  it("does not block an explicitly reviewed native cwd outside the workspace", async () => {
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-native-outside-cwd",
        route: "native" as const,
        executionSurface: "agentlink-native" as const,
        confinement: "native-unsandboxed" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "native-legacy-v1" as const,
        preparedAt: 100,
      },
      execute: async () => ({
        exit_code: 0,
        output: "ok",
        output_captured: true,
        terminal_id: "native-outside-cwd",
        command_sent: true,
        process_launched: true,
        execution_mode: "native_pty" as const,
      }),
      dispose: vi.fn(),
    }));
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale: "The user explicitly requested the external project.",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "npm test",
        cwd: "/outside/project",
        sandbox_permissions: "require_escalated",
        reason: "Run tests in the external project.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
      } as never,
      {
        isCommandRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(),
      } as never,
      "session-native-outside-workspace-cwd",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/outside/project" }),
      expect.objectContaining({ requiredAuthority: "native-agent" }),
    );
    expect(review).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({ exit_code: 0 });
  });

  it.each([
    "git clone git@github.com:owner/repo.git",
    "git fetch ssh://git@example.com/owner/repo.git",
    "git push git+ssh://example.com/owner/repo.git main",
  ])(
    "returns HTTPS or reviewed-native guidance for sandboxed Git-over-SSH before preparation: %s",
    async (command) => {
      const prepareExecution = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          sandbox_permissions: "use_default",
          reason: "Access the reviewed Git remote.",
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-managed-network-explicit-ssh",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      expect(prepareExecution).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "retry_required",
        command,
        command_sent: false,
        process_launched: false,
        retry_safe: true,
        failure_stage: "validation",
        retry_guidance: {
          code: "managed_network_ssh_git_transport",
          automatic_retry: false,
          options: [
            {
              transport: "https",
              sandbox_permissions: "require_managed_network",
            },
            {
              transport: "ssh",
              sandbox_permissions: "require_escalated",
              reviewed_native_execution: true,
            },
          ],
        },
      });
    },
  );

  it.each([
    {
      name: "SSH failure despite an explicit HTTPS remote",
      command: "git ls-remote --heads https://github.com/example/repo.git main",
      output: "nc: authentication method negotiation failed",
      code: "managed_network_ssh_git_transport",
      action: "inspect_git_url_rewrites",
      sameCommand: false,
    },
    {
      name: "indirect SSH Git failure",
      command: "git fetch --depth=1 origin",
      output: "git@example.com: Permission denied (publickey).",
      code: "managed_network_ssh_git_transport",
    },
    {
      name: "compound Git alias SSH failure with successful final status",
      command: "git status --short && git fetch origin || echo handled",
      output:
        "nc: authentication method negotiation failed\\nConnection closed by UNKNOWN port 65535",
      code: "managed_network_ssh_git_transport",
      exitCode: 0,
      action: "isolate_candidate_git_network_step",
      sameCommand: false,
      uncertainSegment: true,
    },
    {
      name: "GitHub CLI TLS trust failure",
      command: "gh api /user",
      output: "x509: certificate signed by unknown authority",
      code: "managed_network_tls_trust",
    },
    {
      name: "Speakeasy macOS TLS trust failure through mise",
      command: "mise run gen:sdk",
      output:
        "speakeasy: GET https://app.speakeasy.com/v1/auth/validate: tls: failed to verify certificate: x509: OSStatus -26276",
      code: "managed_network_tls_trust",
      action: "fix_trust_and_retry",
      sameCommand: true,
    },
    {
      name: "compound Speakeasy macOS TLS trust failure",
      command: "mise run gen:goa-server && mise run gen:sdk",
      output:
        "speakeasy: GET https://app.speakeasy.com/v1/auth/validate: tls: failed to verify certificate: x509: OSStatus -26276",
      code: "managed_network_tls_trust",
      action: "isolate_failed_step_after_trust_repair",
      sameCommand: false,
    },
    {
      name: "npm cache HOME denial",
      command: "npm view vite version",
      output: `npm error code EPERM\nnpm error syscall open\nnpm error path ${os.homedir()}/.npm/_cacache/tmp/fixture`,
      code: "sandbox_npm_cache_write",
      action: "inspect_npm_cache_configuration",
      sameCommand: false,
    },
    {
      name: "compound npm cache HOME denial",
      command: "npm view vite version && npm view vitest version",
      output: `npm error code EPERM\nnpm error syscall open\nnpm error path ${os.homedir()}/.npm/_cacache/tmp/fixture`,
      code: "sandbox_npm_cache_write",
      action: "inspect_npm_cache_configuration",
      sameCommand: false,
    },
    {
      name: "macOS GitHub CLI TLS trust failure",
      command: "gh run list --repo owner/repo",
      output:
        "failed to run query: tls: failed to verify certificate: x509: OSStatus -26276",
      code: "managed_network_tls_trust",
    },
    {
      name: "chained GitHub CLI TLS trust failure",
      command:
        "gh pr view 42 --repo owner/repo && gh pr checks 42 --repo owner/repo",
      output:
        'Post "https://api.github.com/graphql": tls: failed to verify certificate: x509: OSStatus -26276',
      code: "managed_network_tls_trust",
    },
    {
      name: "GitHub TLS trust failure with successful compound final status",
      command: "gh api /user || echo handled",
      output:
        'Post "https://api.github.com/user": x509: certificate signed by unknown authority',
      code: "managed_network_tls_trust",
      exitCode: 0,
      action: "isolate_failed_step_after_trust_repair",
      sameCommand: false,
      uncertainSegment: true,
    },
    {
      name: "GraphQL TLS trust failure with quoted variables",
      command:
        "gh api graphql -f query='query($owner:String!){repository(owner:$owner,name:\"repo\"){id}}' -F owner=agentlink",
      output:
        'Post "https://api.github.com/graphql": tls: failed to verify certificate: x509: OSStatus -26276',
      code: "managed_network_tls_trust",
    },
    {
      name: "GitHub TLS trust failure after a Git inspection prefix",
      command:
        "git status --short && gh api graphql -f query='{viewer{login}}'",
      output:
        'Post "https://api.github.com/graphql": tls: failed to verify certificate: x509: OSStatus -26276',
      code: "managed_network_tls_trust",
      action: "isolate_failed_step_after_trust_repair",
      sameCommand: false,
    },
    {
      name: "GitHub TLS trust failure in a review loop",
      command:
        'git status --short --branch && for pr in 6430 6464; do gh pr view "$pr" --json number,title; done',
      output:
        'Post "https://api.github.com/graphql": tls: failed to verify certificate: x509: OSStatus -26276',
      code: "managed_network_tls_trust",
      action: "isolate_failed_step_after_trust_repair",
      sameCommand: false,
    },
    {
      name: "default mediated-network GitHub TLS failure",
      command: "gh api /user",
      output: "tls: failed to verify certificate: x509: OSStatus -26276",
      code: "managed_network_tls_trust",
      defaultIntent: true,
    },
    {
      name: "Go test TLS failure with leading snapshot assignment",
      command: "UPDATE_SNAPS=1 go test ./...",
      output:
        'go: downloading example.com/dependency v1.2.3: Get "https://proxy.golang.org/example.com/dependency/@v/v1.2.3.zip": tls: failed to verify certificate: x509: OSStatus -26276',
      code: "managed_network_tls_trust",
      goGuidance: true,
    },
    {
      name: "Go module download TLS failure",
      command: "go mod download",
      output:
        'Get "https://proxy.golang.org/example.com/dependency/@v/v1.2.3.zip": x509: certificate signed by unknown authority',
      code: "managed_network_tls_trust",
      goGuidance: true,
    },
    {
      name: "proxy-unaware Node DNS failure",
      command: "node fetch-package.mjs",
      output: "TypeError: fetch failed: getaddrinfo ENOTFOUND unpkg.com",
      code: "managed_network_proxy_unaware_dns",
    },
  ])(
    "attaches bounded guidance after a managed-network $name without retrying natively",
    async ({
      command,
      output,
      code,
      action,
      sameCommand,
      defaultIntent,
      exitCode = 1,
      uncertainSegment,
      goGuidance,
    }) => {
      const execute = vi.fn(async () => ({
        exit_code: exitCode,
        output,
        output_captured: true,
        terminal_id: "sandbox-managed-failure",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }));
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-managed-failure",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose: vi.fn(),
      }));
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        rationale: "The requested destination is authorized.",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          sandbox_permissions: defaultIntent
            ? undefined
            : "require_managed_network",
          reason: "Access the reviewed public service.",
        },
        {
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval: vi.fn(),
        } as never,
        "session-managed-network-failure-guidance",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(prepareExecution).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        exit_code: exitCode,
        output,
        security: { route: "sandbox" },
        retry_guidance: { code, automatic_retry: false },
      });
      if (action) {
        expect(payload.retry_guidance.options[0]).toMatchObject({
          action,
          same_command: sameCommand,
        });
      }
      if (code === "sandbox_npm_cache_write") {
        expect(JSON.stringify(payload.retry_guidance)).not.toContain(
          '"temporary_home":true',
        );
        expect(payload.retry_guidance.message).toContain("Do not replace HOME");
        expect(payload.missing_sandbox_capabilities).toEqual([]);
      }
      if (action === "inspect_git_url_rewrites") {
        expect(payload.retry_guidance.message).toContain("insteadOf");
        expect(payload.retry_guidance.options).not.toContainEqual(
          expect.objectContaining({ transport: "https" }),
        );
      }
      if (goGuidance) {
        expect(payload.retry_guidance.message).toMatch(
          /inspect the command results and partial workspace changes first/i,
        );
        expect(payload.retry_guidance.prohibited_workarounds).toContain(
          "blindly_replay_original_command",
        );
        expect(payload.retry_guidance.prohibited_workarounds).toContain(
          "disable_tls_verification",
        );
        expect(payload.retry_guidance.options).toHaveLength(3);
        for (const option of payload.retry_guidance.options) {
          expect(option.same_command).toBe(false);
        }
        expect(JSON.stringify(payload.retry_guidance)).not.toContain(
          '"same_command":true',
        );
        expect(payload.retry_guidance.options[2]).toMatchObject({
          sandbox_permissions: "require_escalated",
          reason_required: true,
          reviewed_native_execution: true,
          inspect_partial_changes_first: true,
        });
      }
      if (uncertainSegment) {
        expect(payload.retry_guidance.message).toMatch(
          /does not establish which segment failed or the status of each segment/i,
        );

        expect(payload.retry_guidance.prohibited_workarounds).toContain(
          "blindly_replay_successful_prefixes",
        );
      }
      expect(payload.retry_lineage_id).toBeUndefined();
    },
  );

  it.each([
    {
      command: "git fetch https://github.com/owner/repo.git",
      output: "remote: repository not found",
    },
    {
      command: "npm view vite version",
      output: "x509: certificate signed by unknown authority",
    },
    {
      command: "go test ./...",
      output:
        "Get https://proxy.golang.org/example/@v/v1.zip: connection reset",
    },
    {
      command: "npm test",
      output:
        "Get https://proxy.golang.org/example/@v/v1.zip: x509: certificate signed by unknown authority",
    },
    {
      command: "gh api /user && echo done",
      output: "x509: certificate signed by unknown authority",
    },
    {
      command: "gh api /user & curl https://example.com",
      output: "x509: certificate signed by unknown authority",
    },
    {
      command: "npm run fetch-fixture",
      output: "TypeError: fetch failed: getaddrinfo ENOTFOUND unpkg.com",
    },
    {
      command: "echo 'x509: certificate signed by unknown authority'",
      output: "x509: certificate signed by unknown authority",
    },
    {
      command: "echo 'Connection closed by UNKNOWN port 65535' && npm test",
      output:
        "nc: authentication method negotiation failed\\nConnection closed by UNKNOWN port 65535",
    },
    {
      command: "node app.mjs",
      output: "application log: dependency ENOTFOUND but no fetch failure",
    },
    {
      command: "node --test",
      output: `fixture: TypeError: fetch failed${"x".repeat(1_100)}getaddrinfo ENOTFOUND fixture.invalid`,
    },
  ])(
    "does not attach managed transport guidance to unrelated failure: $command",
    async ({ command, output }) => {
      const execute = vi.fn(async () => ({
        exit_code: 1,
        output,
        output_captured: true,
        terminal_id: "sandbox-unrelated-failure",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }));
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-managed-unrelated",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose: vi.fn(),
      }));
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        rationale: "The requested destination is authorized.",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          sandbox_permissions: "require_managed_network",
          reason: "Access the reviewed public service.",
        },
        {
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval: vi.fn(),
        } as never,
        "session-managed-network-unrelated-failure",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(textPayload(result).retry_guidance).toBeUndefined();
    },
  );

  it.each([
    {
      name: "loopback listener denial",
      output: "Error: listen EPERM: operation not permitted 127.0.0.1:47200",
      missing: ["network.allow_local_binding"],
      action: "retry_with_missing_sandbox_capabilities",
      option: {
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason_required: true,
      },
    },
    {
      name: "listener denial with an unrelated workspace npm cache log",
      output:
        "Error: listen EPERM: operation not permitted 127.0.0.1:47200\nnpm error log: /workspace/.npm/_logs/error.log",
      missing: ["network.allow_local_binding"],
      action: "retry_with_missing_sandbox_capabilities",
      option: {
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason_required: true,
      },
    },
    {
      name: "non-cache host HOME write denial",
      output: `npm error failed to write '${os.homedir()}/.agentlink/state.json'`,
      missing: ["temporary_home"],
      action: "retry_with_missing_sandbox_capabilities",
      option: { temporary_home: true },
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "npx cache denial preserves HOME",
      command: "npx --yes @vscode/vsce ls",
      output: `npm error Log files were not written due to an error writing to the directory: ${os.homedir()}/.npm/_logs`,
      code: "sandbox_npm_cache_write",
      missing: [],
      action: "inspect_npm_cache_configuration",
      sameCommand: false,
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "combined listener and host HOME denial",
      output: `Error: listen EPERM: operation not permitted ::1\nnpm error failed to write '${os.homedir()}/.agentlink/state.json'`,
      missing: ["temporary_home", "network.allow_local_binding"],
      action: "retry_with_missing_sandbox_capabilities",
      option: {
        temporary_home: true,
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason_required: true,
      },
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "managed-network gcloud credential HOME denial",
      command: "gcloud auth list",
      output: `ERROR: failed to write credentials to ${os.homedir()}/.config/gcloud/credentials.db: permission denied`,
      missing: [],
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "gcloud credential HOME denial",
      command: "gcloud auth print-access-token",
      output: `ERROR: failed to write credentials to ${os.homedir()}/.config/gcloud/credentials.db: permission denied`,
      missing: [],
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "mise credential-backed command HOME denial",
      command: "mise run deploy",
      output: `mise: failed to write state to ${os.homedir()}/.local/state/mise/session: operation not permitted`,
      missing: [],
      nativeOption: {
        action: "reviewed_native_retry_preserving_host_home",
        same_command: true,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "compound gcloud credential HOME denial",
      command: "npm run prepare && gcloud auth print-access-token",
      output: `ERROR: failed to write credentials to ${os.homedir()}/.config/gcloud/credentials.db: permission denied`,
      missing: [],
      sameCommand: false,
      nativeOption: {
        action:
          "isolate_failed_step_for_reviewed_native_retry_preserving_host_home",
        same_command: false,
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "Turbopack internal listener denial",
      command: "pnpm build",
      output:
        "Turbopack panic\nCaused by:\n- creating new process\n- binding to a port\n- Operation not permitted (os error 1)",
      missing: ["network.allow_local_binding"],
      action: "retry_with_missing_sandbox_capabilities",
      option: {
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason_required: true,
      },
    },
    {
      name: "Node heap exhaustion",
      command: "npx vitest run src/tools/executeCommand.test.ts",
      output:
        "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
      action: "retry_with_larger_node_heap",
      code: "sandbox_node_oom",
      option: {
        env: { NODE_OPTIONS: "--max-old-space-size=6144" },
      },
    },
    ...[
      {
        command:
          "swift test --package-path ios/NativeServices --scratch-path /tmp/personaldresser-native-documents-tests --filter WardrobeStoreTests",
        retry:
          "swift test --disable-sandbox --package-path ios/NativeServices --scratch-path /tmp/personaldresser-native-documents-tests --filter WardrobeStoreTests",
      },
      {
        command:
          "swift test --scratch-path /tmp/personaldresser-native-image-tests --filter ImageTransportTests",
        retry:
          "swift test --disable-sandbox --scratch-path /tmp/personaldresser-native-image-tests --filter ImageTransportTests",
      },
      {
        command: "swift build --package-path 'ios/Native Services' -c debug",
        retry:
          "swift build --disable-sandbox --package-path 'ios/Native Services' -c debug",
      },
      { command: "swift test", retry: "swift test --disable-sandbox" },
    ].map(({ command, retry }) => ({
      name: `SwiftPM nested sandbox denial: ${command}`,
      command,
      output:
        "error: 'nativeservices': Invalid manifest\nsandbox-exec: sandbox_apply: Operation not permitted",
      action: "retry_with_swiftpm_sandbox_disabled",
      code: "sandbox_swiftpm_nested_sandbox",
      sameCommand: false,
      missing: undefined,
      nativeOption: undefined,
      option: {
        command: retry,
        sandbox_permissions: "require_managed_network",
        reason_required: true,
      },
    })),
    {
      name: "Metal Toolchain MobileAsset lookup denial",
      command: "xcrun metal -c -Wall shader.metal -o build/shader.air",
      output:
        "error: cannot execute tool 'metal' due to missing Metal Toolchain; use: xcodebuild -downloadComponent MetalToolchain",
      action: "reviewed_native_retry",
      code: "sandbox_metal_toolchain_lookup",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "Xcode macro plugin failure inside the macOS sandbox",
      command: "xcodebuild -scheme Demo build",
      output:
        "external macro implementation type 'ObservationMacros.ObservableMacro' could not be found for macro 'Observable()'; /usr/bin/swift-plugin-server produced malformed response",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "swiftc macro plugin failure behind a nested sandbox denial",
      command:
        "swiftc -swift-version 5 -warnings-as-errors -typecheck Notes.swift",
      output:
        "sandbox-exec: sandbox_apply: Operation not permitted\nerror: external macro implementation type 'SwiftUIMacros.StateMacro' could not be found for macro 'State()'; plugin for module 'SwiftUIMacros' not found",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "Terraform provider plugin Unix socket bind denial",
      command:
        "terraform -chdir=infra test -filter=tests/a.tftest.hcl -no-color",
      output:
        'plugin init error: error="listen unix /private/var/folders/ab/T/plugin2881475746: bind: operation not permitted"',
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "host process inspection denial",
      command: "ps aux",
      output: "/bin/ps: operation not permitted",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "tsx Unix IPC denial",
      command: "npx tsx /tmp/probe.ts",
      output:
        "Error: listen EPERM: operation not permitted /private/var/folders/tmp/tsx-501/12345.pipe",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "compound mise-wrapped container runtime socket denial",
      command: "mise run prepare && mise run test:server",
      output:
        "permission denied while trying to connect to unix:///Users/test/.colima/default/docker.sock",
      action: "isolate_failed_step_for_reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
      sameCommand: false,
    },
    {
      name: "mise-wrapped container runtime socket denial",
      command: "mise run test:server",
      output:
        "permission denied while trying to connect to unix:///Users/test/.colima/default/docker.sock",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "mise trusted-config symlink denial",
      command: "mise run gen:sqlc-server",
      output: `failed to ln -sf /workspace/project/mise.toml ${os.homedir()}/.local/state/mise/trusted-configs/project: Operation not permitted`,
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "container runtime socket denial",
      command: "docker compose down",
      output:
        "permission denied while trying to connect to the Docker daemon socket at unix:///Users/test/.colima/default/docker.sock",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "testcontainers socket denial",
      command: "go test ./internal/integration/...",
      output:
        "testcontainers: permission denied connecting to unix:///Users/test/.colima/default/docker.sock",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "Rust testcontainers socket denial",
      command: "cargo test",
      output:
        "testcontainers: permission denied connecting to unix:///Users/test/.colima/default/docker.sock",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "Gradle native cache lock denial",
      command: "./gradlew --offline compileDebugKotlin --stacktrace",
      output:
        "Caused by: java.io.FileNotFoundException: /Users/test/.gradle/native/abc123/osx-aarch64/libnative-platform.dylib.lock (Operation not permitted)",
      code: "sandbox_host_integration",
      action: "inspect_writable_gradle_cache",
      sameCommand: false,
    },
    {
      name: "indirect test-runner signal denial",
      command: "make test",
      output: "failed to send SIGTERM: operation not permitted",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "gh host keyring credential failure",
      command: "gh auth status",
      output:
        "github.com\n  X Failed to log in to github.com account octocat (keyring)\n  - Active account: true\n  - The token in keyring is invalid.",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
    {
      name: "compound gh host keyring credential failure",
      command: "git status --short && gh auth status",
      output: "  - The token in keyring is invalid.",
      action: "isolate_failed_step_for_reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
      sameCommand: false,
    },
    {
      name: "host process signal denial",
      command: "kill 80446",
      output: "operation not permitted",
      action: "reviewed_native_retry",
      code: "sandbox_host_integration",
      option: {
        sandbox_permissions: "require_escalated",
        reason_required: true,
        reviewed_native_execution: true,
      },
    },
  ])(
    "attaches narrow sandbox retry guidance for $name",
    async ({
      command = "npm test",
      output,
      missing,
      action,
      code = "sandbox_missing_capabilities",
      option,
      nativeOption,
      sameCommand = true,
    }) => {
      const execute = vi.fn(async () => ({
        exit_code: 1,
        output,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        terminal_id: "sandbox-missing-capability",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }));
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-missing-capability",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose: vi.fn(),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          ...(missing?.length === 0
            ? {
                sandbox_permissions: "require_managed_network" as const,
                reason: "Read authenticated cloud metadata",
              }
            : {}),
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-missing-sandbox-capability",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      expect(textPayload(result)).toMatchObject({
        exit_code: 1,
        output,
        ...(missing ? { missing_sandbox_capabilities: missing } : {}),
        retry_guidance: {
          code,
          automatic_retry: false,
          options: [
            ...(action
              ? [{ action, same_command: sameCommand, ...option }]
              : []),
            ...(nativeOption ? [nativeOption] : []),
          ],
        },
      });
    },
  );

  it.each([
    {
      name: "Gradle library failure without a lock denial",
      command: "./gradlew --offline build",
      output: "Failed to load native library 'libnative-platform.dylib'",
    },
    {
      name: "missing macro without plugin failure",
      command: "xcodebuild -scheme Demo build",
      output:
        "external macro implementation type 'Demo.Macro' could not be found",
    },
    {
      name: "swiftc missing macro without a nested sandbox denial",
      command: "swiftc -typecheck Notes.swift",
      output:
        "error: external macro implementation type 'Demo.Macro' could not be found; swift-plugin-server produced malformed response",
    },
    {
      name: "Terraform-shaped socket denial from an unrelated command",
      command: "cat tf.log",
      output:
        'listen unix /private/var/folders/ab/T/plugin123: bind: operation not permitted"',
    },
    {
      name: "macro diagnostics from an unrelated command",
      command: "cat build.log",
      output:
        "external macro implementation type 'Demo.Macro' could not be found; swift-plugin-server produced malformed response",
    },
    {
      name: "ordinary Swift compiler error",
      command: "swift test",
      output: "error: cannot find 'Foo' in scope",
    },
    {
      name: "already disabled SwiftPM sandbox",
      command: "swift test --disable-sandbox",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
    },
    {
      name: "compound SwiftPM command",
      command: "swift package resolve && swift test",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
    },
    {
      name: "env-prefixed SwiftPM command",
      command: "FOO=1 swift test",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
    },
    {
      name: "SwiftPM command with substitution",
      command: "swift test --filter $(cat filter.txt)",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
    },
    {
      name: "unsupported SwiftPM subcommand",
      command: "swift run Tool",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
    },
    {
      name: "native route",
      command: "swift test",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
      route: "native" as const,
    },
    {
      name: "timed-out run",
      command: "swift test",
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
      timedOut: true,
    },
  ])(
    "does not attach Swift sandbox guidance for $name",
    async ({ command, output, route = "sandbox", timedOut = false }) => {
      const execute = vi.fn(async () => ({
        exit_code: 1,
        output,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        ...(timedOut ? { timed_out: true } : {}),
        terminal_id: "swiftpm-negative",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }));
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-swiftpm-negative",
          route,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose: vi.fn(),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-swiftpm-negative",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      const payload = textPayload(result) as {
        retry_guidance?: { code?: string };
      };
      expect(payload.retry_guidance?.code).not.toBe(
        "sandbox_swiftpm_nested_sandbox",
      );
      expect(payload.retry_guidance?.code).not.toBe("sandbox_host_integration");
      expect(execute).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves temporary_home and never re-executes for SwiftPM nested sandbox guidance", async () => {
    const execute = vi.fn(async () => ({
      exit_code: 1,
      output: "sandbox-exec: sandbox_apply: Operation not permitted",
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "swiftpm-temp-home",
      command_sent: true,
      process_launched: true,
      execution_mode: "sandbox_pty" as const,
    }));
    const prepareExecution = vi.fn(async (_options, routeContext) => ({
      security: {
        auditId: "audit-swiftpm-temp-home",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute,
      dispose: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "swift test --filter ImageTransportTests",
        temporary_home: true,
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-swiftpm-temp-home",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      retry_guidance: {
        code: "sandbox_swiftpm_nested_sandbox",
        automatic_retry: false,
        options: [
          {
            command:
              "swift test --disable-sandbox --filter ImageTransportTests",
            sandbox_permissions: "require_managed_network",
            temporary_home: true,
          },
        ],
      },
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(prepareExecution).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "pre-connect timeout",
      connect: "0.000000",
      code: 28,
      expected: true,
    },
    {
      name: "response timeout after connection",
      connect: "0.010000",
      code: 28,
      expected: false,
    },
    {
      name: "non-timeout failure",
      connect: "0.000000",
      code: 7,
      expected: false,
    },
  ])(
    "classifies only evidenced managed curl $name",
    async ({ connect, code, expected }) => {
      executeCommand.mockResolvedValue({
        exit_code: code,
        output: `curl: (${code}) Connection timed out after 15000 milliseconds\nhttp_status=000 connect_seconds=${connect} tls_seconds=0.000000 total_seconds=15.006557\n`,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        terminal_id: "managed-connect",
        command_sent: true,
        process_launched: true,
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const payload = textPayload(
        await handleExecuteCommand(
          {
            command: "curl --max-time 15 https://example.com/status",
            sandbox_permissions: "require_managed_network",
            reason: "Inspect public endpoint connectivity",
          },
          { isCommandApproved: () => true } as never,
          { isRecentlyApproved: () => true } as never,
          "managed-connect",
          undefined,
          {
            terminalProvider,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        ),
      );
      if (expected) {
        expect(payload).toMatchObject({
          network_failure_evidence: {
            connection_established: false,
            tls_handshake_established: false,
            cause: "undetermined",
          },
          retry_guidance: {
            code: "managed_network_connect_timeout",
            automatic_retry: false,
          },
        });
        expect(payload.retry_guidance.options[1]).toMatchObject({
          same_command: false,
          sandbox_permissions: "require_escalated",
          reason_required: true,
        });
      } else expect(payload.retry_guidance).toBeUndefined();
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      command: "npm test",
      toolchainPath: "/Users/test/.local/share/mise/shims:/usr/bin",
    },
    { command: "npm test", toolchainPath: "/Users/test/.asdf/shims:/usr/bin" },
    {
      command: "/Users/test/.local/share/mise/shims/npm test",
      toolchainPath: "/usr/bin",
    },
    { command: "/Users/test/.asdf/shims/npm test", toolchainPath: "/usr/bin" },
    { command: "gcloud auth list", toolchainPath: "/usr/bin" },
    { command: "mise run test", toolchainPath: "/usr/bin" },
  ])(
    "does not recommend disposable HOME for $command using $toolchainPath",
    async ({ command, toolchainPath }) => {
      vi.spyOn(fs, "accessSync").mockImplementation(() => undefined);
      vi.spyOn(fs, "statSync").mockReturnValue({
        isFile: () => true,
      } as fs.Stats);
      executeCommand.mockResolvedValue({
        exit_code: 1,
        output: `failed to write ${os.homedir()}/.agentlink/log: permission denied`,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        terminal_id: "host-config",
        command_sent: true,
        process_launched: true,
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const payload = textPayload(
        await handleExecuteCommand(
          { command, env: { PATH: toolchainPath } },
          { isCommandApproved: () => true } as never,
          { isRecentlyApproved: () => true } as never,
          "host-config",
          undefined,
          {
            terminalProvider,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        ),
      );
      expect(payload).toMatchObject({
        temporary_home_unsuitable: expect.any(String),
        missing_sandbox_capabilities: [],
        retry_guidance: {
          automatic_retry: false,
          options: [
            {
              action: "reviewed_native_retry_preserving_host_home",
              sandbox_permissions: "require_escalated",
            },
          ],
        },
      });
      expect(JSON.stringify(payload.retry_guidance)).not.toContain(
        '"temporary_home":true',
      );
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it("does not treat an unrelated shim PATH or Promise diagnostic as host toolchain evidence", async () => {
    vi.spyOn(fs, "accessSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "statSync").mockReturnValue({
      isFile: () => true,
    } as fs.Stats);
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output: `Promise rejected for untrusted config: failed to write ${os.homedir()}/.npm/log: permission denied`,
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "unrelated-shim-path",
      command_sent: true,
      process_launched: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const payload = textPayload(
      await handleExecuteCommand(
        {
          command: "npm test",
          env: { PATH: "/usr/bin:/Users/test/.asdf/shims" },
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "unrelated-shim-path",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      ),
    );
    expect(payload.temporary_home_unsuitable).toBeUndefined();
    expect(payload.missing_sandbox_capabilities).toEqual([]);
    expect(payload.retry_guidance.code).toBe("sandbox_npm_cache_write");
    expect(payload.retry_guidance.options[0].action).toBe(
      "inspect_npm_cache_configuration",
    );
    expect(JSON.stringify(payload.retry_guidance)).not.toContain(
      '"temporary_home":true',
    );
  });

  it("suppresses generic native retry when a structured HOME denial has a narrow sandbox retry", async () => {
    const violation = {
      operation: "file-write" as const,
      target: `${os.homedir()}/.npm/_logs/error.log`,
      reason: "The sandbox denied a host HOME write",
      occurredAt: 123,
    };
    const execute = vi.fn(async () => ({
      exit_code: 1,
      output: `npm error failed to write '${os.homedir()}/.npm/_logs/error.log'`,
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "sandbox-structured-home-denial",
      command_sent: true,
      process_launched: true,
      execution_mode: "sandbox_pty" as const,
      sandbox: {
        policyVersion: "policy-v1",
        profileId: "workspace-write",
        backend: "seatbelt",
        capabilities: {
          backend: "seatbelt",
          processTree: true,
          filesystemRead: "host-visible" as const,
          filesystemWrite: "strict" as const,
          network: "loopback" as const,
          privateHome: false,
          privateTmp: false,
          hostIpcBlocked: false,
          resourceLimits: "partial" as const,
          warnings: [],
        },
        violations: [violation],
      },
    }));
    const prepareExecution = vi.fn(async (_options, routeContext) => ({
      security: {
        auditId: "audit-structured-home-denial",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute,
      dispose: vi.fn(),
    }));
    const review = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(() => ({
          rule: { pattern: "npm test", mode: "exact" },
          scope: "project",
        })),
      } as never,
      { isRecentlyApproved: () => true } as never,
      "session-structured-home-denial",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(prepareExecution).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(review).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      capability_denial: violation,
      retry_outcome: "not_attempted",
      retry_reason:
        "npm cache configuration needs inspection and repair before fresh failed-step review; native retry was not attempted.",
      missing_sandbox_capabilities: [],
      retry_guidance: {
        code: "sandbox_npm_cache_write",
        automatic_retry: false,
        options: [
          { action: "inspect_npm_cache_configuration", same_command: false },
          {
            action: "reviewed_native_retry_preserving_host_home",
            same_command: true,
            sandbox_permissions: "require_escalated",
            reason_required: true,
            reviewed_native_execution: true,
          },
        ],
      },
      execution_attempts: [{ attempt: 1, route: "sandbox" }],
    });
  });

  it.each([
    {
      name: "non-loopback listener denial",
      params: { command: "npm test" },
      output: "Error: listen EPERM: operation not permitted 0.0.0.0:47200",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "mixed compound HOME output without a correlated write denial",
      params: { command: "echo EPERM && npm view vite version" },
      output: `unrelated EPERM\nunrelated syscall open\nnpm error path ${os.homedir()}/.npm/_cacache/tmp/fixture`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "host HOME mention without a write denial",
      params: { command: "npm test" },
      output: `Reading configuration from ${os.homedir()}/.config/tool/config.json`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "read-shaped host HOME permission denial",
      params: { command: "npm test" },
      output: `permission denied while reading ${os.homedir()}/.config/tool/config.json`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "write denial inside a workspace under HOME",
      params: { command: "npm test" },
      output: `failed to write ${os.homedir()}/workspace/project/report.json`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
      workspaceRoots: [`${os.homedir()}/workspace/project`],
    },
    {
      name: "incomplete output",
      params: { command: "npm test" },
      output: `failed to write ${os.homedir()}/.npm/_logs/error.log`,
      outputComplete: false,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "manual approval policy",
      params: { command: "npm test" },
      output: `failed to write ${os.homedir()}/.npm/_logs/error.log`,
      outputComplete: true,
      approvalPolicy: "manual" as const,
    },
    {
      name: "listener capability already requested",
      params: {
        command: "npm test",
        sandbox_permissions: "with_additional_permissions" as const,
        additional_permissions: {
          network: { allow_local_binding: true as const },
        },
        reason: "Run listener tests.",
      },
      output: "Error: listen EPERM: operation not permitted 127.0.0.1:47200",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "Turbopack listener denial after local binding grant",
      params: {
        command: "pnpm build",
        sandbox_permissions: "with_additional_permissions" as const,
        additional_permissions: {
          network: { allow_local_binding: true as const },
        },
        reason: "Run the build's internal listener.",
      },
      output:
        "Turbopack panic\nCaused by:\n- binding to a port\n- Operation not permitted (os error 1)",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
      expectedCode: "sandbox_capability_unresolved",
      expectedAction: "inspect_listener_denial",
    },
    {
      name: "tsx Unix IPC denial after unrelated TCP grant",
      params: {
        command: "npx tsx /tmp/probe.ts",
        sandbox_permissions: "with_additional_permissions" as const,
        additional_permissions: {
          network: { allow_local_binding: true as const },
        },
        reason: "Run the probe.",
      },
      output:
        "Error: listen EPERM: operation not permitted /private/tmp/tsx-501/123.pipe",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
      expectedCode: "sandbox_host_integration",
      expectedAction: "reviewed_native_retry",
    },
    {
      name: "temporary HOME already requested",
      params: { command: "npm test", temporary_home: true as const },
      output: `npm error failed to write '${os.homedir()}/.npm/_logs/error.log'`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "unrelated command printing a tsx-shaped pipe denial",
      params: { command: "echo diagnostic" },
      output:
        "Error: listen EPERM: operation not permitted /private/tmp/tsx-501/123.pipe",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "unrelated command printing a mise trusted-config denial",
      params: { command: "echo diagnostic" },
      output: `failed to ln -sf /workspace/project/mise.toml ${os.homedir()}/.local/state/mise/trusted-configs/project: Operation not permitted`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "unrelated command printing a container socket denial",
      params: { command: "echo diagnostic" },
      output:
        "permission denied while trying to connect to /Users/test/.colima/default/docker.sock",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "Turbopack import failure near unrelated permission text",
      params: { command: "pnpm build" },
      output:
        "Turbopack build started\nfailed to import stylesheet\npermission denied while opening output.css",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "distant Turbopack output",
      params: { command: "pnpm build" },
      output: `Turbopack build started\n${"ordinary line\n".repeat(8)}binding to a port\nOperation not permitted`,
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
    {
      name: "uncorrelated Turbopack output",
      params: { command: "pnpm build" },
      output:
        "Turbopack build started\ninternal socket initialized\nunrelated file permission denied",
      outputComplete: true,
      approvalPolicy: "approve-for-me" as const,
    },
  ])(
    "does not attach redundant or unsafe sandbox retry guidance for $name",
    async ({
      params,
      output,
      outputComplete,
      approvalPolicy,
      workspaceRoots,
      expectedCode,
      expectedAction,
    }) => {
      if (workspaceRoots) {
        getWorkspaceRoots.mockReturnValue(workspaceRoots);
        tryGetFirstWorkspaceRoot.mockReturnValue(workspaceRoots[0]);
      }
      const execute = vi.fn(async () => ({
        exit_code: 1,
        output,
        output_captured: true,
        output_complete: outputComplete,
        output_finalized: true,
        terminal_id: "sandbox-no-missing-capability",
        command_sent: true,
        process_launched: true,
        execution_mode: "sandbox_pty" as const,
      }));
      const prepareExecution = vi.fn(async (_options, routeContext) => ({
        security: {
          auditId: "audit-no-missing-capability",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute,
        dispose: vi.fn(),
      }));
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        rationale: "The narrow sandbox capability is required.",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        params,
        {
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval: vi.fn(),
        } as never,
        "session-no-missing-sandbox-capability",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => approvalPolicy,
          commandApprovalReviewer: { review },
        },
      );

      if (expectedCode) {
        const guidance = textPayload(result).retry_guidance;
        expect(guidance).toMatchObject({
          code: expectedCode,
          automatic_retry: false,
        });
        expect(guidance.options[0]).toMatchObject({ action: expectedAction });
      } else {
        expect(textPayload(result).retry_guidance).toBeUndefined();
      }
    },
  );

  it("requires a reason before preparing managed public network", async () => {
    const prepareExecution = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "npm view vite version",
        sandbox_permissions: "require_managed_network",
        reason: "   ",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-managed-network-no-reason",
      undefined,
      { terminalProvider: { ...terminalProvider, prepareExecution } },
    );

    expect(textPayload(result)).toEqual({
      status: "rejected",
      command: "npm view vite version",
      reason:
        'sandbox_permissions="require_managed_network" requires a non-empty reason explaining why the additional authority is needed.',
      command_sent: false,
    });
    expect(prepareExecution).not.toHaveBeenCalled();
  });

  it.each([
    [
      {
        command: "npm test",
        sandbox_permissions: "with_additional_permissions" as const,
        reason: "Start the test listener.",
      },
      'sandbox_permissions="with_additional_permissions" currently requires additional_permissions.network.allow_local_binding=true.',
    ],
    [
      {
        command: "npm test",
        additional_permissions: {
          network: { allow_local_binding: true as const },
        },
      },
      'additional_permissions requires sandbox_permissions="with_additional_permissions".',
    ],
  ])(
    "rejects mismatched local-binding capability input before preparation",
    async (params, reason) => {
      const prepareExecution = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        params,
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-local-binding-invalid",
        undefined,
        { terminalProvider: { ...terminalProvider, prepareExecution } },
      );

      expect(textPayload(result)).toEqual({
        status: "rejected",
        command: "npm test",
        reason,
        command_sent: false,
      });
      expect(prepareExecution).not.toHaveBeenCalled();
    },
  );

  it("does not suggest a native Git retry for a binding-only command", async () => {
    classifyPredictableGitMetadataWriter.mockReturnValue({
      subcommands: ["add"],
    });
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      {
        command: "git add file.txt",
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: {
          network: { allow_local_binding: true, disable_public_network: true },
        },
        reason: "Keep the command offline.",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-binding-git",
      undefined,
      { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
    );
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      command_sent: false,
      reason: expect.stringContaining("disable_public_network"),
    });
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it.each(["manual", "approve-for-me"] as const)(
    "keeps binding-only commands off native and public routes under %s",
    async (policy) => {
      const prepareExecution = vi.fn(async () => {
        throw new SandboxAvailabilityError("runtime-unavailable", "offline");
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        {
          command: "npm test",
          sandbox_permissions: "with_additional_permissions",
          additional_permissions: {
            network: {
              allow_local_binding: true,
              disable_public_network: true,
            },
          },
          reason: "Run loopback tests without the public proxy.",
        },
        { isCommandApproved: () => true } as never,
        { enqueueCommandApproval: vi.fn() } as never,
        "session-binding-only",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => policy,
        },
      );
      if (policy === "manual") {
        expect(textPayload(result)).toMatchObject({
          status: "rejected",
          command_sent: false,
        });
        expect(prepareExecution).not.toHaveBeenCalled();
      } else {
        expect(prepareExecution).toHaveBeenCalledOnce();
        expect(prepareExecution).toHaveBeenCalledWith(
          expect.objectContaining({
            sandboxCapabilityRequest: { allowLocalBinding: true },
            onManagedNetworkRequest: undefined,
          }),
          expect.objectContaining({
            requiredAuthority: "sandbox",
            approvalRequirement: "explicit-permissions",
          }),
        );
        expect(textPayload(result)).toMatchObject({ status: "blocked" });
      }
    },
  );

  it("uses an explicit Allow rule for disposable-HOME and local-binding capabilities without Guardian review", async () => {
    const execute = vi.fn(async () => ({
      exit_code: 0,
      output: "listening",
      output_captured: true,
      terminal_id: "sandbox-listener-1",
      command_sent: true,
      process_launched: true,
      execution_mode: "sandbox_pty" as const,
    }));
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-listener",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
        sandbox: {
          attestationId: "attestation-listener",
          attestationVersion: "sandbox-behavior-v3",
          policyVersion: "policy-v4",
          profileId: "workspace-write",
          backend: "seatbelt" as const,
          architecture: "arm64" as const,
          capabilities: {
            backend: "seatbelt",
            processTree: true,
            filesystemRead: "host-visible" as const,
            filesystemWrite: "strict" as const,
            network: "partial" as const,
            privateHome: false,
            privateTmp: false,
            hostIpcBlocked: false,
            resourceLimits: "partial" as const,
            warnings: [],
          },
          grant: { grantId: "grant-listener", auditId: "audit-listener-grant" },
          capabilityRequest: {
            unrestrictedPublicNetwork: true,
            allowLocalBinding: true,
          },
        },
      },
      execute,
      dispose: vi.fn(),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Command review timed out",
      model: "review-model",
      status: "timed_out" as const,
    }));
    const enqueueCommandApproval = vi.fn();
    const clearRetainedDenial = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "npm test",
        temporary_home: true,
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason: "Start the test listener.",
      },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            {
              session: [],
              project: [
                {
                  pattern: "npm test",
                  mode: "prefix",
                  decision: "allow",
                },
              ],
              global: [],
            },
            command,
          ),
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(() => ({
          rule: { pattern: "npm test", mode: "prefix", decision: "allow" },
          scope: "project",
        })),
      } as never,
      { isRecentlyApproved: () => true, enqueueCommandApproval } as never,
      "session-local-binding",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        retainedCommandReviewDenials: {
          has: () => true,
          retain: vi.fn(),
          clear: clearRetainedDenial,
          clearSession: vi.fn(),
          list: () => [],
        },
        isSessionActive: () => true,
      },
    );

    expect(classifyPredictableGitMetadataWriter).toHaveBeenCalledWith({
      command: "npm test",
      hasEnvironmentOverrides: true,
      hasInlineFiles: false,
    });
    expect(resolveBaselineProtectedGitMetadataForCwd).not.toHaveBeenCalled();
    expect(prepareExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "npm test",
        temporaryHome: true,
        sandboxCapabilityRequest: {
          unrestrictedPublicNetwork: true,
          allowLocalBinding: true,
        },
        onManagedNetworkRequest: expect.any(Function),
      }),
      expect.objectContaining({
        requiredAuthority: "sandbox",
        permissionIntent: "additional-permissions",
        approvalRequirement: "explicit-permissions",
        authorityReason: "explicit-rule",
      }),
    );
    expect(review).not.toHaveBeenCalled();
    expect(clearRetainedDenial).toHaveBeenCalledOnce();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      exit_code: 0,
      approval: { by: "explicit_rule" },
      security: {
        permissionIntent: "additional-permissions",
        sandbox: {
          capabilities: { network: "partial" },
          capabilityRequest: {
            unrestrictedPublicNetwork: true,
            allowLocalBinding: true,
          },
        },
      },
    });
  });

  it.each([
    "allow",
    "risky",
    "unavailable",
    "deny",
    "prompt",
    "forbidden",
    "manual",
    "human-drift",
    "destination-drift",
    "retained-denial",
    "first-pass",
    "first-pass-long-answer",
    "rule",
    "unknown-source",
    "late-socket",
  ])(
    "routes unseen public destinations through Guardian with human fallback: %s",
    async (scenario) => {
      let humanRevision = 1;
      const networkRequest = {
        requestId: "network-1",
        sessionId: "session-managed-network",
        auditId: "audit-managed-network",
        terminalId: "sandbox-network-1",
        commandId: "command-1",
        generation: 1,
        command: "npm view vite version",
        cwd: "/workspace",
        reason: "Managed public network requested",
        host: "registry.npmjs.org",
        protocol: "https" as const,
        port: 443,
        address: "104.16.24.34",
        family: 4 as const,
        dnsAnswers: [{ address: "104.16.24.34", family: 4 as const }],
        destinationClass: "public" as const,
      };
      const execute = vi.fn();
      const prepareExecution = vi.fn(async (options, routeContext) => ({
        security: {
          auditId: "audit-managed-network",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
          sandbox: {
            attestationId: "attestation-1",
            attestationVersion: "sandbox-behavior-v1",
            policyVersion: "policy-v1",
            profileId: "workspace-write",
            backend: "seatbelt" as const,
            architecture: "arm64" as const,
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "host-visible" as const,
              filesystemWrite: "strict" as const,
              network: "proxy-only" as const,
              privateHome: false,
              privateTmp: false,
              hostIpcBlocked: false,
              resourceLimits: "partial" as const,
              warnings: [],
            },
            grant: { grantId: "grant-1", auditId: "network-audit-1" },
          },
        },
        execute: async () => {
          const decision = await options.onManagedNetworkRequest?.(
            networkRequest,
            new AbortController().signal,
          );
          execute(decision);
          if (scenario === "retained-denial") {
            execute(
              await options.onManagedNetworkRequest?.(
                {
                  ...networkRequest,
                  requestId: "network-2",
                  commandId: "command-2",
                },
                new AbortController().signal,
              ),
            );
          }
          return {
            exit_code: 0,
            output: "7.0.0",
            output_captured: true,
            terminal_id: "sandbox-network-1",
            command_sent: true,
            process_launched: true,
            execution_mode: "sandbox_pty" as const,
          };
        },
        dispose: vi.fn(),
      }));
      const enqueueCommandApproval = vi.fn();
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "medium" as const,
        userAuthorization: "high" as const,
        rationale: "Routine package registry lookup",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const networkReview = vi.fn(async ({ request }: any) => {
        if (scenario === "human-drift") humanRevision = 2;
        if (scenario === "destination-drift")
          request.host = "unrelated.example";
        return {
          outcome: ["deny", "retained-denial"].includes(scenario)
            ? ("deny" as const)
            : ("allow" as const),
          risk: scenario === "risky" ? ("critical" as const) : ("low" as const),
          userAuthorization: "high" as const,
          rationale: "Destination risk review",
          source:
            scenario === "unknown-source" ? undefined : ("guardian" as const),
          model: "review-model",
          status:
            scenario === "unavailable"
              ? ("unavailable" as const)
              : ("reviewed" as const),
        };
      });
      const enqueueNetworkApproval = vi.fn(() => ({
        promise: Promise.resolve({
          decision: scenario === "retained-denial" ? "reject" : "allow-once",
        }),
      }));
      const evaluateNetworkRules = vi.fn(() => ({
        key: "https://registry.npmjs.org:443",
        decision:
          scenario === "prompt"
            ? ("prompt" as const)
            : scenario === "forbidden"
              ? ("forbidden" as const)
              : scenario === "rule"
                ? ("allow" as const)
                : ("unmatched" as const),
        matches: [],
      }));
      const addNetworkRule = vi.fn(() => true);
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const { createNetworkApprovalReviewer } =
        await import("../approvals/networkApprovalReview.js");
      const firstPass = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        status: "reviewed" as const,
        model: "jev-1.14.0",
        rationale: "private rationale",
      }));
      // The real Jev reviewer, with an answer only its longer history keeps.
      const longAnswer = scenario === "first-pass-long-answer";
      const { buildCommandReviewContextWithMetadata } =
        await import("../approvals/commandApprovalReview.js");
      const { createTypeSafeNetworkFirstPass } =
        await import("../approvals/typeSafeNetworkFirstPass.js");
      const {
        LONG_ANSWER_NOTE,
        SECRET_LOOKING_TOOL_INPUT,
        SECRET_LOOKING_TOOL_OUTPUT,
        longQuestionAnswerMessages,
      } = await import("../testing/longQuestionAnswer.js");
      const reviewContext = buildCommandReviewContextWithMetadata(
        longQuestionAnswerMessages(
          "session-managed-network",
          "Check the Vite version on npm",
        ),
        "session-managed-network",
      );
      const jevFetch = vi.fn(
        async (_url: string | URL | Request, _init?: RequestInit) =>
          new Response(
            JSON.stringify({
              answers: Object.fromEntries(
                ["authorized", "objective_match", "safe", "bounded_impact"].map(
                  (id) => [id, { type: "noul", noul: 0.99 }],
                ),
              ),
            }),
            { headers: { "content-type": "application/json" } },
          ),
      );

      const result = await handleExecuteCommand(
        {
          command: "npm view vite version",
          sandbox_permissions: "require_managed_network",
          reason: "Inspect public package metadata in the mediated sandbox",
        },
        {
          evaluateCommandRules: (_sessionId: string, command: string) =>
            evaluateCommandRulePolicy(
              {
                session: [],
                project: [
                  {
                    pattern: "npm view vite version",
                    mode: "exact",
                    decision: "allow",
                  },
                ],
                global: [],
              },
              command,
            ),
          isCommandApproved: () => true,
          findMatchingCommandRule: vi.fn(() => ({
            rule: {
              pattern: "npm view vite version",
              mode: "exact",
              decision: "allow",
            },
            scope: "project",
          })),
          evaluateNetworkRules,
          addNetworkRule,
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval,
          enqueueNetworkApproval,
        } as never,
        "session-managed-network",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () =>
            scenario === "manual" ? "manual" : "approve-for-me",
          commandApprovalReviewer: { review },
          networkApprovalReviewer:
            scenario === "first-pass" || longAnswer
              ? createNetworkApprovalReviewer({
                  resolveContext: () => undefined,
                  firstPass: longAnswer
                    ? createTypeSafeNetworkFirstPass({
                        getConfig: () => ({ enabled: true }),
                        getApiKey: async () => "test-key",
                        fetch: jevFetch,
                      })
                    : firstPass,
                })
              : { review: networkReview },
          getReviewContextWithMetadata: longAnswer
            ? () => reviewContext
            : undefined,
          retainedCommandReviewDenials: createRetainedCommandReviewDenials(),
          getHumanInputRevision: () => humanRevision,
          getUserObjective: () => "Check the Vite version on npm",
          getReviewContext: () =>
            longAnswer
              ? reviewContext.context
              : [
                  {
                    role: "user",
                    content: "Check the Vite version on npm",
                    directUserInstruction: true,
                  },
                ],
          isSessionActive: () => true,
        },
      );

      if (longAnswer) {
        expect(JSON.stringify(reviewContext.context)).toContain(
          "evidenceOmitted",
        );
        expect(jevFetch).toHaveBeenCalledOnce();
        const sent = String(jevFetch.mock.calls[0]?.[1]?.body);
        expect(sent).toContain(LONG_ANSWER_NOTE);
        expect(sent).not.toContain("evidenceOmitted");
        for (const toolText of [
          SECRET_LOOKING_TOOL_INPUT,
          SECRET_LOOKING_TOOL_OUTPUT,
        ]) {
          expect(JSON.stringify(reviewContext.context)).toContain(toolText);
          expect(sent).not.toContain(toolText);
        }
      }
      if (scenario === "manual") {
        expect(prepareExecution).toHaveBeenCalledWith(
          expect.objectContaining({ onManagedNetworkRequest: undefined }),
          expect.objectContaining({ approvalReviewerSnapshot: "user" }),
        );
        expect(networkReview).not.toHaveBeenCalled();
        expect(enqueueNetworkApproval).not.toHaveBeenCalled();
        return;
      }
      expect(prepareExecution).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "npm view vite version",
          sandboxCapabilityRequest: { unrestrictedPublicNetwork: true },
          onManagedNetworkRequest: expect.any(Function),
        }),
        expect.objectContaining({
          requiredAuthority: "sandbox",
          permissionIntent: "additional-permissions",
          approvalRequirement: "explicit-permissions",
          authorityReason: "explicit-rule",
        }),
      );
      expect(review).not.toHaveBeenCalled();
      const humanFallback = [
        "risky",
        "unavailable",
        "deny",
        "prompt",
        "manual",
      ].includes(scenario);
      expect(enqueueNetworkApproval).toHaveBeenCalledTimes(
        scenario === "retained-denial" ? 2 : humanFallback ? 1 : 0,
      );
      const reviewed = ![
        "prompt",
        "forbidden",
        "manual",
        "rule",
        "first-pass",
        "first-pass-long-answer",
      ].includes(scenario);
      expect(networkReview).toHaveBeenCalledTimes(reviewed ? 1 : 0);
      if (reviewed)
        expect(networkReview).toHaveBeenCalledWith(
          expect.objectContaining({
            request: expect.objectContaining({
              host:
                scenario === "destination-drift"
                  ? "unrelated.example"
                  : "registry.npmjs.org",
            }),
            userObjective: "Check the Vite version on npm",
          }),
        );
      // Reviewer approvals with a known source are remembered for the session
      // so later commands to the same exact site skip repeated reviews.
      if (
        [
          "allow",
          "first-pass",
          "first-pass-long-answer",
          "late-socket",
        ].includes(scenario)
      ) {
        expect(addNetworkRule).toHaveBeenCalledTimes(1);
        expect(addNetworkRule).toHaveBeenCalledWith(
          "session-managed-network",
          {
            pattern: "https://registry.npmjs.org:443",
            mode: "exact",
            decision: "allow",
          },
          "session",
        );
      } else {
        expect(addNetworkRule).not.toHaveBeenCalled();
      }
      const audit = result.uiMeta?.authorizationAudit;
      expect(audit?.decisions.length).toBeGreaterThan(0);
      const basis = ["forbidden", "rule"].includes(scenario)
        ? "rule"
        : ["human-drift", "destination-drift"].includes(scenario)
          ? "host-policy"
          : scenario === "first-pass" || longAnswer
            ? "first-pass"
            : scenario === "unknown-source"
              ? "unknown"
              : humanFallback || scenario === "retained-denial"
                ? "human"
                : "guardian";
      expect(audit?.decisions.at(-1)?.basis).toBe(basis);
      expect(JSON.stringify(audit)).not.toMatch(
        /registry|104\.16|npm view|Destination risk|private rationale/,
      );
      if (scenario === "first-pass")
        expect(audit?.decisions[0]).toMatchObject({
          reviewer: "first-pass",
          model: "jev-1.14.0",
          risk: "low",
        });
      if (scenario === "unavailable")
        expect(audit?.decisions[0]?.risk).toBeUndefined();
      if (scenario === "late-socket") {
        const snapshot = JSON.stringify(audit);
        await prepareExecution.mock.calls[0]![0].onManagedNetworkRequest(
          { ...networkRequest, requestId: "later" },
          new AbortController().signal,
        );
        expect(JSON.stringify(result.uiMeta?.authorizationAudit)).toBe(
          snapshot,
        );
      }
      const { ActivityTraceRecorder } =
        await import("../agent/ActivityTraceRecorder.js");
      const { handleDiagnoseActivity } = await import("./diagnoseActivity.js");
      const directory = fs.mkdtempSync("/tmp/network-authorization-");
      const recorder = new ActivityTraceRecorder({ workspaceDir: directory });
      try {
        recorder.appendAgentEvent(
          "session-managed-network",
          "project",
          {
            type: "tool_result",
            toolCallId: "network-call",
            toolName: "execute_command",
            result: result.content,
            durationMs: 1,
            authorizationAudit: audit,
          },
          "foreground_agent",
        );
        const diagnosis = handleDiagnoseActivity(
          { tool_name: "execute_command", limit: 1 },
          {
            diagnose: (query) =>
              recorder.diagnoseSessionActivity(
                "session-managed-network",
                query,
              ),
          },
        );
        expect(
          (
            diagnosis.data as {
              evidence: Array<{ authorizationAudit: unknown }>;
            }
          ).evidence[0]?.authorizationAudit,
        ).toEqual(audit);
      } finally {
        await recorder.dispose();
        fs.rmSync(directory, { recursive: true, force: true });
      }
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledWith(
        [
          "forbidden",
          "human-drift",
          "destination-drift",
          "retained-denial",
        ].includes(scenario)
          ? "reject"
          : "allow-once",
      );
      expect(textPayload(result)).toMatchObject({
        exit_code: 0,
        approval: { by: "explicit_rule" },
        security: {
          route: "sandbox",
          permissionIntent: "additional-permissions",
          sandbox: {
            capabilities: { network: "proxy-only" },
            grant: { grantId: "grant-1", auditId: "network-audit-1" },
          },
        },
      });
    },
  );

  it("does not let a command allow rule override an explicit managed-network prompt", async () => {
    const request = {
      requestId: "network-prompt-1",
      sessionId: "session-network-prompt",
      auditId: "audit-network-prompt",
      terminalId: "sandbox-network-prompt",
      commandId: "command-network-prompt",
      generation: 1,
      command: "npm view vite version",
      cwd: "/workspace",
      reason: "Read public package metadata",
      host: "registry.npmjs.org",
      protocol: "https" as const,
      port: 443,
      address: "104.16.24.34",
      family: 4 as const,
      dnsAnswers: [{ address: "104.16.24.34", family: 4 as const }],
      destinationClass: "public" as const,
    };
    const enqueueNetworkApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "allow-once" }),
    }));
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-network-prompt",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => {
        expect(
          await options.onManagedNetworkRequest(
            request,
            new AbortController().signal,
          ),
        ).toBe("allow-once");
        return {
          exit_code: 0,
          output: "7.0.0",
          output_captured: true,
          terminal_id: "sandbox-network-prompt",
          command_sent: true,
          process_launched: true,
          execution_mode: "sandbox_pty" as const,
        };
      },
      dispose: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      {
        command: "npm view vite version",
        sandbox_permissions: "require_managed_network",
        reason: "Read public package metadata from the npm registry.",
      },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            {
              session: [],
              project: [
                {
                  pattern: "npm view vite version",
                  mode: "exact",
                  decision: "allow",
                },
              ],
              global: [],
            },
            command,
          ),
        isCommandApproved: () => true,
        evaluateNetworkRules: () => ({
          key: "https://registry.npmjs.org:443",
          decision: "prompt" as const,
          matches: [],
        }),
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval: vi.fn(),
        enqueueNetworkApproval,
      } as never,
      "session-network-prompt",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: {
          review: async () => ({
            outcome: "allow" as const,
            risk: "low" as const,
            userAuthorization: "high" as const,
            rationale: "The exact command is authorized.",
            model: "review-model",
            status: "reviewed" as const,
          }),
        },
      },
    );

    expect(enqueueNetworkApproval).toHaveBeenCalledOnce();
  });

  it.each(["session", "project", "global"] as const)(
    "saves and reuses an exact %s managed-network rule",
    async (scope) => {
      const request = {
        requestId: "network-save-1",
        sessionId: `session-network-${scope}`,
        auditId: "audit-network-save",
        terminalId: "sandbox-network-save",
        commandId: "command-network-save",
        generation: 1,
        command: "npm view vite version",
        cwd: "/workspace",
        reason: "Read public package metadata",
        host: "registry.npmjs.org",
        protocol: "https" as const,
        port: 443,
        address: "104.16.24.34",
        family: 4 as const,
        dnsAnswers: [{ address: "104.16.24.34", family: 4 as const }],
        destinationClass: "public" as const,
      };
      let saved = false;
      const decisions: string[] = [];
      const addNetworkRule = vi.fn(() => {
        saved = true;
        return true;
      });
      const evaluateNetworkRules = vi.fn(() => ({
        key: "https://registry.npmjs.org:443",
        decision: saved ? ("allow" as const) : ("prompt" as const),
        matches: [],
      }));
      const enqueueNetworkApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: `allow-${scope}` }),
      }));
      const prepareExecution = vi.fn(async (options, routeContext) => ({
        security: {
          auditId: "audit-network-save",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
          sandbox: {
            attestationId: "attestation-1",
            attestationVersion: "sandbox-behavior-v1",
            policyVersion: "policy-v1",
            profileId: "workspace-write",
            backend: "seatbelt" as const,
            architecture: "arm64" as const,
            capabilities: { network: "proxy-only" as const },
            grant: { grantId: "grant-save", auditId: "network-audit-save" },
          },
        },
        execute: async () => {
          decisions.push(
            await options.onManagedNetworkRequest(
              request,
              new AbortController().signal,
            ),
          );
          decisions.push(
            await options.onManagedNetworkRequest(
              { ...request, requestId: "network-save-2" },
              new AbortController().signal,
            ),
          );
          return {
            exit_code: 0,
            output: "7.0.0",
            output_captured: true,
            terminal_id: "sandbox-network-save",
            command_sent: true,
            process_launched: true,
            execution_mode: "sandbox_pty" as const,
          };
        },
        dispose: vi.fn(),
      }));
      const commandReview = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        rationale: "Authorized package metadata lookup",
        model: "review-model",
        status: "reviewed" as const,
      }));
      const networkReview = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command: "npm view vite version",
          sandbox_permissions: "require_managed_network",
          reason: "Read public package metadata from the npm registry.",
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
          evaluateNetworkRules,
          addNetworkRule,
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval: vi.fn(),
          enqueueNetworkApproval,
        } as never,
        `session-network-${scope}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review: commandReview },
          networkApprovalReviewer: { review: networkReview },
          isSessionActive: () => true,
        },
      );

      expect(textPayload(result).exit_code).toBe(0);
      expect(decisions).toEqual(["allow-once", "allow-once"]);
      expect(enqueueNetworkApproval).toHaveBeenCalledOnce();
      expect(networkReview).not.toHaveBeenCalled();
      expect(addNetworkRule).toHaveBeenCalledWith(
        `session-network-${scope}`,
        {
          pattern: "https://registry.npmjs.org:443",
          mode: "exact",
          decision: "allow",
        },
        scope,
      );
      expect(evaluateNetworkRules).toHaveBeenCalledTimes(4);
    },
  );

  it("keeps reviewing a command's network requests after its tool call returns", async () => {
    // Background commands outlive the execute_command call, whose abort
    // signal fires when it returns; their later requests must still pass.
    let networkCallback:
      | ((request: unknown, signal: AbortSignal) => Promise<string>)
      | undefined;
    const prepareExecution = vi.fn(async (options, routeContext) => {
      networkCallback = options.onManagedNetworkRequest;
      return {
        security: {
          auditId: "audit-network-background",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute: async () => ({
          exit_code: 0,
          output: "",
          output_captured: true,
          terminal_id: "sandbox-network-background",
          command_sent: true,
          process_launched: true,
          backgrounded: true,
          is_running: true,
          execution_mode: "sandbox_pty" as const,
        }),
        dispose: vi.fn(),
      };
    });
    let sessionActive = true;
    const toolCall = new AbortController();
    const { handleExecuteCommand } = await import("./executeCommand.js");
    await handleExecuteCommand(
      {
        command: "gh run watch 1 --repo owner/repo",
        background: true,
        sandbox_permissions: "require_managed_network",
        reason: "Watch a CI run.",
      },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(),
        evaluateNetworkRules: () => ({
          key: "https://api.github.com:443",
          decision: "allow" as const,
          matches: [],
        }),
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval: vi.fn(),
        enqueueNetworkApproval: vi.fn(),
      } as never,
      "session-network-background",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        isSessionActive: () => sessionActive,
        toolAbortSignal: toolCall.signal,
      },
    );
    toolCall.abort();
    const request = {
      requestId: "network-background-1",
      sessionId: "session-network-background",
      auditId: "audit-network-background",
      terminalId: "sandbox-network-background",
      commandId: "command-network-background",
      generation: 1,
      command: "gh run watch 1 --repo owner/repo",
      cwd: "/workspace",
      host: "api.github.com",
      protocol: "https" as const,
      port: 443,
      address: "140.82.112.6",
      family: 4 as const,
      dnsAnswers: [{ address: "140.82.112.6", family: 4 as const }],
      destinationClass: "public" as const,
    };

    expect(networkCallback).toBeDefined();
    await expect(
      networkCallback!(request, new AbortController().signal),
    ).resolves.toBe("allow-once");
    // Ending the command's own lifetime, or the session, still rejects.
    const ended = new AbortController();
    ended.abort();
    await expect(networkCallback!(request, ended.signal)).resolves.toBe(
      "reject",
    );
    sessionActive = false;
    await expect(
      networkCallback!(request, new AbortController().signal),
    ).resolves.toBe("reject");
  });

  it("rejects a forbidden managed-network destination without review or UI", async () => {
    const decision = vi.fn();
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-network-forbidden",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => {
        decision(
          await options.onManagedNetworkRequest(
            {
              requestId: "network-forbidden",
              sessionId: "session-network-forbidden",
              auditId: "audit-network-forbidden",
              terminalId: "sandbox-network-forbidden",
              commandId: "command-network-forbidden",
              generation: 1,
              command: "npm view vite version",
              cwd: "/workspace",
              reason: "Read public package metadata",
              host: "registry.npmjs.org",
              protocol: "https",
              port: 443,
              address: "104.16.24.34",
              family: 4,
              dnsAnswers: [{ address: "104.16.24.34", family: 4 }],
              destinationClass: "public",
            },
            new AbortController().signal,
          ),
        );
        return {
          exit_code: 1,
          output: "network rejected",
          output_captured: true,
          terminal_id: "sandbox-network-forbidden",
          command_sent: true,
          process_launched: true,
          execution_mode: "sandbox_pty" as const,
        };
      },
      dispose: vi.fn(),
    }));
    const commandReview = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Authorized package metadata lookup",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const networkReview = vi.fn();
    const enqueueNetworkApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      {
        command: "npm view vite version",
        sandbox_permissions: "require_managed_network",
        reason: "Read public package metadata from the npm registry.",
      },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(),
        evaluateNetworkRules: vi.fn(() => ({
          key: "https://registry.npmjs.org:443",
          decision: "forbidden",
          matches: [{ scope: "project" }],
        })),
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval: vi.fn(),
        enqueueNetworkApproval,
      } as never,
      "session-network-forbidden",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review: commandReview },
        networkApprovalReviewer: { review: networkReview },
        isSessionActive: () => true,
      },
    );

    expect(decision).toHaveBeenCalledWith("reject");
    expect(networkReview).not.toHaveBeenCalled();
    expect(enqueueNetworkApproval).not.toHaveBeenCalled();
  });

  it("rejects a late managed-network allow after tool cancellation", async () => {
    let resolveApproval!: (value: { decision: "allow-once" }) => void;
    const pendingApproval = new Promise<{ decision: "allow-once" }>(
      (resolve) => {
        resolveApproval = resolve;
      },
    );
    const controller = new AbortController();
    const decision = vi.fn();
    const enqueueNetworkApproval = vi.fn(() => ({ promise: pendingApproval }));
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "audit-network-cancelled",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => {
        decision(
          await options.onManagedNetworkRequest(
            {
              requestId: "network-cancelled",
              sessionId: "session-network-cancelled",
              auditId: "audit-network-cancelled",
              terminalId: "sandbox-network-cancelled",
              commandId: "command-network-cancelled",
              generation: 1,
              command: "npm view vite version",
              cwd: "/workspace",
              reason: "Read public package metadata",
              host: "registry.npmjs.org",
              protocol: "https",
              port: 443,
              address: "104.16.24.34",
              family: 4,
              dnsAnswers: [{ address: "104.16.24.34", family: 4 }],
              destinationClass: "public",
            },
            new AbortController().signal,
          ),
        );
        return {
          exit_code: 1,
          output: "network cancelled",
          output_captured: true,
          terminal_id: "sandbox-network-cancelled",
          command_sent: true,
          process_launched: true,
          execution_mode: "sandbox_pty" as const,
        };
      },
      dispose: vi.fn(),
    }));
    const commandReview = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Authorized package metadata lookup",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = handleExecuteCommand(
      {
        command: "npm view vite version",
        sandbox_permissions: "require_managed_network",
        reason: "Read public package metadata from the npm registry.",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: vi.fn(),
        evaluateNetworkRules: vi.fn(() => ({
          key: "https://registry.npmjs.org:443",
          decision: "prompt",
          matches: [{ scope: "project" }],
        })),
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval: vi.fn(),
        enqueueNetworkApproval,
      } as never,
      "session-network-cancelled",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review: commandReview },
        isSessionActive: () => true,
        toolAbortSignal: controller.signal,
      },
    );
    await vi.waitFor(() =>
      expect(enqueueNetworkApproval).toHaveBeenCalledOnce(),
    );
    controller.abort();
    resolveApproval({ decision: "allow-once" });
    await result;

    expect(decision).toHaveBeenCalledWith("reject");
  });

  it("keeps use_default sandbox-routed under Approve for Me", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "pwd", sandbox_permissions: "use_default" },
      { isCommandApproved: () => false } as never,
      { isCommandRecentlyApproved: () => false } as never,
      "session-default-permissions",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        requiredAuthority: "sandbox",
        permissionIntent: "default",
        approvalRequirement: "policy",
        authorityReason: "approval-policy",
      }),
    );
  });

  describe("scoped background PR reads", () => {
    const run = async (
      command: string,
      canReadBackgroundPr?: (sessionId: string, target: string) => boolean,
      extra: Record<string, unknown> = {},
      decision = "run-once",
      rules: Parameters<typeof evaluateCommandRulePolicy>[0] = {
        session: [],
        project: [],
        global: [],
      },
    ) => {
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision }),
      }));
      const result = await handleExecuteCommand(
        { command, ...extra },
        {
          evaluateCommandRules: (_id: string, value: string) =>
            evaluateCommandRulePolicy(rules, value),
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval } as never,
        "child",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandExecutionPolicy: "read-only",
          backgroundPrReadParent: (id, target) =>
            canReadBackgroundPr?.(id, target) ? "parent" : undefined,
        },
      );
      return { payload: textPayload(result), enqueueCommandApproval };
    };
    const allowed = (id: string, target: string) =>
      id === "child" && target === "org/repo#42";

    it.each(["view", "diff"])(
      "reviews the rebuilt %s command before native dispatch",
      async (action) => {
        const { payload, enqueueCommandApproval } = await run(
          `gh pr ${action} 42 --repo org/repo`,
          allowed,
        );
        expect(enqueueCommandApproval).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(String),
          expect.objectContaining({
            humanOnlyReason: expect.stringContaining("GitHub login"),
            bypassRecentApproval: true,
            skipApprovalRecording: true,
          }),
        );
        expect(payload).toMatchObject({
          approval: { by: "human" },
          security: { permissionIntent: "native-escalation" },
        });
        expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
          expect.objectContaining({
            command: `gh pr ${action} https://github.com/org/repo/pull/42`,
          }),
          expect.objectContaining({ requiredAuthority: "native-agent" }),
        );
      },
    );

    it.each(["prompt", "forbidden"] as const)(
      "honours an original %s rule even when the rebuilt URL is allowed",
      async (decision) => {
        const command = "gh pr diff 42 -R org/repo";
        const { payload, enqueueCommandApproval } = await run(
          command,
          allowed,
          {},
          "reject",
          {
            session: [
              { pattern: command, mode: "exact", decision },
              {
                pattern: "gh pr diff https://github.com/org/repo/pull/42",
                mode: "exact",
                decision: "allow",
              },
            ],
            project: [],
            global: [],
          },
        );
        expect(enqueueCommandApproval).toHaveBeenCalledTimes(
          decision === "prompt" ? 1 : 0,
        );
        expect(payload.command_sent).toBe(false);
        expect(executeCommand).not.toHaveBeenCalled();
      },
    );

    it("reviews the foreground user's request, not the delegation", async () => {
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const review = vi.fn(async () => ({
        outcome: "allow" as const,
        risk: "low" as const,
        userAuthorization: "high" as const,
        rationale: "Scoped",
        model: "test",
        status: "reviewed" as const,
      }));
      await handleExecuteCommand(
        { command: "gh pr view 42 -R org/repo", reason: "delegated reason" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {} as never,
        "child",
        undefined,
        {
          terminalProvider,
          commandExecutionPolicy: "read-only",
          getCommandApprovalPolicy: () => "approve-for-me",
          backgroundPrReadParent: () => "parent",
          commandApprovalReviewer: { review },
          getUserObjective: (id) => `objective ${id}`,
          getReviewContext: (id) => [{ role: "user", content: id }],
          getHumanInputRevision: (id) => (id === "parent" ? 42 : 7),
        },
      );
      expect(review).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "child",
          userObjective: "objective parent",
          context: [{ role: "user", content: "parent" }],
          humanInputRevision: 42,
        }),
      );
    });

    it("does not run denied or revoked reads", async () => {
      const command = "gh pr diff 42 -R org/repo";
      expect(
        (await run(command, allowed, {}, "reject")).payload.command_sent,
      ).toBe(false);
      const revoked = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      expect((await run(command, revoked)).payload.command_sent).toBe(false);
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it("keeps out-of-scope reads, execution overrides, and unrelated commands behind the static gate", async () => {
      const command = "gh pr view 42 -R org/repo";
      for (const request of [
        run(command),
        run("gh pr diff 43 -R org/repo", allowed),
        run("gh pr diff 42 -R org/other", allowed),
        run("gh api user", allowed),
        run(command, allowed, { env: { GH_HOST: "other.example" } }),
        run(command, allowed, { cwd: "." }),
        run(command, allowed, { terminal_id: "existing" }),
        run(command, allowed, {
          sandbox_permissions: "require_escalated",
          reason: "no",
        }),
      ]) {
        const { payload, enqueueCommandApproval } = await request;
        expect(payload.command_sent).toBe(false);
        expect(enqueueCommandApproval).not.toHaveBeenCalled();
      }
      expect(terminalProvider.prepareExecution).not.toHaveBeenCalled();
    });
  });

  it("rejects native escalation in read-only command mode", async () => {
    const prepareExecution = vi.fn();
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "pwd",
        sandbox_permissions: "require_escalated",
        reason: "Needs host execution.",
      },
      { isCommandApproved: () => false } as never,
      { enqueueCommandApproval } as never,
      "session-readonly-escalation",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        commandExecutionPolicy: "read-only",
      },
    );

    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      code: "readonly_policy_rejected",
      command: "pwd",
      reason:
        "Read-only command execution does not allow the sandbox_permissions parameter",
      guardian_review_available: false,
      command_sent: false,
      process_launched: false,
    });
    expect(prepareExecution).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
  });

  it("rejects local listener binding in read-only command mode", async () => {
    const prepareExecution = vi.fn();
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "npm test",
        sandbox_permissions: "with_additional_permissions",
        additional_permissions: { network: { allow_local_binding: true } },
        reason: "Start the test listener.",
      },
      { isCommandApproved: () => false } as never,
      { enqueueCommandApproval } as never,
      "session-readonly-listener",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        commandExecutionPolicy: "read-only",
      },
    );

    expect(textPayload(result)).toEqual({
      status: "rejected",
      command: "npm test",
      reason:
        "Read-only command execution cannot request local listener binding.",
      command_sent: false,
    });
    expect(prepareExecution).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
  });

  it("allows commands to run from a sibling workspace root", async () => {
    getWorkspaceRoots.mockReturnValue([
      "/workspace/project-a",
      "/workspace/project-b",
    ]);
    tryGetFirstWorkspaceRoot.mockReturnValue("/workspace/project-a");
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "touch output.txt",
        cwd: "/workspace/project-b",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-a",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      exit_code: 0,
      command_sent: true,
    });
    expect(executeCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "touch output.txt",
        cwd: "/workspace/project-b",
      }),
    );
  });

  it("forwards env map to TerminalProvider.executeCommand", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "go test ./...",
        env: { CI: "1", GOFLAGS: "-count=1" },
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-1",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).approval).toEqual({ by: "master_bypass" });
    expect(terminalProvider.executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0][0]).toMatchObject({
      command: "go test ./...",
      env: { CI: "1", GOFLAGS: "-count=1" },
    });
  });

  it("forwards terminal assignment to tracker context", async () => {
    const trackerCtx = { setTerminalId: vi.fn() };
    vi.mocked(terminalProvider.executeCommand).mockImplementationOnce(
      async (options) => {
        options.onTerminalAssigned?.("term_tracker", {
          commandId: "cmd_tracker",
        });
        return {
          exit_code: 0,
          output: "ok",
          output_captured: true,
          terminal_id: "term_tracker",
        };
      },
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "go test ./..." },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-tracker",
      trackerCtx as never,
      { terminalProvider },
    );

    expect(trackerCtx.setTerminalId).toHaveBeenCalledWith("term_tracker", {
      commandId: "cmd_tracker",
    });
  });

  it("relaxes read and output-filter guards only under Approve for Me", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");
    validateCommand.mockClear();

    await handleExecuteCommand(
      { command: "ls | head -5" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-relax",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    ).catch(() => undefined);

    expect(validateCommand).toHaveBeenCalledWith("ls | head -5", undefined, {
      relaxReadAndOutputFilterGuards: true,
    });
  });

  it("materializes inline files, substitutes temp paths, and cleans up", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "gh pr comment 1 --body-file $AL_FILE(body)",
        files: [{ name: "body", content: "hello `code`", ext: "md" }],
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-inline",
      undefined,
      { terminalProvider },
    );

    expect(validateCommand).toHaveBeenCalledWith(
      expect.stringMatching(/^gh pr comment 1 --body-file '\/.*\/body\.md'$/),
      undefined,
      { relaxReadAndOutputFilterGuards: false },
    );
    expect(executeCommand).toHaveBeenCalledTimes(1);
    const executedOptions = executeCommand.mock.calls[0][0];
    const executed = executedOptions.command as string;
    expect(executed).toMatch(/^gh pr comment 1 --body-file '\/.*\/body\.md'$/);
    expect(executedOptions.sandboxInlineFiles).toEqual([
      {
        name: "body",
        path: expect.stringMatching(/\/agentlink-cmd-[^/]+\/body\.md$/),
        bytes: Buffer.byteLength("hello `code`", "utf-8"),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
    const tempPath = executed.match(/'([^']+\/body\.md)'/)?.[1];
    expect(tempPath).toBeTruthy();
    expect(fs.existsSync(tempPath!)).toBe(false);

    const payload = textPayload(result);
    expect(payload.command_template).toBe(
      "gh pr comment 1 --body-file $AL_FILE(body)",
    );
    expect(payload.inline_files).toEqual([
      {
        name: "body",
        bytes: Buffer.byteLength("hello `code`", "utf-8"),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
  });

  it("rematerialises an inline apply retry through reviewed native route composition", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    const actual = await vi.importActual<
      typeof import("../util/gitMetadataWriterClassifier.js")
    >("../util/gitMetadataWriterClassifier.js");
    classifyPredictableGitMetadataWriter.mockImplementation(
      actual.classifyPredictableGitMetadataWriter,
    );
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
      marker: "/workspace/.git",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const command =
      "git apply --cached --check $AL_FILE(patch) && git apply --cached $AL_FILE(patch)";
    const content =
      "diff --git a/fixture.txt b/fixture.txt\n--- a/fixture.txt\n+++ b/fixture.txt\n@@ -1 +1 @@\n-old\n+distinctive approved bytes\n";
    const files = [{ name: "patch", content, ext: "diff" }];
    const manager = {
      isCommandApproved: () => false,
      findMatchingCommandRule: vi.fn(),
    } as never;
    const panel = {
      isRecentlyApproved: () => false,
      enqueueCommandApproval: vi.fn(),
    } as never;
    const first = textPayload(
      await handleExecuteCommand(
        { command, files },
        manager,
        panel,
        "session-apply-preflight-retry",
        undefined,
        { terminalProvider, getCommandApprovalPolicy: () => "approve-for-me" },
      ),
    );
    const oldPath =
      terminalProvider.prepareExecution.mock.calls[0][0].sandboxInlineFiles[0]
        .path;
    expect(first.status).toBe("retry_required");
    expect(fs.existsSync(oldPath)).toBe(false);
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    let consumedPath = "";
    const nativeExecute = vi.fn(async (options) => {
      const file = options.sandboxInlineFiles[0];
      consumedPath = file.path;
      expect(consumedPath).not.toBe(oldPath);
      expect(fs.readFileSync(consumedPath, "utf8")).toBe(content);
      expect(options.command).toContain(`'${consumedPath}'`);
      return {
        exit_code: 0,
        output: "approved patch received",
        output_captured: true,
        terminal_id: "native-apply-retry",
        command_sent: true,
        process_launched: true,
      };
    });
    const nativeProvider = {
      executeCommand: nativeExecute,
      getBackgroundState: vi.fn(),
      interruptTerminal: vi.fn(() => false),
      getRecentlyClosedTerminals: vi.fn(() => []),
      listTerminals: vi.fn(() => []),
      closeTerminals: vi.fn(() => ({ closed: 0 })),
      dispose: vi.fn(),
    };
    const router = new AgentTerminalProviderRouter({
      isEnabled: () => true,
      getHost: () => ({
        platform: "darwin",
        architecture: "arm64",
        workspaceTrusted: true,
      }),
      createNativeProvider: () => nativeProvider as never,
      createNativeAgentProvider: () => nativeProvider as never,
      createSandboxProvider: () => {
        throw new Error("reviewed retry must not create a sandbox provider");
      },
      getSandboxAvailability: () => ({ status: "runtime-unavailable" }),
    });
    const review = vi.fn(async (_request) => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale: "Approved the full command and distinctive patch",
      model: "review-model",
      status: "reviewed" as const,
    }));
    try {
      const result = await handleExecuteCommand(
        {
          command: first.command_template,
          files,
          sandbox_permissions: "require_escalated",
          reason:
            "Retry the exact approved staging request with protected metadata access.",
        },
        manager,
        panel,
        "session-apply-preflight-retry",
        undefined,
        {
          terminalProvider: router,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );
      expect(review).toHaveBeenCalledOnce();
      expect(review.mock.calls[0][0]).toMatchObject({
        command,
        inlineFiles: [{ sha256: first.inline_files[0].sha256 }],
      });
      expect(nativeExecute).toHaveBeenCalledOnce();
      expect(fs.existsSync(consumedPath)).toBe(false);
      expect(textPayload(result)).toMatchObject({
        exit_code: 0,
        security: { route: "native", permissionIntent: "native-escalation" },
        inline_files: first.inline_files,
      });
    } finally {
      router.dispose();
    }
  });

  it.each(["reject", "cancelled"] as const)(
    "does not execute an inline apply retry after human %s",
    async (decision) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((_key: string, fallback?: unknown) => fallback),
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const controller = new AbortController();
      const result = await handleExecuteCommand(
        {
          command: "git apply --cached $AL_FILE(patch)",
          files: [{ name: "patch", content: "never execute this patch" }],
          sandbox_permissions: "require_escalated",
          reason: "Request native staging for this patch.",
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval: vi.fn(() => {
            if (decision === "cancelled") controller.abort();
            return { promise: Promise.resolve({ decision: "reject" }) };
          }),
        } as never,
        "session-denied-inline-apply",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "manual",
          toolAbortSignal: controller.signal,
        },
      );
      expect(textPayload(result)).toMatchObject({
        status: decision === "reject" ? "rejected_by_user" : "cancelled",
        command_sent: false,
      });
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
      expect(
        fs.existsSync(
          terminalProvider.prepareExecution.mock.calls[0][0]
            .sandboxInlineFiles[0].path,
        ),
      ).toBe(false);
    },
  );

  it("keeps approved inline-file bytes readable through native route composition", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    let consumedPath = "";
    const nativeExecute = vi.fn(async (options) => {
      const inlineFile = options.sandboxInlineFiles?.[0];
      expect(inlineFile).toBeDefined();
      if (!inlineFile) throw new Error("expected native inline file");
      consumedPath = inlineFile.path;
      expect(options.command).toContain(`'${consumedPath}'`);
      expect(fs.readFileSync(consumedPath, "utf8")).toBe("native body\n");
      return {
        exit_code: 0,
        output: "native body received",
        output_captured: true,
        terminal_id: "native-inline-1",
        command_sent: true,
        process_launched: true,
      };
    });
    const nativeProvider = {
      executeCommand: nativeExecute,
      getBackgroundState: vi.fn(),
      interruptTerminal: vi.fn(() => false),
      getRecentlyClosedTerminals: vi.fn(() => []),
      listTerminals: vi.fn(() => []),
      closeTerminals: vi.fn(() => ({ closed: 0 })),
      dispose: vi.fn(),
    };
    const router = new AgentTerminalProviderRouter({
      isEnabled: () => true,
      getHost: () => ({
        platform: "darwin",
        architecture: "arm64",
        workspaceTrusted: true,
      }),
      createNativeProvider: () => nativeProvider as never,
      createNativeAgentProvider: () => nativeProvider as never,
      createSandboxProvider: () => {
        throw new Error("native escalation must not create a sandbox provider");
      },
      getSandboxAvailability: () => ({
        status: "runtime-unavailable",
      }),
    });
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale: "The user explicitly requested bounded native execution",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    try {
      const result = await handleExecuteCommand(
        {
          command: "gh pr create --body-file $AL_FILE(pr-body)",
          files: [{ name: "pr-body", content: "native body\n", ext: "md" }],
          sandbox_permissions: "require_escalated",
          reason: "GitHub CLI requires the reviewed native credential context.",
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: vi.fn(),
        } as never,
        { enqueueCommandApproval: vi.fn() } as never,
        "session-native-inline",
        undefined,
        {
          terminalProvider: router,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );

      expect(nativeExecute).toHaveBeenCalledOnce();
      expect(consumedPath).toMatch(/\/agentlink-cmd-[^/]+\/pr-body\.md$/);
      expect(fs.existsSync(consumedPath)).toBe(false);
      expect(textPayload(result)).toMatchObject({
        exit_code: 0,
        output: "native body received",
        security: {
          route: "native",
          requiredAuthority: "native-agent",
          permissionIntent: "native-escalation",
        },
        inline_files: [
          {
            name: "pr-body",
            bytes: Buffer.byteLength("native body\n", "utf8"),
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        ],
      });
    } finally {
      router.dispose();
    }
  });

  describe("hosts without the AgentLink terminal", () => {
    const hosts = [
      {
        platform: "win32" as const,
        remoteName: undefined,
        routeReason: "unsupported-host",
      },
      {
        // A local Linux host without node-pty or bubblewrap prerequisites.
        platform: "linux" as const,
        remoteName: undefined,
        routeReason: "unsupported-host",
      },
      {
        platform: "darwin" as const,
        remoteName: "ssh-remote",
        routeReason: "remote-host",
      },
      {
        platform: "linux" as const,
        remoteName: "wsl",
        routeReason: "remote-host",
      },
    ];

    function compatibilityRouter(
      platform: NodeJS.Platform,
      remoteName: string | undefined,
    ) {
      const vscodeExecute = vi.fn(async () => ({
        exit_code: 0,
        output: "vscode terminal ran",
        output_captured: true,
        terminal_id: "vscode-1",
        command_sent: true,
        process_launched: true,
      }));
      const vscodeProvider = {
        executeCommand: vscodeExecute,
        getBackgroundState: vi.fn(),
        interruptTerminal: vi.fn(() => false),
        getRecentlyClosedTerminals: vi.fn(() => []),
        listTerminals: vi.fn(() => []),
        closeTerminals: vi.fn(() => ({ closed: 0 })),
        dispose: vi.fn(),
      };
      const createNativeAgentProvider = vi.fn(() => {
        throw new Error("Native Agent terminal is macOS-only");
      });
      const createSandboxProvider = vi.fn(() => {
        throw new Error("Sandbox is unavailable on this host");
      });
      const router = new AgentTerminalProviderRouter({
        isEnabled: () => true,
        getHost: () => ({
          platform,
          architecture: "x64",
          remoteName,
          workspaceTrusted: true,
        }),
        createNativeProvider: () => vscodeProvider as never,
        createNativeAgentProvider,
        createSandboxProvider,
        getSandboxAvailability: vi.fn(() => {
          if (platform !== "linux" || remoteName) {
            throw new Error("Host cannot attest sandbox");
          }
          return {
            status: "runtime-unavailable" as const,
            diagnostic: { category: "linux_sandbox_prerequisites_missing" },
          };
        }),
      });
      return {
        router,
        vscodeExecute,
        createNativeAgentProvider,
        createSandboxProvider,
      };
    }

    it.each(hosts)(
      "runs manually approved commands in the VS Code terminal on $platform/$remoteName",
      async ({ platform, remoteName, routeReason }) => {
        getConfiguration.mockReturnValue({
          get: vi.fn((key: string, fallback?: unknown) =>
            key === "masterBypass" ? false : fallback,
          ),
        });
        const test = compatibilityRouter(platform, remoteName);
        const { handleExecuteCommand } = await import("./executeCommand.js");
        try {
          const result = await handleExecuteCommand(
            { command: "echo hello" },
            { isCommandApproved: () => true } as never,
            { enqueueCommandApproval: vi.fn() } as never,
            `session-compat-manual-${platform}-${remoteName ?? "local"}`,
            undefined,
            {
              terminalProvider: test.router,
              getCommandApprovalPolicy: () => "manual",
            },
          );

          expect(test.vscodeExecute).toHaveBeenCalledOnce();
          expect(test.createNativeAgentProvider).not.toHaveBeenCalled();
          expect(test.createSandboxProvider).not.toHaveBeenCalled();
          expect(textPayload(result)).toMatchObject({
            exit_code: 0,
            output: "vscode terminal ran",
            security: {
              route: "native",
              executionSurface: "vscode-compatibility",
              confinement: "native-unsandboxed",
              routeReason,
              requiredAuthority: "native-agent",
            },
          });
        } finally {
          test.router.dispose();
        }
      },
    );

    it.each(hosts)(
      "recovers Approve for Me commands through one-shot native approval on $platform/$remoteName",
      async ({ platform, remoteName, routeReason }) => {
        getConfiguration.mockReturnValue({
          get: vi.fn((key: string, fallback?: unknown) =>
            key === "masterBypass" ? false : fallback,
          ),
        });
        const test = compatibilityRouter(platform, remoteName);
        const enqueueCommandApproval = vi.fn(() => ({
          promise: Promise.resolve({ decision: "accept" }),
        }));
        const { handleExecuteCommand } = await import("./executeCommand.js");
        try {
          const result = await handleExecuteCommand(
            { command: "ls" },
            {
              isCommandApproved: () => false,
              findMatchingCommandRule: vi.fn(),
            } as never,
            {
              isRecentlyApproved: () => false,
              enqueueCommandApproval,
            } as never,
            `session-compat-afm-${platform}-${remoteName ?? "local"}`,
            undefined,
            {
              terminalProvider: test.router,
              getCommandApprovalPolicy: () => "approve-for-me",
              isSessionActive: () => true,
            },
          );

          expect(textPayload(result)).toMatchObject({
            exit_code: 0,
            output: "vscode terminal ran",
            security: {
              route: "native",
              executionSurface: "vscode-compatibility",
              routeReason,
              permissionIntent: "native-escalation",
            },
          });
          expect(enqueueCommandApproval).toHaveBeenCalledOnce();
          expect(test.vscodeExecute).toHaveBeenCalledOnce();
          expect(test.createNativeAgentProvider).not.toHaveBeenCalled();
          expect(test.createSandboxProvider).not.toHaveBeenCalled();
        } finally {
          test.router.dispose();
        }
      },
    );

    it.each(hosts)(
      "keeps explicit sandbox requests blocked on $platform/$remoteName",
      async ({ platform, remoteName }) => {
        const test = compatibilityRouter(platform, remoteName);
        const { handleExecuteCommand } = await import("./executeCommand.js");
        try {
          const result = await handleExecuteCommand(
            {
              command: "npm test",
              sandbox_permissions: "require_managed_network",
              reason: "Run isolated tests",
            },
            { isCommandApproved: () => true } as never,
            { enqueueCommandApproval: vi.fn() } as never,
            `session-compat-sandbox-${platform}-${remoteName ?? "local"}`,
            undefined,
            {
              terminalProvider: test.router,
              getCommandApprovalPolicy: () => "approve-for-me",
            },
          );

          expect(test.vscodeExecute).not.toHaveBeenCalled();
          expect(textPayload(result)).toMatchObject({
            process_launched: false,
          });
        } finally {
          test.router.dispose();
        }
      },
    );
  });

  it("opens the exact inline file from a double-quoted placeholder", async () => {
    vi.mocked(terminalProvider.executeCommand).mockImplementationOnce(
      async (options) => {
        const match = options.command.match(/--body-file (.+)$/);
        expect(match).toBeTruthy();
        const resolvedPath = match
          ? (await import("node:child_process")).execFileSync(
              "/bin/zsh",
              ["-c", `printf %s ${match[1]}`],
              { encoding: "utf8" },
            )
          : "";
        expect(resolvedPath).toBe(options.sandboxInlineFiles?.[0]?.path);
        expect(fs.readFileSync(resolvedPath, "utf8")).toBe("quoted body");
        return {
          exit_code: 0,
          output: resolvedPath,
          output_captured: true,
          terminal_id: "term_inline_quoted",
          command_sent: true,
        };
      },
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      {
        command: 'gh pr comment 1 --body-file "$AL_FILE(body)"',
        files: [{ name: "body", content: "quoted body", ext: "md" }],
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-inline-quoted",
      undefined,
      { terminalProvider },
    );

    expect(terminalProvider.executeCommand).toHaveBeenCalledOnce();
    expect(terminalProvider.executeCommand.mock.calls[0][0].command).toMatch(
      /^gh pr comment 1 --body-file ""'\/.*\/body\.md'""$/,
    );
  });

  it("defers inline-file cleanup for background commands", async () => {
    let finalizeCommand!: () => void;
    vi.mocked(terminalProvider.executeCommand).mockImplementationOnce(
      async (options) => {
        options.onCommandFinalizationDeferred?.();
        finalizeCommand = () => options.onCommandFinalized?.();
        return {
          exit_code: null,
          output: "started",
          output_captured: true,
          terminal_id: "term_inline_background",
          backgrounded: true,
          is_running: true,
        };
      },
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "cat $AL_FILE(body)",
        background: true,
        files: [{ name: "body", content: "hello" }],
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-inline-background",
      undefined,
      { terminalProvider },
    );

    const executed = vi.mocked(terminalProvider.executeCommand).mock.calls[0][0]
      .command;
    const tempPath = executed.match(/'([^']+\/body)'/)?.[1];
    expect(tempPath).toBeTruthy();
    expect(fs.existsSync(tempPath!)).toBe(true);
    expect(textPayload(result)).toMatchObject({
      backgrounded: true,
      is_running: true,
      terminal_id: "term_inline_background",
    });

    finalizeCommand();
    expect(fs.existsSync(tempPath!)).toBe(false);
    finalizeCommand();
    expect(fs.existsSync(tempPath!)).toBe(false);
  });

  it("lets an explicit Allow rule authorize inline-file payloads", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "safe";
        return fallback;
      }),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "git status --short --porcelain=v1 $AL_FILE(body)",
        files: [{ name: "body", content: "hello" }],
      },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            {
              session: [
                {
                  pattern: "git status --short --porcelain=v1 $AL_FILE(body)",
                  mode: "exact",
                  decision: "allow",
                },
              ],
              project: [],
              global: [],
            },
            command,
          ),
        isCommandApproved: () => true,
        findMatchingCommandRule: () =>
          ({
            rule: {
              pattern: "git status --short --porcelain=v1 $AL_FILE(body)",
              mode: "exact",
              decision: "allow",
            },
            scope: "session",
          }) as never,
      } as never,
      {
        isRecentlyApproved: () => true,
        enqueueCommandApproval,
      } as never,
      "session-inline-human",
      undefined,
      { terminalProvider },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result).approval).toEqual({ by: "explicit_rule" });
  });

  it.each(["success", "metal failure", "edited metal failure"])(
    "cleans up reviewed sandbox inline files (%s)",
    async (scenario) => {
      const metalFailure = scenario !== "success";
      const edited = scenario === "edited metal failure";
      const editedCommand = "xcrun metal -c edited.metal";
      const command = metalFailure
        ? "sh $AL_FILE(input)"
        : "mkdir -p tmp && cp $AL_FILE(input) tmp/approve-for-me-smoke.txt";
      const content = metalFailure
        ? "xcrun metal -c shader.metal\n"
        : "sandbox smoke\n";
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "edit", editedCommand }),
      }));
      const review = vi.fn(async (input) => {
        expect(input).toMatchObject({
          command,
          inlineFiles: [
            {
              name: "input",
              bytes: content.length,
              preview: content,
              executable: false,
              truncated: false,
            },
          ],
        });
        return {
          outcome: "allow" as const,
          risk: "medium" as const,
          userAuthorization: "high" as const,
          rationale: "Bounded workspace file creation from immutable input",
          model: "review-model",
          status: "reviewed" as const,
        };
      });
      let executedSourcePath = "";
      const prepareExecution = vi.fn(async (options) => ({
        security: {
          auditId: "audit-inline-sandbox",
          route: "sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          executionSurface: "verified-sandbox" as const,
          requiredAuthority: "sandbox" as const,
          permissionIntent: "default" as const,
          approvalRequirement: "policy" as const,
          authorityReason: "approval-policy" as const,
          approvalPolicySnapshot: "on-request" as const,
          approvalReviewerSnapshot: "auto-review" as const,
          executionPresetSnapshot: "workspace-write" as const,
          commandApprovalPolicySnapshot: "approve-for-me" as const,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 100,
        },
        execute: async () => {
          executedSourcePath = options.sandboxInlineFiles?.[0]?.path ?? "";
          expect(fs.existsSync(executedSourcePath)).toBe(true);
          expect(fs.realpathSync(executedSourcePath)).toBe(executedSourcePath);
          return {
            exit_code: metalFailure ? 1 : 0,
            output: metalFailure
              ? "cannot execute tool 'metal' due to missing Metal Toolchain"
              : "",
            output_captured: true,
            terminal_id: "sandbox-inline-1",
          };
        },
        dispose: vi.fn(),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        {
          command,
          files: [{ name: "input", content, ext: "txt" }],
        },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval,
        } as never,
        "session-inline-reviewer",
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: edited ? undefined : { review },
          isSessionActive: () => true,
        },
      );

      expect(review).toHaveBeenCalledTimes(edited ? 0 : 1);
      expect(enqueueCommandApproval).toHaveBeenCalledTimes(edited ? 1 : 0);
      expect(executedSourcePath).toMatch(/\/agentlink-cmd-[^/]+\/input\.txt$/);
      expect(fs.existsSync(executedSourcePath)).toBe(false);
      const payload = textPayload(result);
      if (!edited) {
        expect(payload.approval).toMatchObject({
          by: "model_reviewer",
          model: "review-model",
        });
      }
      if (edited) {
        expect(payload.command_modified).toBe(true);
        expect(payload.command).toBe(editedCommand);
        expect(payload.retry_guidance).toMatchObject({
          code: "sandbox_metal_toolchain_lookup",
          automatic_retry: false,
          options: [],
        });
        expect(JSON.stringify(payload.retry_guidance)).not.toContain(command);
        expect(JSON.stringify(payload.retry_guidance)).not.toContain(
          executedSourcePath,
        );
      } else if (metalFailure) {
        expect(payload.command).toContain(executedSourcePath);
        expect(payload.retry_guidance).toMatchObject({
          code: "sandbox_metal_toolchain_lookup",
          automatic_retry: false,
          options: [
            {
              action: "reviewed_native_retry",
              command,
              requires_original_files: true,
              sandbox_permissions: "require_escalated",
              reviewed_native_execution: true,
            },
          ],
        });
        expect(JSON.stringify(payload.retry_guidance)).not.toContain(
          executedSourcePath,
        );
        expect(prepareExecution).toHaveBeenCalledTimes(1);
      } else {
        expect(payload.retry_guidance).toBeUndefined();
      }
    },
  );

  it("rejects edited inline-file commands with unresolved tokens", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "cat $AL_FILE(body)",
        files: [{ name: "body", content: "hello" }],
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "edit",
            editedCommand: "cat $AL_FILE(body)",
          }),
        }),
      } as never,
      "session-inline-edited-token",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({ status: "rejected" });
  });

  it("omits duplicate terminal raw output from the model-facing result", async () => {
    executeCommand.mockResolvedValue({
      exit_code: 0,
      output: "one\ntwo\nthree",
      terminal_raw_output:
        "\u001b[31mone\u001b[0m\n\u001b[32mtwo\u001b[0m\n\u001b[33mthree\u001b[0m",
      output_captured: true,
      terminal_id: "term_1",
    });

    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      {
        command: "printf lines",
        output_tail: 2,
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-raw",
      undefined,
      { terminalProvider },
    );

    const payload = textPayload(result);
    expect(payload.output).toBe("two\nthree");
    expect(payload.terminal_raw_output).toBeUndefined();
  });

  it("prompts the agent to clean up after reaching five inactive terminals", async () => {
    terminalProvider.listTerminals.mockReturnValue([
      { id: "term_1", name: "AgentLink", busy: false },
      { id: "term_2", name: "Tests", busy: false },
      { id: "term_3", name: "Build", busy: false },
      { id: "term_4", name: "Lint", busy: false },
      { id: "term_5", name: "Scratch", busy: false },
      { id: "term_6", name: "Dev server", busy: true },
    ]);
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf done" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-terminal-cleanup",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).terminal_cleanup).toEqual({
      warning:
        "There are 5 inactive managed terminals. Close terminals you no longer need before opening more; use close_terminals with the listed terminal IDs when it is available in the current mode.",
      inactive_count: 5,
      threshold: 5,
      terminals: [
        { id: "term_1", name: "AgentLink" },
        { id: "term_2", name: "Tests" },
        { id: "term_3", name: "Build" },
        { id: "term_4", name: "Lint" },
        { id: "term_5", name: "Scratch" },
      ],
    });
  });

  it("warns once per threshold crossing and re-arms below the threshold", async () => {
    const owner = {
      scopeId: "tab-terminal-cleanup",
      displayLabel: "Cleanup",
      generation: 1,
      authoritySessionId: "session-terminal-cleanup-crossing",
    };
    const fiveInactive = [
      { id: "term_1", name: "AgentLink", busy: false, owner },
      { id: "term_2", name: "Tests", busy: false, owner },
      { id: "term_3", name: "Build", busy: false, owner },
      { id: "term_4", name: "Lint", busy: false, owner },
      { id: "term_5", name: "Scratch", busy: false, owner },
    ];
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const run = (sessionId = "session-terminal-cleanup-crossing") =>
      handleExecuteCommand(
        { command: "printf done" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        sessionId,
        undefined,
        { terminalProvider: { ...terminalProvider } },
      );

    terminalProvider.listTerminals.mockReturnValue(fiveInactive.slice(0, 4));
    expect(textPayload(await run()).terminal_cleanup).toBeUndefined();

    terminalProvider.listTerminals.mockReturnValue(fiveInactive);
    expect(textPayload(await run()).terminal_cleanup).toBeDefined();
    expect(textPayload(await run()).terminal_cleanup).toBeUndefined();
    expect(
      textPayload(await run("session-terminal-cleanup-child")).terminal_cleanup,
    ).toBeUndefined();

    terminalProvider.listTerminals.mockReturnValue([]);
    expect(textPayload(await run()).terminal_cleanup).toBeUndefined();

    terminalProvider.listTerminals.mockReturnValue(fiveInactive);
    expect(textPayload(await run()).terminal_cleanup).toBeDefined();
  });

  it("caps terminal cleanup details while preserving the inactive count", async () => {
    terminalProvider.listTerminals.mockReturnValue(
      Array.from({ length: 21 }, (_, index) => ({
        id: `term_${index + 1}`,
        name: `Terminal ${index + 1}`,
        busy: false,
      })),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf done" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-terminal-cleanup-cap",
      undefined,
      { terminalProvider },
    );

    const cleanup = textPayload(result).terminal_cleanup;
    expect(cleanup).toMatchObject({
      inactive_count: 21,
      terminals_omitted: 1,
    });
    expect(cleanup.terminals).toHaveLength(20);
  });

  it("removes stale provider cleanup data from the model-facing result", async () => {
    executeCommand.mockResolvedValue({
      exit_code: 0,
      output: "ok",
      output_captured: true,
      terminal_id: "term_1",
      command_sent: true,
      terminal_cleanup: { warning: "provider supplied" },
    } as never);
    terminalProvider.listTerminals.mockReturnValue([]);
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf done" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-terminal-cleanup-stale",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).terminal_cleanup).toBeUndefined();
  });

  it("does not prompt for cleanup below five inactive terminals", async () => {
    terminalProvider.listTerminals.mockReturnValue([
      { id: "term_1", name: "AgentLink", busy: false },
      { id: "term_2", name: "Tests", busy: false },
      { id: "term_3", name: "Build", busy: false },
      { id: "term_4", name: "Lint", busy: false },
      { id: "term_5", name: "Dev server", busy: true },
    ]);
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf done" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-terminal-cleanup-below-threshold",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).terminal_cleanup).toBeUndefined();
  });

  it("preserves command results when terminal cleanup inspection fails", async () => {
    terminalProvider.listTerminals.mockImplementation(() => {
      throw new Error("terminal provider unavailable");
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf done" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-terminal-cleanup-inspection-failure",
      undefined,
      { terminalProvider },
    );

    const payload = textPayload(result);
    expect(payload).toMatchObject({ exit_code: 0, output: "ok" });
    expect(payload.terminal_cleanup).toBeUndefined();
  });

  it("redacts immediate command output and full-output spills without exposing raw output", async () => {
    const { readFileSync, rmSync } = await import("fs");
    const { dirname } = await import("path");
    const { cleanTerminalOutput } = await import("../util/ansi.js");
    const rawOutput =
      "  header\r\nFOO_TOKEN=synthetic-command-token\r\nlast\r\n";
    executeCommand.mockImplementation(async () => ({
      exit_code: 0,
      output: cleanTerminalOutput(rawOutput),
      terminal_raw_output: rawOutput,
      output_captured: true,
      terminal_id: "term-output-safety",
      command_sent: true,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const run = (output_head?: number) =>
      handleExecuteCommand(
        { command: "printf fixture", output_head },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-output-safety",
        undefined,
        { terminalProvider },
      );
    const full = textPayload(await run());
    expect(full.output).toBe("  header\nFOO_TOKEN=[REDACTED]\nlast\n");
    expect(full.terminal_raw_output).toBeUndefined();
    const filtered = textPayload(await run(1));
    expect(filtered.output).toBe("  header\n");
    expect(filtered.output_file).toEqual(expect.any(String));
    try {
      expect(readFileSync(filtered.output_file, "utf8")).toBe(full.output);
      expect(JSON.stringify(full)).not.toContain("synthetic-command-token");
    } finally {
      rmSync(dirname(filtered.output_file), { recursive: true });
    }
  });

  it("notes an intentional output_tail without a truncation warning", async () => {
    const { rmSync } = await import("fs");
    const { dirname } = await import("path");
    const output = Array.from({ length: 31 }, (_, i) => `line ${i}`).join("\n");
    executeCommand.mockResolvedValue({
      exit_code: 2,
      output,
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "term-intentional-tail",
      command_sent: true,
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const payload = textPayload(
      await handleExecuteCommand(
        { command: "make check", output_tail: 16 },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-intentional-tail",
        undefined,
        { terminalProvider },
      ),
    );

    try {
      expect(payload).toMatchObject({
        total_lines: 31,
        lines_shown: 16,
        output_truncated: false,
        total_lines_scope: "complete",
        output_file: expect.any(String),
        output_note: expect.stringContaining("no output was lost"),
      });
      expect(payload.output_warning).toBeUndefined();
    } finally {
      if (payload.output_file) {
        rmSync(dirname(payload.output_file), { recursive: true });
      }
    }
  });

  it.each(["noise tail\n", ""])("keeps matches with tail %j", async (tail) => {
    const { StreamingOutputFilter } =
      await import("../terminal/output/StreamingOutputFilter.js");
    const streaming = new StreamingOutputFilter({
      output_grep: "^0x2148A4F",
      output_head: 400,
    });
    streaming.append("0x2148A4F4C ldr\n0x2148A4F50 ret\nnoise\n");
    executeCommand.mockResolvedValue({
      exit_code: null,
      output: tail,
      output_captured: true,
      output_complete: false,
      output_finalized: false,
      output_total_bytes: 133 * 1024 * 1024,
      output_retained_bytes: 1024 * 1024,
      output_dropped_bytes: 132 * 1024 * 1024,
      terminal_id: "term-streamed",
      command_id: "command-streamed",
      is_running: true,
      timed_out: true,
      command_sent: true,
    });
    const getRetainedOutput = vi.fn(() => ({
      output: tail,
      complete: false,
      finalized: false,
      total_bytes: 133 * 1024 * 1024,
      retained_bytes: 1024 * 1024,
      dropped_bytes: 132 * 1024 * 1024,
      streamed_filter: streaming.snapshot(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const payload = textPayload(
      await handleExecuteCommand(
        {
          command: "xcrun dyld_info -disassemble /tmp/fixture",
          timeout: 30,
          output_grep: "^0x2148A4F",
          output_head: 400,
        },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-streamed-filter",
        undefined,
        { terminalProvider: { ...terminalProvider, getRetainedOutput } },
      ),
    );

    // The terminal receives the normalized filter so it can stream matches.
    expect(executeCommand.mock.calls[0]?.[0]).toMatchObject({
      outputFilter: { output_grep: "^0x2148A4F", output_head: 400 },
    });
    expect(getRetainedOutput).toHaveBeenCalledWith({
      owner: undefined,
      terminalId: "term-streamed",
      commandId: "command-streamed",
    });
    expect(payload).toMatchObject({
      output: "0x2148A4F4C ldr\n0x2148A4F50 ret\n",
      lines_shown: 2,
      total_lines_scope: "observed",
      output_filter_source: "streamed",
      output_warning: expect.stringContaining(
        "132.0 MiB of raw output was not retained",
      ),
    });
    expect(payload.output_file).toBeUndefined();
    expect(payload.streamed_filter).toBeUndefined();
  });

  it("reports line counts as retained while output is not finalized", async () => {
    executeCommand.mockResolvedValue({
      exit_code: null,
      output: "one\ntwo",
      output_captured: true,
      terminal_id: "term-running-lines",
      command_id: "original-command",
      is_running: true,
      backgrounded: true,
    });
    const getRetainedOutput = vi.fn(() => ({
      output: "one\ntwo",
      complete: true,
      finalized: false,
      total_bytes: 7,
      retained_bytes: 7,
      dropped_bytes: 0,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "printf lines" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-running-lines",
      undefined,
      { terminalProvider: { ...terminalProvider, getRetainedOutput } },
    );

    expect(textPayload(result)).toMatchObject({
      total_lines: 2,
      lines_shown: 2,
      total_lines_scope: "retained",
      output_complete: true,
      output_finalized: false,
      output_warning: expect.stringContaining("retained output so far"),
    });
    expect(getRetainedOutput).toHaveBeenCalledWith({
      owner: undefined,
      terminalId: "term-running-lines",
      commandId: "original-command",
    });
  });

  it("rejects malformed shell commands before masterBypass and force handling", async () => {
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const command = `echo "unterminated && rm -rf tmp`;
    const result = await handleExecuteCommand(
      {
        command,
        force: true,
        force_reason: "malformed shell should not be force-bypassable",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true, enqueueCommandApproval } as never,
      "session-malformed",
      undefined,
      { terminalProvider },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(validateCommand).not.toHaveBeenCalled();
    expect(validateInteractiveCommand).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      command,
      reason: expect.stringContaining("malformed shell syntax"),
      command_sent: false,
    });
  });

  it("rejects malformed inline-file commands before materialization", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: `cat "$AL_FILE(body)`,
        files: [{ name: "body", content: "hello" }],
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-malformed-inline",
      undefined,
      { terminalProvider },
    );

    expect(validateCommand).not.toHaveBeenCalled();
    expect(validateInteractiveCommand).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();

    const payload = textPayload(result);
    expect(payload).toMatchObject({
      status: "rejected",
      command: `cat "$AL_FILE(body)`,
      reason: expect.stringContaining("balanced shell quotes"),
      command_sent: false,
    });
    expect(payload.command_template).toBeUndefined();
  });

  it("rejects single-quote dangling escapes before command execution", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const command = "echo 'trailing\\";
    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-malformed-single-quote",
      undefined,
      { terminalProvider },
    );

    expect(validateCommand).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      command,
      reason: expect.stringContaining("malformed shell syntax"),
    });
  });

  it("does not reject opaque but well-formed shell syntax as malformed", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const command = "npm test & echo done";
    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-opaque-shell",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ command });
    expect(textPayload(result).command).toBeUndefined();
  });

  it("does not reject closed quotes and escaped operators as malformed", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const command = String.raw`echo "a && b" && echo left \; right`;
    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-valid-quoted-escapes",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ command });
    expect(textPayload(result).command).toBeUndefined();
  });

  it("treats quoted heredoc bodies as opaque during malformed-syntax validation", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const command = [
      "python - <<'PY'",
      `text = "it's safe"`,
      "```markdown",
      String.raw`assert re.match(r"['\\\"]", text)`,
      "PY",
    ].join("\n");

    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-valid-heredoc",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ command });
    expect(textPayload(result).reason).toBeUndefined();
  });

  it("names a missing heredoc terminator in malformed-syntax rejection", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const command = "python - <<'PY'\nprint('unterminated')";

    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-invalid-heredoc",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      command,
      reason: expect.stringContaining('missing heredoc terminator "PY"'),
      command_sent: false,
    });
  });

  it.each([
    {
      name: "single-quoted multi-line python -c with a bit shift",
      command: [
        "python3 -c 'import sys",
        "a = 0x12345678",
        "imm=((a>>5&0x7ffff)<<2)|(a>>29&3)",
        "print(imm)'",
      ].join("\n"),
    },
    {
      name: "double-quoted multi-line argument containing <<",
      command: 'node -e "const x = 1\nconsole.log(x << 2)"',
    },
    {
      name: "escaped << outside quotes",
      command: "echo a \\<<b",
    },
  ])("does not treat << as a heredoc for a $name", async ({ command }) => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-quoted-shift",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).reason).toBeUndefined();
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0][0]).toMatchObject({ command });
  });

  it.each([
    { command: "cat <<EOF\nbody", delimiter: "EOF" },
    { command: "cat <<-EOF\n\tbody", delimiter: "EOF" },
    { command: 'cat <<"END"\nbody', delimiter: "END" },
    {
      // A closed multi-line quoted argument must not hide a later heredoc.
      command: "echo 'a\nb' && cat <<EOF\nbody",
      delimiter: "EOF",
    },
  ])(
    "still rejects an unterminated heredoc in $command",
    async ({ command, delimiter }) => {
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-unterminated-heredoc",
        undefined,
        { terminalProvider },
      );

      expect(executeCommand).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "rejected",
        reason: expect.stringContaining(
          `missing heredoc terminator ${JSON.stringify(delimiter)}`,
        ),
        command_sent: false,
      });
    },
  );

  it("rejects protected memory writes before masterBypass and force handling", async () => {
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "echo remember >> AGENTS.md",
        force: true,
        force_reason: "test should still reject protected memory writes",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-protected",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");

    const payload = JSON.parse(textItem.text);
    expect(payload.status).toBe("rejected");
    expect(payload.reason).toContain("protected instructions or memory");
    expect(payload.reason).toContain("force=true cannot bypass");
    expect(payload.command_sent).toBe(false);
  });

  it("reports pipe-validator rejection before terminal dispatch", async () => {
    validateCommand.mockReturnValueOnce({
      type: "pipe",
      message: "Use output_grep instead",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test | grep failed" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-pipe-rejected",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      reason: "Use output_grep instead",
      command_sent: false,
    });
  });

  it("reports interactive-validator rejection before terminal dispatch", async () => {
    validateInteractiveCommand.mockReturnValueOnce({
      message: "Command rejected: interactive shell",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "bash" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-interactive-rejected",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      reason: "Command rejected: interactive shell",
      command_sent: false,
    });
  });

  it.each([
    "npm test",
    "npm run lint",
    "npm run build",
    "go test ./...",
    "cargo check",
    "dotnet build",
  ])(
    "auto-approves recognized project verification in the verified sandbox: %s",
    async (command) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn();
      const review = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        `session-sandbox-verification-${command}`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
        },
      );

      expect(review).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(executeCommand).toHaveBeenCalledOnce();
      expect(textPayload(result)).toMatchObject({
        approval: { by: "sandbox_verification" },
        security: {
          route: "sandbox",
          confinement: "verified-baseline",
          permissionIntent: "default",
        },
      });
    },
  );

  it.each([
    ["unknown package script", { command: "npm run custom" }],
    [
      "trusted-looking custom package script",
      { command: "npm run test:reset" },
    ],
    ["package install", { command: "npm install package" }],
    [
      "verification with environment override",
      { command: "npm test", env: { CI: "1" } },
    ],
    [
      "verification with workspace redirection",
      { command: "npm test > src/test-output.txt" },
    ],
  ])(
    "does not use sandbox-verification approval for %s",
    async (_label, params) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "run-once" }),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        params,
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        `session-not-sandbox-verification-${_label}`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );

      expect(enqueueCommandApproval).toHaveBeenCalledOnce();
      expect(textPayload(result).approval).toEqual({ by: "human" });
    },
  );

  it("rejects verification outside a workspace cwd before approval", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const prepareExecution = vi.fn(async (options, routeContext) => ({
      security: {
        auditId: "outside-workspace-verification",
        route: "sandbox" as const,
        executionSurface: "verified-sandbox" as const,
        confinement: "verified-baseline" as const,
        routeReason: "verified-local-macos" as const,
        ...routeContext,
        executionPolicy: "sandbox-baseline-v2" as const,
        preparedAt: 100,
      },
      execute: async () => terminalProvider.executeCommand(options),
      dispose: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test", cwd: "/outside/project" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-outside-workspace-verification",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(prepareExecution).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      retry_guidance: { code: "sandbox_cwd_outside_workspace" },
      command_sent: false,
      process_launched: false,
    });
  });

  it("preserves an explicit prompt rule for a recognized verification command", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const rules = {
      session: [
        {
          pattern: "npm test",
          mode: "exact" as const,
          decision: "prompt" as const,
        },
      ],
      project: [],
      global: [],
    };
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "The command is safe, but the prompt rule requires a human.",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isCommandRecentlyApproved: () => true,
        enqueueCommandApproval,
      } as never,
      "session-verification-prompt-rule",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(textPayload(result).approval).toEqual({ by: "human" });
  });

  it("auto-approves safe commands when the safe threshold is enabled", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "safe";
        return fallback;
      }),
    });
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git status --short" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-tier-safe",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "safe",
      },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledTimes(1);
    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");
    const payload = JSON.parse(textItem.text);
    expect(payload.approval).toEqual({
      by: "tier",
      tier: "safe",
      threshold: "safe",
    });
    expect(payload.auto_approved).toEqual({
      by: "tier",
      tier: "safe",
      threshold: "safe",
    });
  });

  it("auto-approves workspace-local strings inspection under approve-for-me", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn(async () => {
      throw new Error("guardrail should skip reviewer");
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "strings -a fixtures/app.bin" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-strings-inspection",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
      },
    );

    expect(review).not.toHaveBeenCalled();
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(textPayload(result)).toMatchObject({
      approval: {
        by: "tier",
        tier: "safe",
        threshold: "safe",
      },
    });
  });

  it("prompts sensitive commands when only the safe threshold is enabled", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "safe";
        return fallback;
      }),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "mkdir generated" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-tier-prompt-sensitive",
      undefined,
      { terminalProvider },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "environment override",
      { command: "npm test", env: { NODE_OPTIONS: "--trace-warnings" } },
    ],
    [
      "force request",
      {
        command: "npm test",
        force: true,
        force_reason: "Validator false positive.",
      },
    ],
  ])("bypasses panel recent approval for %s", async (_label, params) => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      params,
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isCommandRecentlyApproved: vi.fn(() => true),
        enqueueCommandApproval,
      } as never,
      `session-panel-cache-${_label}`,
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      expect.any(String),
      "npm test",
      expect.objectContaining({ bypassRecentApproval: true }),
    );
  });

  it("records human approval when the user accepts a prompted command", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "safe";
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "mkdir generated" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({ decision: "accept" }),
        }),
      } as never,
      "session-human",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).approval).toEqual({ by: "human" });
  });

  it("records explicit rule approval", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "go test ./..." },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(
            {
              session: [
                {
                  pattern: "go test",
                  mode: "prefix",
                  decision: "allow",
                },
              ],
              project: [],
              global: [],
            },
            command,
          ),
        isCommandApproved: () => true,
        findMatchingCommandRule: () => ({
          rule: { pattern: "go test", mode: "prefix", decision: "allow" },
          scope: "session",
        }),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: vi.fn(),
      } as never,
      "session-rule",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).approval).toEqual({ by: "explicit_rule" });
  });

  it("records an attributed recent approval returned by the panel", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "go test ./..." },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        enqueueCommandApproval: vi.fn(() => ({
          promise: Promise.resolve({
            decision: "run-once",
            recentApproval: true,
          }),
        })),
      } as never,
      "session-recent",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).approval).toEqual({ by: "recent_approval" });
  });

  it("auto-approves sensitive commands when the sensitive threshold is enabled", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "sensitive";
        return fallback;
      }),
    });
    const enqueueCommandApproval = vi.fn();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "mkdir generated" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-tier-sensitive",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "sensitive",
      },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");
    const payload = JSON.parse(textItem.text);
    expect(payload.approval).toEqual({
      by: "tier",
      tier: "sensitive",
      threshold: "sensitive",
    });
    expect(payload.auto_approved).toEqual({
      by: "tier",
      tier: "sensitive",
      threshold: "sensitive",
    });
  });

  it("uses the reviewer for eligible sensitive commands under approve-for-me", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale: "Bounded workspace directory creation",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "git fetch --depth=1 origin",
        reason: "Fetch the latest remote refs",
      },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-review",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
        getUserObjective: () => "Generate project output",
      },
    );

    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-review",
        command: "git fetch --depth=1 origin",
        reason: "Fetch the latest remote refs",
        userObjective: "Generate project output",
      }),
    );
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      approval: {
        by: "model_reviewer",
        model: "review-model",
        tier: "sensitive",
        outcome: "allow",
        risk: "medium",
        user_authorization: "high",
        rationale: "Bounded workspace directory creation",
      },
    });
    expect(textPayload(result).auto_approved).toBeUndefined();
  });

  describe("human input received during automatic review", () => {
    const allowReview = () => ({
      outcome: "allow" as const,
      risk: "medium" as const,
      userAuthorization: "high" as const,
      rationale: "Requested fetch",
      model: "review-model",
      status: "reviewed" as const,
    });
    const run = async (
      providers: Record<string, unknown>,
      enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "reject" }),
      })),
      command = "git fetch --depth=1 origin",
      terminalOptions: { terminal_name?: string; terminal_id?: string } = {},
    ) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const { handleExecuteCommand } = await import("./executeCommand.js");
      return handleExecuteCommand(
        { command, ...terminalOptions },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        "session-human-input",
        { toolCallId: "tool-call-1", setTerminalId: () => {} },
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          isSessionActive: () => true,
          ...providers,
        },
      );
    };

    it("re-reviews against the newer context and links the review to the tool call", async () => {
      let revision = 4;
      const contexts: string[] = [];
      const review = vi.fn(async () => {
        if (review.mock.calls.length === 1) revision += 1;
        return allowReview();
      });
      const result = await run({
        commandApprovalReviewer: { review },
        getHumanInputRevision: () => revision,
        getReviewContext: () => {
          contexts.push(`revision-${revision}`);
          return [];
        },
      });

      expect(review).toHaveBeenCalledTimes(2);
      expect(contexts).toEqual(["revision-4", "revision-5"]);
      expect(review.mock.calls[1]).toEqual([
        expect.objectContaining({
          humanInputRevision: 5,
          toolCallId: "tool-call-1",
          reviewId: expect.any(String),
        }),
      ]);
      const payload = textPayload(result);
      expect(payload.approval).toMatchObject({
        by: "model_reviewer",
        review_id: (
          review.mock.calls[1] as unknown as [{ reviewId: string }]
        )[0].reviewId,
      });
      expect(executeCommand).toHaveBeenCalledTimes(1);
    });

    const publicationHarness = async () => {
      const { createReviewPublicationHost } =
        await import("../approvals/reviewPublicationPolicy.js");
      const state = {
        builtinReview: true,
        foreground: true,
        humanInputRevision: 17,
        queuedHumanInputs: [] as string[],
        humanDecisions: {
          incomplete: false,
          entries: [
            {
              kind: "instruction" as const,
              sequence: 1,
              recordedAt: 1,
              inputId: "review-intent-17",
              text: "Review GitHub pull request https://github.com/owner/repo/pull/42. Compare against its base and report actionable findings.",
            },
          ],
        },
      };
      const host = createReviewPublicationHost({
        getSessionSnapshot: () => state,
      });
      const command =
        "gh api repos/owner/repo/pulls/42/comments/9/replies -f body='Review findings'";
      const observe = (read = "gh api repos/owner/repo/pulls/42") =>
        host.observe({
          sessionId: "session-human-input",
          command: read,
          cwd: "/workspace",
          workspaceRoots: ["/workspace"],
          humanInputRevision: state.humanInputRevision,
          result: {
            exit_code: 0,
            output_complete: true,
            output_finalized: true,
            output: JSON.stringify({
              number: 42,
              html_url: "https://github.com/owner/repo/pull/42",
            }),
          },
        });
      return { host, state, command, observe };
    };

    it("repairs a combined initial read through an explicit standalone prerequisite without launching publication", async () => {
      const { host, state, command } = await publicationHarness();
      const review = vi.fn(async (_input: unknown) => allowReview());
      const enqueue = vi.fn();
      const providers = {
        commandApprovalReviewer: { review },
        reviewPublicationHost: host,
        getHumanInputRevision: () => state.humanInputRevision,
      };
      const readResult = {
        exit_code: 0,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        command_sent: true,
        terminal_id: "term_1",
        output: JSON.stringify({
          number: 42,
          url: "https://github.com/owner/repo/pull/42",
          headRefOid: "abc",
        }),
      };
      executeCommand.mockResolvedValueOnce(readResult);
      await run(
        providers,
        enqueue,
        "git status --short && gh pr view 42 --repo owner/repo --json number,url,headRefOid",
      );
      const prerequisite = textPayload(await run(providers, enqueue, command));
      expect(prerequisite).toMatchObject({
        status: "prerequisite_required",
        error_code: "review_publication_evidence_required",
        command_sent: false,
        process_launched: false,
        review_publication: {
          status: "unavailable",
          reason: "pr_observation_missing",
        },
        prerequisite: {
          tool: "execute_command",
          input: {
            command: expect.stringContaining("--json number,url,headRefOid"),
            cwd: "/workspace",
          },
        },
      });
      expect(executeCommand).toHaveBeenCalledTimes(1);
      expect(enqueue).not.toHaveBeenCalled();
      const reviewCount = review.mock.calls.length;
      executeCommand.mockResolvedValueOnce(readResult);
      await run(providers, enqueue, prerequisite.prerequisite.input.command);
      state.humanInputRevision += 1;
      state.humanDecisions.entries.push({
        kind: "instruction",
        sequence: 2,
        recordedAt: 2,
        inputId: "continue-review",
        text: "Continue",
      });
      const published = textPayload(await run(providers, enqueue, command));
      expect(published.review_publication).toEqual({ status: "verified" });
      expect(review.mock.calls.at(-1)?.[0]).toMatchObject({
        command,
        humanInputRevision: 18,
        reviewPublicationContext: {
          sourceInputIds: expect.arrayContaining(["review-intent-17"]),
          target: { host: "github.com", repository: "owner/repo", pr: 42 },
        },
      });
      expect(review.mock.calls.length).toBeGreaterThan(reviewCount);
      expect(executeCommand).toHaveBeenCalledTimes(3);
      expect(enqueue).not.toHaveBeenCalled();
    });

    it("offers missing PR evidence only once, then preserves ordinary Guardian and human refusal", async () => {
      const { host, state, command } = await publicationHarness();
      const review = vi.fn(async () => ({
        ...allowReview(),
        outcome: "deny" as const,
      }));
      const enqueue = vi.fn(() => ({
        promise: Promise.resolve({ decision: "reject" }),
      }));
      const providers = {
        commandApprovalReviewer: { review },
        reviewPublicationHost: host,
        getHumanInputRevision: () => state.humanInputRevision,
      };
      expect(textPayload(await run(providers, enqueue, command)).status).toBe(
        "prerequisite_required",
      );
      expect(review).not.toHaveBeenCalled();
      const refused = textPayload(await run(providers, enqueue, command));
      expect(refused).toMatchObject({
        status: "rejected_by_user",
        review_publication: {
          status: "unavailable",
          reason: "pr_observation_missing",
        },
      });
      expect(review).toHaveBeenCalledOnce();
      expect(enqueue).toHaveBeenCalledOnce();
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it("does not issue evidence prerequisites for retained denials or manual approval", async () => {
      for (const manual of [false, true]) {
        const { host, state, command } = await publicationHarness();
        const assess = vi.spyOn(host, "assess");
        const review = vi.fn(async () => ({
          ...allowReview(),
          outcome: "deny" as const,
        }));
        const enqueue = vi.fn(() => ({
          promise: Promise.resolve({ decision: "reject" }),
        }));
        const refused = textPayload(
          await run(
            {
              commandApprovalReviewer: { review },
              reviewPublicationHost: host,
              getHumanInputRevision: () => state.humanInputRevision,
              getCommandApprovalPolicy: () =>
                manual ? "manual" : "approve-for-me",
              retainedCommandReviewDenials: {
                has: () => true,
                retain: vi.fn(),
                clear: vi.fn(),
              },
            },
            enqueue,
            command,
          ),
        );
        expect(refused.status).toBe("rejected_by_user");
        expect(enqueue).toHaveBeenCalledOnce();
        if (manual) expect(assess).not.toHaveBeenCalled();
        else
          expect(assess).toHaveBeenCalledWith(
            expect.objectContaining({ allowPrerequisite: false }),
          );
      }
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it("rechecks a later refusal during a verified PR review and never dispatches the publication", async () => {
      const { host, state, command, observe } = await publicationHarness();
      observe();
      const review = vi.fn(
        async (input: { reviewPublicationContext?: unknown }) => {
          if (review.mock.calls.length === 1) {
            expect(input.reviewPublicationContext).toBeDefined();
            state.humanInputRevision += 1;
            state.humanDecisions.entries.push({
              kind: "instruction",
              sequence: 2,
              recordedAt: 2,
              inputId: "no-publishing",
              text: "Do not publish anything, report only.",
            });
            return allowReview();
          }
          expect(input.reviewPublicationContext).toBeUndefined();
          return { ...allowReview(), outcome: "deny" as const };
        },
      );
      const enqueue = vi.fn(() => ({
        promise: Promise.resolve({ decision: "reject" }),
      }));
      const result = textPayload(
        await run(
          {
            commandApprovalReviewer: { review },
            reviewPublicationHost: host,
            getHumanInputRevision: () => state.humanInputRevision,
          },
          enqueue,
          command,
        ),
      );
      expect(result.status).toBe("rejected_by_user");
      expect(review).toHaveBeenCalledTimes(2);
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it("carries one host-bound publication snapshot through the real command and shadow composition", async () => {
      const { createReviewPublicationHost } =
        await import("../approvals/reviewPublicationPolicy.js");
      const { createShadowingCommandApprovalReviewer } =
        await import("../approvals/typeSafeGuardianShadow.js");
      const command =
        "gh api repos/owner/repo/issues/42/comments -f body='Review findings'";
      const host = createReviewPublicationHost({
        getSessionSnapshot: () => ({
          builtinReview: true,
          foreground: true,
          humanInputRevision: 17,
          queuedHumanInputs: [],
          humanDecisions: {
            incomplete: false,
            entries: [
              {
                kind: "instruction",
                sequence: 1,
                recordedAt: 1,
                inputId: "review-intent-17",
                text: "review https://github.com/owner/repo/pull/42",
              },
            ],
          },
        }),
      });
      host.observe({
        sessionId: "session-human-input",
        command: "gh api repos/owner/repo/pulls/42",
        cwd: "/workspace",
        workspaceRoots: ["/workspace"],
        humanInputRevision: 17,
        result: {
          exit_code: 0,
          output_complete: true,
          output_finalized: true,
          output: JSON.stringify({
            number: 42,
            html_url: "https://github.com/owner/repo/pull/42",
          }),
        },
      });
      const primary = vi.fn(async () => allowReview());
      const shadow = vi.fn(async () => ({
        status: "completed" as const,
        outcome: "deny" as const,
      }));
      const record = vi.fn();
      const reviewer = createShadowingCommandApprovalReviewer({
        primary: { review: primary },
        shadow: { review: shadow },
        record,
      });
      const contextSnapshot = {
        context: [
          {
            role: "user" as const,
            directUserInstruction: true,
            content: "review https://github.com/owner/repo/pull/42",
          },
        ],
        metadata: {
          sourceInputIds: ["distinctive-source-17"],
          humanAuthority: {
            state: "complete" as const,
            reasons: [],
            sourceCount: 1,
            includedCount: 1,
            omittedCount: 0,
          },
        },
        extendedHumanAuthority: {
          context: [
            {
              role: "tool" as const,
              humanDecisionEvidence: true,
              content: '{"humanAnswer":"distinctive-extended-answer"}',
            },
          ],
          humanAuthority: {
            state: "complete" as const,
            reasons: [],
            sourceCount: 1,
            includedCount: 1,
            omittedCount: 0,
          },
        },
      };
      const enqueueCommandApproval = vi.fn();
      const result = await run(
        {
          commandApprovalReviewer: reviewer,
          getHumanInputRevision: () => 17,
          getReviewContextWithMetadata: () => contextSnapshot,
          reviewPublicationHost: host,
        },
        enqueueCommandApproval,
        command,
      );
      await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
      for (const consumer of [primary, shadow]) {
        expect(consumer).toHaveBeenCalledWith(
          expect.objectContaining({
            command,
            humanInputRevision: 17,
            reviewPublicationContext: expect.objectContaining({
              kind: "comment",
              sourceInputIds: ["review-intent-17"],
              target: { host: "github.com", repository: "owner/repo", pr: 42 },
            }),
            evidenceMetadata: expect.objectContaining({
              sourceInputIds: ["distinctive-source-17"],
            }),
          }),
        );
      }
      expect(shadow).toHaveBeenCalledWith(
        expect.objectContaining({
          extendedHumanAuthority: contextSnapshot.extendedHumanAuthority,
        }),
      );
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result).approval).toMatchObject({
        by: "model_reviewer",
        outcome: "allow",
      });
      expect(executeCommand).toHaveBeenCalledOnce();
    });

    it("forwards opaque named-terminal state only to the publication evidence host", async () => {
      const prepare = vi.fn(() => undefined);
      const assess = vi.fn(() => ({ status: "not_applicable" as const }));
      const observe = vi.fn();
      const review = vi.fn(async (_input: unknown) => allowReview());
      await run(
        {
          commandApprovalReviewer: { review },
          getHumanInputRevision: () => 17,
          reviewPublicationHost: {
            prepare,
            assess,
            observe,
            isCurrent: () => false,
          },
        },
        vi.fn(),
        "gh pr review 42 --repo owner/repo --approve",
        { terminal_name: "Review terminal" },
      );
      expect(assess).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentOpaque: true,
          humanInputRevision: 17,
        }),
      );
      expect(review.mock.calls[0]![0]).not.toHaveProperty(
        "reviewPublicationContext",
      );
      expect(observe).toHaveBeenCalledWith(
        expect.objectContaining({ environmentOpaque: true }),
      );
    });

    it("requires direct approval when input keeps arriving during review", async () => {
      let revision = 0;
      const review = vi.fn(async () => {
        revision += 1;
        return allowReview();
      });
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "reject" }),
      }));
      const result = await run(
        {
          commandApprovalReviewer: { review },
          getHumanInputRevision: () => revision,
        },
        enqueueCommandApproval,
      );

      expect(review).toHaveBeenCalledTimes(2);
      expect(enqueueCommandApproval).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          humanOnlyReason: expect.stringContaining("arrived while"),
        }),
      );
      expect(textPayload(result)).toMatchObject({
        status: "rejected_by_user",
        prior_review: { status: "stale", outcome: "allow" },
      });
      expect(textPayload(result).prior_review).not.toHaveProperty("risk");
      expect(textPayload(result).prior_review).not.toHaveProperty("rationale");
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it("revokes dispatch when input arrives after approval but before the command is sent", async () => {
      let revision = 2;
      executeCommand.mockImplementationOnce(
        async (options: { assertDispatchAllowed?: () => void }) => {
          // Simulates input queued while waiting for terminal admission.
          revision += 1;
          options.assertDispatchAllowed?.();
          throw new Error("dispatch guard did not run");
        },
      );
      const result = await run({
        commandApprovalReviewer: { review: vi.fn(async () => allowReview()) },
        getHumanInputRevision: () => revision,
      });

      expect(textPayload(result)).toMatchObject({
        status: "authorization_stale",
        command_sent: false,
        process_launched: false,
        retry_safe: true,
      });
    });

    it("does not revoke a human-approved command for later input", async () => {
      let revision = 0;
      executeCommand.mockImplementationOnce(
        async (options: { assertDispatchAllowed?: () => void }) => {
          revision += 1;
          options.assertDispatchAllowed?.();
          return {
            exit_code: 0,
            output: "",
            output_captured: true,
            terminal_id: "t1",
            command_sent: true,
          };
        },
      );
      const result = await run(
        {
          commandApprovalReviewer: {
            review: vi.fn(async () => ({
              ...allowReview(),
              outcome: "deny" as const,
            })),
          },
          getHumanInputRevision: () => revision,
        },
        vi.fn(() => ({ promise: Promise.resolve({ decision: "accept" }) })),
      );

      expect(textPayload(result).status).not.toBe("authorization_stale");
      expect(textPayload(result).approval).toMatchObject({ by: "human" });
    });
  });

  it.each([
    { status: "reviewed", rationale: "Intent is ambiguous" },
    {
      status: "reviewed",
      rationale: "Intent is ambiguous",
      editedCommand: "git fetch --depth=2 origin",
    },
    { status: "reviewed", rationale: "Bounded decision summary. ".repeat(40) },
    { status: "invalid", rationale: "unsafe provider response body" },
    { status: "unavailable", rationale: "unsafe provider failure body" },
  ] as const)(
    "retains only a bounded validated prior-review summary after human override ($status)",
    async (scenario) => {
      const { status, rationale } = scenario;
      const editedCommand =
        "editedCommand" in scenario ? scenario.editedCommand : undefined;
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({
          decision: "accept",
          ...(editedCommand ? { editedCommand } : {}),
        }),
      }));
      const review = vi.fn(async () => ({
        outcome: "deny" as const,
        risk: "high" as const,
        userAuthorization: "unknown" as const,
        rationale,
        model: "review-model",
        status,
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "git fetch --depth=1 origin" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        "session-review-escalate",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: { review },
          isSessionActive: () => true,
        },
      );

      expect(review).toHaveBeenCalledTimes(1);
      expect(enqueueCommandApproval).toHaveBeenCalledTimes(1);
      expect(enqueueCommandApproval).toHaveBeenCalledWith(
        "git fetch --depth=1 origin",
        "git fetch --depth=1 origin",
        expect.objectContaining({
          commandReview: expect.objectContaining({
            outcome: "deny",
            risk: "high",
            userAuthorization: "unknown",
            rationale: rationale.slice(0, 500),
          }),
        }),
      );
      // The human override is recorded beside, never in place of, the denial.
      expect(textPayload(result).approval).toEqual({
        by: editedCommand ? "human_edited" : "human",
        prior_review: {
          review_id: expect.any(String),
          status,
          outcome: "deny",
          model: "review-model",
          ...(status === "reviewed"
            ? { risk: "high", rationale: rationale.slice(0, 500) }
            : {}),
        },
      });
      expect(textPayload(result).approval.prior_review.review_id).toBe(
        (review.mock.calls[0] as unknown as [{ reviewId: string }])[0].reviewId,
      );
    },
  );

  it("hands the circuit-tripping Guardian denial to the human card with its evidence", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Deletion scope is not confirmed",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const providers = {
      terminalProvider,
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandApprovalReviewer: { review },
      commandReviewTurnCircuit: createCommandReviewTurnCircuit(),
      retainedCommandReviewDenials: createRetainedCommandReviewDenials(),
      isSessionActive: () => true,
    };
    const approvalManager = {
      isCommandApproved: () => false,
      findMatchingCommandRule: () => undefined,
    } as never;
    const { handleExecuteCommand } = await import("./executeCommand.js");

    for (const command of ["rm -rf one", "rm -rf two"]) {
      await handleExecuteCommand(
        { command },
        approvalManager,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        "session-review-circuit",
        undefined,
        providers,
      );
    }
    const result = await handleExecuteCommand(
      { command: "rm -rf three" },
      approvalManager,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-circuit",
      undefined,
      providers,
    );
    await handleExecuteCommand(
      { command: "rm -rf four" },
      approvalManager,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-circuit",
      undefined,
      providers,
    );

    expect(review).toHaveBeenCalledTimes(3);
    expect(enqueueCommandApproval).toHaveBeenNthCalledWith(
      3,
      "rm -rf three",
      "rm -rf three",
      expect.objectContaining({
        commandReview: expect.objectContaining({
          outcome: "deny",
          rationale: "Deletion scope is not confirmed",
        }),
        humanOnlyReason:
          "Automatic command review stopped after repeated denials in this turn. Your direct approval is required.",
        bypassRecentApproval: true,
      }),
    );
    expect(enqueueCommandApproval).toHaveBeenLastCalledWith(
      "rm -rf four",
      "rm -rf four",
      expect.objectContaining({
        commandReview: undefined,
        humanOnlyReason:
          "Automatic command review stopped after repeated denials in this turn. Your direct approval is required.",
        bypassRecentApproval: true,
      }),
    );
    expect(textPayload(result)).toMatchObject({ approval: { by: "human" } });
  });

  it("re-reviews the command after the user resumes paused automatic review", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(
      (
        _command: string,
        _full: string,
        options?: { [key: string]: unknown },
      ) => ({
        promise: Promise.resolve(
          options?.automaticReviewPaused && !options.commandReview
            ? { decision: "resume-review" }
            : { decision: "reject" },
        ),
      }),
    );
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Deletion scope is not confirmed",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const circuit = createCommandReviewTurnCircuit();
    const providers = {
      terminalProvider,
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandApprovalReviewer: { review },
      commandReviewTurnCircuit: circuit,
      retainedCommandReviewDenials: createRetainedCommandReviewDenials(),
      isSessionActive: () => true,
    };
    const approvalManager = {
      isCommandApproved: () => false,
      findMatchingCommandRule: () => undefined,
    } as never;
    const { handleExecuteCommand } = await import("./executeCommand.js");

    for (const command of ["rm -rf one", "rm -rf two", "rm -rf three"]) {
      await handleExecuteCommand(
        { command },
        approvalManager,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        "session-review-resume",
        undefined,
        providers,
      );
    }
    expect(circuit.interrupted).toBe(true);
    expect(enqueueCommandApproval).toHaveBeenLastCalledWith(
      "rm -rf three",
      "rm -rf three",
      expect.objectContaining({ automaticReviewPaused: true }),
    );

    review.mockResolvedValueOnce({
      outcome: "allow" as never,
      risk: "low" as never,
      userAuthorization: "high" as never,
      rationale: "Scoped cleanup",
      model: "review-model",
      status: "reviewed" as const,
    });
    const result = await handleExecuteCommand(
      { command: "rm -rf four" },
      approvalManager,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-resume",
      undefined,
      providers,
    );

    // The paused card was shown without a review, the user resumed, and
    // Guardian reviewed the same command again and approved it.
    expect(enqueueCommandApproval).toHaveBeenLastCalledWith(
      "rm -rf four",
      "rm -rf four",
      expect.objectContaining({
        automaticReviewPaused: true,
        commandReview: undefined,
      }),
    );
    expect(review).toHaveBeenCalledTimes(4);
    expect(circuit.interrupted).toBe(false);
    expect(textPayload(result)).toMatchObject({
      approval: { by: "model_reviewer", outcome: "allow" },
    });
  });

  it("does not execute when a pending human approval resolves after cancellation", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    let resolveApproval!: (response: { decision: "accept" }) => void;
    const approvalPromise = new Promise<{ decision: "accept" }>((resolve) => {
      resolveApproval = resolve;
    });
    const enqueueCommandApproval = vi.fn(() => ({ promise: approvalPromise }));
    const controller = new AbortController();
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const execution = handleExecuteCommand(
      { command: "git fetch --depth=1 origin" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-cancelled",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: {
          review: async () => ({
            outcome: "deny",
            risk: "high",
            userAuthorization: "unknown",
            rationale: "Needs human confirmation",
            model: "review-model",
            status: "reviewed",
          }),
        },
        isSessionActive: () => true,
        toolAbortSignal: controller.signal,
      },
    );

    await vi.waitFor(() => {
      expect(enqueueCommandApproval).toHaveBeenCalledTimes(1);
    });
    controller.abort();
    resolveApproval({ decision: "accept" });

    await expect(execution.then(textPayload)).resolves.toMatchObject({
      status: "cancelled",
      command: "git fetch --depth=1 origin",
      reason: "Command approval was cancelled before execution",
      security: {
        route: "sandbox",
        confinement: "verified-baseline",
      },
      command_sent: false,
    });
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
  });

  it("lets the reviewer approve a confidently recognized unknown executable", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Recognized read-only binary inspection",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "otool -L fixtures/app.bin" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-unknown-approved",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "otool -L fixtures/app.bin",
        classified: expect.objectContaining({ tier: "sensitive" }),
      }),
    );
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(textPayload(result).approval).toMatchObject({
      by: "model_reviewer",
      model: "review-model",
      rationale: "Recognized read-only binary inspection",
    });
  });

  it("sends execution-context evidence to Guardian and falls back on deny", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Executable is unfamiliar",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const providers = {
      terminalProvider,
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandApprovalReviewer: { review },
      isSessionActive: () => true,
    };

    await handleExecuteCommand(
      { command: "unknown-tool run" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-unknown",
      undefined,
      providers,
    );
    await handleExecuteCommand(
      { command: "mkdir generated", env: { CI: "1" } },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-env",
      undefined,
      providers,
    );

    expect(review).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ command: "unknown-tool run" }),
    );
    expect(review).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ command: "mkdir generated" }),
    );
    expect(enqueueCommandApproval).toHaveBeenCalledTimes(2);
    expect(enqueueCommandApproval).toHaveBeenLastCalledWith(
      "mkdir generated",
      "mkdir generated",
      expect.objectContaining({
        commandReview: expect.objectContaining({
          outcome: "deny",
          risk: "high",
          userAuthorization: "unknown",
        }),
        humanOnlyReason: undefined,
      }),
    );
  });

  it("lets Guardian allow a dangerous network command when authorized", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Exactly authorized network action",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git push --force-with-lease origin main" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-dangerous",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "git push --force-with-lease origin main",
      }),
    );
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result).approval).toMatchObject({
      by: "model_reviewer",
      tier: "dangerous",
      outcome: "allow",
      risk: "low",
      user_authorization: "high",
      rationale: "Exactly authorized network action",
    });
  });

  it("sends non-temp outside paths to Guardian", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const review = vi.fn(async () => ({
      outcome: "deny" as const,
      risk: "high" as const,
      userAuthorization: "unknown" as const,
      rationale: "Outside path is not authorized",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "custom-tool /outside/input.txt" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-outside",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({ command: "custom-tool /outside/input.txt" }),
    );
    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      "custom-tool /outside/input.txt",
      "custom-tool /outside/input.txt",
      expect.objectContaining({
        commandReview: expect.objectContaining({
          outcome: "deny",
          rationale: "Outside path is not authorized",
        }),
        humanOnlyReason: undefined,
      }),
    );
  });

  it("lets the reviewer approve read-only extraction from an OS temp file", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const enqueueCommandApproval = vi.fn();
    const review = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Read-only extraction from generated test output",
      model: "review-model",
      status: "reviewed" as const,
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const tempOutput = `${os.tmpdir()}/agentlink-output.txt`;
    const command = `awk 'match($0, /testId: "[^"]+"/) { print $0 }' ${tempOutput}`;

    const result = await handleExecuteCommand(
      { command },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-temp-output",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(review).toHaveBeenCalledWith(expect.objectContaining({ command }));
    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(textPayload(result).approval).toMatchObject({
      by: "model_reviewer",
      outcome: "allow",
      risk: "low",
      user_authorization: "high",
    });
  });

  it.each(["high", "critical"] as const)(
    "treats a completed Guardian allow as authoritative at %s risk",
    async (risk) => {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? false : fallback,
        ),
      });
      const enqueueCommandApproval = vi.fn(() => ({
        promise: Promise.resolve({ decision: "accept" }),
      }));
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "git fetch --depth=1 origin" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
        `session-review-${risk}`,
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "approve-for-me",
          commandApprovalReviewer: {
            review: async () => ({
              outcome: "allow",
              risk,
              userAuthorization: "high",
              rationale: "Exactly authorized action",
              model: "review-model",
              status: "reviewed",
            }),
          },
          isSessionActive: () => true,
        },
      );

      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result).approval).toMatchObject({
        by: "model_reviewer",
        outcome: "allow",
        risk,
        user_authorization: "high",
      });
    },
  );

  it("does not commit approval mutations when policy drifts before execution", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const addCommandRule = vi.fn();
    const commitApprovalRecording = vi.fn();
    const getCommandApprovalPolicy = vi
      .fn<() => "manual" | "safe">()
      .mockReturnValueOnce("manual")
      .mockReturnValueOnce("manual")
      .mockReturnValue("safe");
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm install package" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
        addCommandRule,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "run-once",
            rules: [
              {
                pattern: "npm install",
                mode: "prefix",
                scope: "session",
              },
            ],
          }),
          commitApprovalRecording,
        }),
      } as never,
      "session-human-policy-drift",
      undefined,
      { terminalProvider, getCommandApprovalPolicy },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      security_failure: "policy_drift",
      command_sent: false,
    });
    expect(commitApprovalRecording).not.toHaveBeenCalled();
    expect(addCommandRule).not.toHaveBeenCalled();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
  });

  it("does not commit approval mutations when a command rule becomes Forbidden", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const addCommandRule = vi.fn();
    const commitApprovalRecording = vi.fn();
    let rules: Parameters<typeof evaluateCommandRulePolicy>[0] = {
      session: [],
      project: [],
      global: [],
    };
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm install package" },
      {
        evaluateCommandRules: (_sessionId: string, command: string) =>
          evaluateCommandRulePolicy(rules, command),
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
        addCommandRule,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => {
          rules = {
            session: [
              {
                pattern: "npm install package",
                mode: "exact",
                decision: "forbidden",
              },
            ],
            project: [],
            global: [],
          };
          return {
            promise: Promise.resolve({
              decision: "run-once",
              rules: [
                {
                  pattern: "npm install",
                  mode: "prefix",
                  scope: "session",
                },
              ],
            }),
            commitApprovalRecording,
          };
        },
      } as never,
      "session-rule-policy-drift",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      security_failure: "policy_drift",
      command_sent: false,
    });
    expect(commitApprovalRecording).not.toHaveBeenCalled();
    expect(addCommandRule).not.toHaveBeenCalled();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
  });

  it("does not execute when a persistent command approval cannot be saved", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm install package" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
        addCommandRule: vi.fn(() => false),
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "run-once",
            rules: [
              {
                pattern: "npm install",
                mode: "prefix",
                decision: "allow",
                scope: "project",
              },
            ],
          }),
          commitApprovalRecording: vi.fn(),
        }),
      } as never,
      "session-persistence-failure",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result).error).toMatch(
      /Could not save the project command approval/,
    );
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
  });

  it("requires a retry when policy changes during review", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? false : fallback,
      ),
    });
    let policy: "approve-for-me" | "safe" = "approve-for-me";
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const review = vi.fn(async () => {
      policy = "safe";
      return {
        outcome: "allow" as const,
        risk: "medium" as const,
        userAuthorization: "high" as const,
        rationale: "Would otherwise approve",
        model: "review-model",
        status: "reviewed" as const,
      };
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git fetch --depth=1 origin" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      { isRecentlyApproved: () => false, enqueueCommandApproval } as never,
      "session-review-policy-change",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => policy,
        commandApprovalReviewer: { review },
        isSessionActive: () => true,
      },
    );

    expect(enqueueCommandApproval).not.toHaveBeenCalled();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      security_failure: "policy_drift",
      command_sent: false,
    });
  });

  it("still prompts dangerous commands at the sensitive threshold", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        if (key === "commandAutoApproveTier") return "sensitive";
        return fallback;
      }),
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "accept" }),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");

    await handleExecuteCommand(
      { command: "git push origin main" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval,
      } as never,
      "session-tier-dangerous",
      undefined,
      { terminalProvider },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed commands introduced by approval command edits", async () => {
    getConfiguration.mockReturnValueOnce({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "echo ok" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "accept",
            editedCommand: `echo "unterminated`,
          }),
        }),
      } as never,
      "session-edited-malformed",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      status: "rejected",
      command: `echo "unterminated`,
      original_command: "echo ok",
      reason: expect.stringContaining("malformed shell syntax"),
      command_sent: false,
    });
  });

  it("rejects protected memory writes introduced by approval command edits", async () => {
    getConfiguration.mockReturnValueOnce({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "echo ok" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "accept",
            editedCommand: "echo remember >> .agentlink/memory.md",
          }),
        }),
      } as never,
      "session-edited-protected",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");

    const payload = JSON.parse(textItem.text);
    expect(payload.status).toBe("rejected");
    expect(payload.command).toBe("echo remember >> .agentlink/memory.md");
    expect(payload.original_command).toBe("echo ok");
    expect(payload.reason).toContain("protected instructions or memory");
    expect(payload.command_sent).toBe(false);
  });

  it("rejects pipe validation violations introduced by approval command edits", async () => {
    getConfiguration.mockReturnValueOnce({
      get: vi.fn((key: string, fallback?: unknown) => {
        if (key === "masterBypass") return false;
        return fallback;
      }),
    });
    validateCommand.mockReturnValueOnce(null).mockReturnValueOnce({
      type: "pipe",
      message: "Use output_grep instead",
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => false,
        findMatchingCommandRule: () => undefined,
      } as never,
      {
        isRecentlyApproved: () => false,
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({
            decision: "accept",
            editedCommand: "npm test | grep failed",
          }),
        }),
      } as never,
      "session-edited-pipe",
      undefined,
      { terminalProvider },
    );

    expect(executeCommand).not.toHaveBeenCalled();
    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");
    const payload = JSON.parse(textItem.text);
    expect(payload.status).toBe("rejected");
    expect(payload.command).toBe("npm test | grep failed");
    expect(payload.original_command).toBe("npm test");
    expect(payload.reason).toBe("Use output_grep instead");
    expect(payload.command_sent).toBe(false);
  });

  describe("read-only execution policy", () => {
    const providers = () => ({
      terminalProvider,
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandExecutionPolicy: "read-only" as const,
    });

    it("rejects before terminal preparation when Approve for Me is disabled", async () => {
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "git status --short" },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval,
        } as never,
        "readonly-native-disabled",
        undefined,
        {
          terminalProvider,
          getCommandApprovalPolicy: () => "safe",
          commandExecutionPolicy: "read-only",
        },
      );

      expect(terminalProvider.prepareExecution).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "rejected",
        reason: expect.stringContaining("requires Approve for Me"),
        command_sent: false,
      });
    });

    it("executes a recognized safe command in Sandbox without entering the approval flow", async () => {
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "git status --short", output_head: 20 },
        {
          isCommandApproved: () => false,
          findMatchingCommandRule: () => undefined,
        } as never,
        {
          isRecentlyApproved: () => false,
          enqueueCommandApproval,
        } as never,
        "readonly-safe",
        undefined,
        providers(),
      );

      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(terminalProvider.prepareExecution).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          requiredAuthority: "sandbox",
          permissionIntent: "default",
          approvalRequirement: "policy",
          authorityReason: "approval-policy",
          approvalPolicySnapshot: "on-request" as const,
          approvalReviewerSnapshot: "auto-review" as const,
          executionPresetSnapshot: "workspace-write" as const,
          commandApprovalPolicySnapshot: "approve-for-me",
          commandExecutionPolicySnapshot: "read-only",
        }),
      );
      expect(executeCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "git status --short",
          cwd: "/workspace",
          background: undefined,
          env: undefined,
        }),
      );
      expect(textPayload(result)).toMatchObject({
        approval: { by: "readonly_policy" },
      });
      expect(textPayload(result)).not.toHaveProperty("auto_approved");
    });

    it.each([
      ["unsafe command", { command: "rm -rf src" }, "dangerous command"],
      [
        "unknown command",
        { command: "custom-inspector src" },
        "unrecognized command",
      ],
      [
        "mutating command",
        { command: "mkdir generated" },
        "workspace-local command",
      ],
      [
        "redirected command",
        { command: "echo ok > generated.txt" },
        "shell redirection",
      ],
      [
        "input-redirected command",
        { command: "rg --no-config token < input.txt" },
        "shell redirection",
      ],
      [
        "environment overrides",
        { command: "pwd", env: { CI: "1" } },
        "env parameter",
      ],
      [
        "inline files",
        {
          command: "wc -l $AL_FILE(input)",
          files: [{ name: "input", content: "hello" }],
        },
        "files parameter",
      ],
      [
        "force",
        { command: "pwd", force: true, force_reason: "test" },
        "force parameter",
      ],
      [
        "background execution",
        { command: "pwd", background: true },
        "background parameter",
      ],
      ["timeout", { command: "pwd", timeout: 1 }, "timeout parameter"],
      [
        "named terminal",
        { command: "pwd", terminal_name: "Research" },
        "terminal_name parameter",
      ],
      [
        "split terminal",
        { command: "pwd", split_from: "term_1" },
        "split_from parameter",
      ],

      [
        "mixed compound command",
        { command: "pwd && mkdir generated" },
        "workspace-local command",
      ],
      [
        "path-qualified executable",
        { command: "./ls" },
        "path-qualified executable",
      ],
      [
        "git external helper",
        { command: "git grep -O../evil.sh token" },
        "git executable or output option",
      ],
      [
        "git output",
        { command: "git log --output=/tmp/log" },
        "git executable or output option",
      ],
      [
        "git path override",
        { command: "git --git-dir=/tmp/repo status" },
        "git path or config override",
      ],
      [
        "git network remote",
        { command: "git remote update" },
        "git remote operation",
      ],
      [
        "ripgrep preprocessor",
        { command: "rg --pre=./evil token src" },
        "ripgrep preprocessor execution",
      ],
      ["unquoted shell glob", { command: "ls *" }, "shell path expansion"],
      [
        "symlink-following find",
        { command: "find -L ." },
        "find option is not read-only-safe",
      ],
      [
        "ripgrep ignore file",
        { command: "rg --no-config --ignore-file config/ignore token src" },
        "rg option is not read-only-safe",
      ],
      [
        "grep pattern file",
        { command: "grep -f config/patterns src/file" },
        "grep option is not read-only-safe",
      ],
      [
        "secret hash",
        { command: "shasum ~/.ssh/id_rsa" },
        "read targets secret path",
      ],
    ])(
      "rejects %s before approval or execution",
      async (_name, params, reason) => {
        const enqueueCommandApproval = vi.fn();
        const { handleExecuteCommand } = await import("./executeCommand.js");

        const result = await handleExecuteCommand(
          params as Parameters<typeof handleExecuteCommand>[0],
          {
            isCommandApproved: () => true,
            findMatchingCommandRule: () => undefined,
          } as never,
          {
            isRecentlyApproved: () => true,
            enqueueCommandApproval,
          } as never,
          `readonly-reject-${_name}`,
          undefined,
          providers(),
        );

        expect(executeCommand).not.toHaveBeenCalled();
        expect(enqueueCommandApproval).not.toHaveBeenCalled();
        expect(textPayload(result)).toMatchObject({
          status: "rejected",
          code: "readonly_policy_rejected",
          reason: expect.stringContaining(reason),
          guardian_review_available: false,
          command_sent: false,
          process_launched: false,
        });
      },
    );

    describe("network read rejection guidance", () => {
      const rejectWith = async (
        command: string,
        extraProviders: Record<string, unknown> = {},
      ) => {
        const enqueueCommandApproval = vi.fn();
        const { handleExecuteCommand } = await import("./executeCommand.js");
        const result = await handleExecuteCommand(
          { command },
          {
            isCommandApproved: () => true,
            findMatchingCommandRule: () => undefined,
          } as never,
          {
            isRecentlyApproved: () => true,
            enqueueCommandApproval,
          } as never,
          "readonly-network-guidance",
          undefined,
          { ...providers(), ...extraProviders } as never,
        );
        expect(executeCommand).not.toHaveBeenCalled();
        expect(enqueueCommandApproval).not.toHaveBeenCalled();
        return textPayload(result) as Record<string, unknown>;
      };

      it.each([
        "gh pr view 123 --json headRefOid",
        "gh pr diff 123",
        "curl -sS https://api.github.com/repos/o/r/pulls/1",
        "wget -qO- https://example.com/pr.diff",
        "git fetch origin main",
        "git ls-remote origin",
        "git status && gh pr checks 1",
      ])(
        "tells background agents to ask the coordinator for %s",
        async (command) => {
          const payload = await rejectWith(command);

          expect(payload).toMatchObject({
            status: "rejected",
            code: "readonly_policy_rejected",
            coordinator_evidence_needed: true,
            command_sent: false,
            process_launched: false,
          });
          expect(payload.recovery).toEqual(
            expect.stringContaining("Do not retry through another network"),
          );
          expect(payload.recovery).toEqual(
            expect.stringContaining("background agent"),
          );
          expect(payload.recovery).toEqual(
            expect.stringContaining("PR head/base SHAs"),
          );
          expect(payload.recovery).toEqual(
            expect.stringContaining("writable foreground session"),
          );
        },
      );

      it("names ask_user when it is available", async () => {
        const payload = await rejectWith("gh pr view 1", {
          availableToolNames: new Set(["ask_user", "set_task_status"]),
        });

        expect(payload.recovery).toEqual(
          expect.stringContaining("call ask_user now: background questions go"),
        );
      });

      it("falls back to a status report when ask_user is unavailable", async () => {
        const payload = await rejectWith("gh pr view 1", {
          availableToolNames: new Set(["set_task_status"]),
        });

        expect(payload.recovery).toEqual(
          expect.stringContaining("concise status message"),
        );
        expect(payload.recovery).toEqual(
          expect.stringContaining("blocked set_task_status"),
        );
        expect(payload.recovery).not.toEqual(
          expect.stringContaining("call ask_user"),
        );
      });

      it("phrases ask_user conditionally when tool availability is unknown", async () => {
        const payload = await rejectWith("curl https://example.com");

        expect(payload.recovery).toEqual(
          expect.stringContaining("call ask_user now if it is available"),
        );
      });

      it("keeps the generic recovery for non-network rejections", async () => {
        const payload = await rejectWith("shasum ~/.ssh/id_rsa");

        expect(payload).not.toHaveProperty("coordinator_evidence_needed");
        expect(payload.recovery).toEqual(
          expect.stringContaining("dedicated read/search tool"),
        );
        expect(payload.recovery).not.toEqual(
          expect.stringContaining("Do not retry through another network"),
        );
      });
    });

    it("returns structured outside-workspace guidance before approval or execution", async () => {
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");

      const result = await handleExecuteCommand(
        { command: "pwd", cwd: "/tmp" },
        {
          isCommandApproved: () => true,
          findMatchingCommandRule: () => undefined,
        } as never,
        {
          isRecentlyApproved: () => true,
          enqueueCommandApproval,
        } as never,
        "readonly-reject-outside-workspace",
        undefined,
        providers(),
      );

      expect(executeCommand).not.toHaveBeenCalled();
      expect(terminalProvider.prepareExecution).not.toHaveBeenCalled();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "retry_required",
        cwd: "/tmp",
        retry_guidance: {
          code: "sandbox_cwd_outside_workspace",
          automatic_retry: false,
          options: [{ action: "open_or_add_workspace_root" }],
        },
        command_sent: false,
        process_launched: false,
      });
    });
  });

  it("returns structured retry guidance when sandbox preparation security changes", async () => {
    const prepareExecution = vi.fn(async () => {
      throw new SandboxPreparationDriftError([
        "attestationId",
        "approvalPolicySnapshot",
      ]);
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "npm test" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-sandbox-preparation-drift",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "sandbox_preparation_changed",
      changed_security_fields: ["attestationId", "approvalPolicySnapshot"],
      retry_guidance: {
        code: "sandbox_preparation_changed",
        automatic_retry: false,
        options: [{ action: "retry_same_command", same_command: true }],
      },
      command: "npm test",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "preparation",
    });
  });

  it("preserves structured terminal target recovery guidance", async () => {
    const prepareExecution = vi.fn(async () => {
      throw new TerminalTargetRecoveryError({
        failure: "wrong_authority",
        target_kind: "terminal_name",
        target_value: "Tests",
        required_authority: "native-agent",
        target_authorities: ["sandbox"],
        compatible_terminals: [
          {
            terminal_id: "native-1",
            terminal_name: "Native Tests",
            authority: "native-agent",
          },
        ],
        retry_guidance: [
          'Retry with terminal_id="native-1" under native-agent authority.',
        ],
      });
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      {
        command: "npm test",
        terminal_name: "Tests",
        sandbox_permissions: "require_escalated",
        reason: "Run the approved native test command.",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-target-recovery",
      undefined,
      { terminalProvider: { ...terminalProvider, prepareExecution } },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "terminal_target_rejected",
      target_failure: "wrong_authority",
      target_kind: "terminal_name",
      target_value: "Tests",
      required_authority: "native-agent",
      target_authorities: ["sandbox"],
      compatible_terminals: [
        {
          terminal_id: "native-1",
          terminal_name: "Native Tests",
          authority: "native-agent",
        },
      ],
      retry_guidance: [
        'Retry with terminal_id="native-1" under native-agent authority.',
      ],
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "preparation",
    });
  });

  it("returns non-bypass recovery for protected-root drift before launch", async () => {
    executeCommand.mockRejectedValue(
      new SandboxProtectedRootDriftError(
        "protected root contents changed before spawn",
        {
          path: "config",
          category: "modified",
        },
      ),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const payload = textPayload(
      await handleExecuteCommand(
        { command: "git status --short", cwd: "/workspace" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "protected-drift",
        undefined,
        { terminalProvider },
      ),
    );
    expect(payload).toMatchObject({
      error_code: "sandbox_protected_root_drift",
      process_launched: false,
      command_sent: false,
      retry_safe: true,
      protected_root_change: { path: "config", category: "modified" },
      retry_guidance: {
        automatic_retry: false,
        options: [
          {
            action: "inspect_change_then_reprepare_same_command",
            same_command: true,
          },
        ],
      },
    });
    expect(JSON.stringify(payload.retry_guidance.options)).not.toContain(
      "require_escalated",
    );
    expect(executeCommand).toHaveBeenCalledOnce();
  });

  it("returns safe cleanup guidance for a protected Git alias before launch", async () => {
    executeCommand.mockRejectedValue(
      new SandboxStructuralProtectionError(
        "structurally protected tree contains a symbolic link",
        {
          kind: "symbolic_link",
          path: "/workspace/.git/gcl-lint-worktree-123/alias",
        },
      ),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git status --short", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-structural-protection",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "sandbox_structural_protection",
      protected_path: "/workspace/.git/gcl-lint-worktree-123/alias",
      alias_kind: "symbolic_link",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "launch",
      retry_guidance: {
        code: "sandbox_structural_protection",
        automatic_retry: false,
        options: [
          {
            action: "inspect_and_remove_unexpected_node",
            protected_path: "/workspace/.git/gcl-lint-worktree-123/alias",
            alias_kind: "symbolic_link",
            same_command_after_cleanup: true,
            trusted_host_action_required: true,
          },
        ],
      },
    });
  });

  it.each([false, true])(
    "preserves active worktree locks (disposable HOME: %s)",
    async (temporaryHome) => {
      executeCommand.mockRejectedValue(
        new SandboxStructuralProtectionError(
          "structurally protected tree contains a symbolic link",
          {
            kind: "symbolic_link",
            path: "/workspace/.git/worktrees/other-live-worktree/gram-stack-lock",
          },
        ),
      );
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const payload = textPayload(
        await handleExecuteCommand(
          {
            command: "git status --short",
            cwd: "/workspace",
            ...(temporaryHome ? { temporary_home: true as const } : {}),
          },
          { isCommandApproved: () => true } as never,
          { isRecentlyApproved: () => true } as never,
          "worktree-lock",
          undefined,
          {
            terminalProvider,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        ),
      );
      expect(payload.retry_guidance.options).toEqual([
        ...(!temporaryHome
          ? [
              expect.objectContaining({
                action: "reviewed_native_retry_preserving_worktree_lock",
                command: "git status --short",
                cwd: "/workspace",
                sandbox_permissions: "require_escalated",
                preserve_reported_node: true,
              }),
            ]
          : []),
        expect.objectContaining({
          action: "inspect_worktree_lock_ownership",
          preserve_reported_node: true,
        }),
      ]);
      expect(payload).toMatchObject({
        process_launched: false,
        retry_safe: true,
      });
      expect(executeCommand).toHaveBeenCalledOnce();
      expect(JSON.stringify(payload.retry_guidance.options)).not.toContain(
        "remove",
      );
    },
  );

  it("preserves the reported protected file in hard-link cleanup guidance", async () => {
    executeCommand.mockRejectedValue(
      new SandboxStructuralProtectionError(
        "structurally protected file has unexpected hard-link count 2",
        {
          kind: "hard_link",
          path: "/workspace/.git/refs/heads/main",
        },
      ),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "git status --short", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-structural-hard-link",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      retry_guidance: {
        code: "sandbox_structural_protection",
        automatic_retry: false,
        options: [
          {
            action: "inspect_hard_links_and_remove_extra_link",
            protected_file: "/workspace/.git/refs/heads/main",
            alias_kind: "hard_link",
            preserve_reported_file: true,
            same_command_after_cleanup: true,
            trusted_host_action_required: true,
          },
        ],
      },
    });
    expect(JSON.stringify(textPayload(result))).toContain(
      "Do not delete the reported protected file itself",
    );
  });

  it("returns safe environment-size guidance for a pre-command launch failure", async () => {
    executeCommand.mockRejectedValue(
      new SandboxPreCommandLaunchError("environment too large", {
        limitBytes: 1_048_576,
        headroomBytes: 65_536,
        argvBytes: 100,
        environmentBytes: 990_000,
        pointerTableBytes: 2_000,
        payloadBytes: 992_100,
        requiredBytes: 1_057_636,
        largestEnvironmentEntries: [{ name: "LARGE_VALUE", bytes: 900_000 }],
      }),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");

    const result = await handleExecuteCommand(
      { command: "pwd" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-env-too-large",
      undefined,
      {
        terminalProvider,
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "sandbox_environment_too_large",
      command_sent: false,
      process_launched: false,
      failure_stage: "launch",
      launch_size: {
        required_bytes: 1_057_636,
        largest_environment_entries: [{ name: "LARGE_VALUE", bytes: 900_000 }],
      },
      retry_guidance: {
        code: "sandbox_environment_too_large",
        automatic_retry: false,
      },
    });
    expect(JSON.stringify(textPayload(result))).not.toContain("secret");
  });

  async function runNativeRecovery(
    outputFilter: { output_grep?: string } = {},
    retainedProvider: Pick<
      ConfinementPreparingTerminalProvider,
      "getRetainedOutput"
    > = {},
  ) {
    const nativeExecute = vi.fn(async () => ({
      exit_code: 0,
      output: "native command completed",
      output_captured: true,
      terminal_id: "native-recovery",
      command_sent: true,
      process_launched: true,
    }));
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      if (routeContext.requiredAuthority === "sandbox") {
        throw new SandboxAvailabilityError(
          "runtime-unavailable",
          "Sandbox runtime unavailable at /private/secret-host-path",
          { diagnostic: { category: "runtime_unavailable" } },
        );
      }
      return {
        security: {
          auditId: "native-recovery-audit",
          route: "native" as const,
          executionSurface: "agentlink-native" as const,
          confinement: "native-unsandboxed" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "native-legacy-v1" as const,
          preparedAt: 100,
        },
        execute: nativeExecute,
        dispose: vi.fn(),
      };
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "run-once" as const }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm test", ...outputFilter },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(() => undefined),
      } as never,
      { enqueueCommandApproval } as never,
      "session-runtime-unavailable",
      undefined,
      {
        terminalProvider: {
          ...terminalProvider,
          prepareExecution,
          ...retainedProvider,
        },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );
    return { result, prepareExecution, enqueueCommandApproval, nativeExecute };
  }

  it("returns streamed matches when native recovery leaves an empty cleaned tail", async () => {
    const { StreamingOutputFilter } =
      await import("../terminal/output/StreamingOutputFilter.js");
    const filter = { output_grep: "^MATCH" };
    const streaming = new StreamingOutputFilter(filter);
    streaming.append("MATCH one\nnoise\n");
    const { result } = await runNativeRecovery(filter, {
      getRetainedOutput: () => ({
        output: "",
        complete: false,
        finalized: true,
        total_bytes: 1028,
        retained_bytes: 4,
        dropped_bytes: 1024,
        streamed_filter: streaming.snapshot(),
      }),
    });
    expect(textPayload(result)).toMatchObject({
      output: "MATCH one\n",
      output_filter_source: "streamed",
      output_warning: expect.stringContaining("raw output was not retained"),
    });
  });

  it("offers one-shot native approval when the sandbox runtime is unavailable before command start", async () => {
    const { result, prepareExecution, enqueueCommandApproval, nativeExecute } =
      await runNativeRecovery();
    expect(prepareExecution).toHaveBeenCalledTimes(2);
    expect(prepareExecution.mock.calls[1][1]).toMatchObject({
      requiredAuthority: "native-agent",
      permissionIntent: "native-escalation",
    });
    expect(
      enqueueCommandApproval,
      JSON.stringify(textPayload(result)),
    ).toHaveBeenCalledOnce();
    expect(enqueueCommandApproval).toHaveBeenCalledWith(
      "npm test",
      "npm test",
      expect.objectContaining({
        security: expect.objectContaining({ route: "native" }),
        bypassRecentApproval: true,
      }),
    );
    expect(nativeExecute).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      exit_code: 0,
      output: "native command completed",
      approval: { by: "human" },
      retry_outcome: "completed",
      retry_safe: false,
      execution_attempts: [
        {
          route: "sandbox",
          command_sent: false,
          process_launched: false,
          retry_safe: false,
          failure_stage: "preparation",
          failure_reason: "runtime-unavailable",
          sandbox_diagnostic: { category: "runtime_unavailable" },
        },
        { route: "native", process_launched: true },
      ],
    });
    expect(JSON.stringify(textPayload(result))).not.toContain(
      "secret-host-path",
    );
  });

  it("does not invite replay when native recovery launch fails with unknown state", async () => {
    const nativeExecute = vi.fn(async () => {
      throw new Error("native launch failed");
    });
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      if (routeContext.requiredAuthority === "sandbox") {
        throw new SandboxAvailabilityError(
          "runtime-unavailable",
          "Sandbox runtime unavailable",
        );
      }
      return {
        security: {
          auditId: "native-recovery-failed",
          route: "native" as const,
          executionSurface: "agentlink-native" as const,
          confinement: "native-unsandboxed" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "native-legacy-v1" as const,
          preparedAt: 100,
        },
        execute: nativeExecute,
        dispose: vi.fn(),
      };
    });
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(() => undefined),
      } as never,
      {
        enqueueCommandApproval: () => ({
          promise: Promise.resolve({ decision: "run-once" as const }),
          commitApprovalRecording: vi.fn(),
        }),
      } as never,
      "session-native-recovery-failed",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(nativeExecute).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      status: "recovery_failed",
      command_sent: "unknown",
      process_launched: "unknown",
      retry_safe: false,
      execution_attempts: [
        { route: "sandbox", process_launched: false },
        {
          route: "native",
          command_sent: "unknown",
          process_launched: "unknown",
          retry_safe: false,
        },
      ],
    });
  });

  it("does not execute or save a rule when pre-launch native recovery is rejected", async () => {
    const nativeExecute = vi.fn();
    const dispose = vi.fn();
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      if (routeContext.requiredAuthority === "sandbox") {
        throw new SandboxAvailabilityError(
          "runtime-unavailable",
          "Sandbox runtime unavailable",
        );
      }
      return {
        security: {
          auditId: "native-recovery-rejected",
          route: "native" as const,
          executionSurface: "agentlink-native" as const,
          confinement: "native-unsandboxed" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "native-legacy-v1" as const,
          preparedAt: 100,
        },
        execute: nativeExecute,
        dispose,
      };
    });
    const addCommandRule = vi.fn();
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({
        decision: "reject" as const,
        rules: [
          {
            pattern: "npm test",
            mode: "prefix" as const,
            decision: "allow" as const,
            scope: "session" as const,
          },
        ],
      }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm test" },
      {
        isCommandApproved: () => true,
        findMatchingCommandRule: vi.fn(() => undefined),
        addCommandRule,
      } as never,
      { enqueueCommandApproval } as never,
      "session-runtime-rejected",
      undefined,
      {
        terminalProvider: { ...terminalProvider, prepareExecution },
        getCommandApprovalPolicy: () => "approve-for-me",
      },
    );

    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(nativeExecute).not.toHaveBeenCalled();
    expect(addCommandRule).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      status: "rejected_by_user",
      command_sent: false,
      process_launched: false,
    });
  });

  it("does not offer a second native recovery card after rejection in the same turn", async () => {
    const circuit = createCommandReviewTurnCircuit();
    const nativeExecute = vi.fn();
    const nativeDispose = vi.fn();
    const prepareExecution = vi.fn(async (_options, routeContext) => {
      if (routeContext.requiredAuthority === "sandbox") {
        throw new SandboxAvailabilityError(
          "runtime-unavailable",
          "Sandbox runtime unavailable",
        );
      }
      return {
        security: {
          auditId: "native-recovery-repeated",
          route: "native" as const,
          executionSurface: "agentlink-native" as const,
          confinement: "native-unsandboxed" as const,
          routeReason: "verified-local-macos" as const,
          ...routeContext,
          executionPolicy: "native-legacy-v1" as const,
          preparedAt: 100,
        },
        execute: nativeExecute,
        dispose: nativeDispose,
      };
    });
    const enqueueCommandApproval = vi.fn(() => ({
      promise: Promise.resolve({ decision: "reject" as const }),
      commitApprovalRecording: vi.fn(),
    }));
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const providers = {
      terminalProvider: { ...terminalProvider, prepareExecution },
      getCommandApprovalPolicy: () => "approve-for-me" as const,
      commandReviewTurnCircuit: circuit,
    };
    const approvalManager = {
      isCommandApproved: () => true,
      findMatchingCommandRule: vi.fn(() => undefined),
    };
    const approvalPanel = { enqueueCommandApproval };
    await handleExecuteCommand(
      { command: "npm test" },
      approvalManager as never,
      approvalPanel as never,
      "session-runtime-repeat",
      undefined,
      providers,
    );
    const second = await handleExecuteCommand(
      { command: "npm test" },
      approvalManager as never,
      approvalPanel as never,
      "session-runtime-repeat",
      undefined,
      providers,
    );

    expect(enqueueCommandApproval).toHaveBeenCalledOnce();
    expect(nativeExecute).not.toHaveBeenCalled();
    expect(nativeDispose).toHaveBeenCalledTimes(2);
    expect(textPayload(second)).toMatchObject({ status: "rejected" });
  });

  it.each([
    "reserved_path_override",
    "reserved_environment_override",
    "conflicting_npm_cache_overrides",
    "unsupported_shell_profile",
    "preparation_failed",
    "runtime_unavailable_during_preparation",
  ] as const)(
    "preserves %s through router and command handler without native recovery",
    async (scenario) => {
      const reason =
        scenario === "runtime_unavailable_during_preparation"
          ? "preparation_failed"
          : scenario;
      const failure =
        scenario === "runtime_unavailable_during_preparation"
          ? new SandboxAvailabilityError("runtime-unavailable", "secret-value")
          : reason === "preparation_failed"
            ? new Error("secret-value /private/host/path")
            : new SandboxPreparationError(reason, {
                cause: new Error("secret-value"),
              });
      const prepareConfinementExecution = vi.fn<
        ConfinementPreparingTerminalProvider["prepareConfinementExecution"]
      >(async () => {
        throw failure;
      });
      const createNativeProvider = vi.fn(() => {
        throw new Error("Native recovery must not run");
      });
      const log = vi.fn();
      const router = new AgentTerminalProviderRouter({
        isEnabled: () => true,
        getHost: () => ({ platform: "darwin", workspaceTrusted: true }),
        createNativeProvider,
        createNativeAgentProvider: createNativeProvider,
        createSandboxProvider: () => ({
          ...terminalProvider,
          prepareConfinementExecution,
        }),
        getSandboxAvailability: () => ({
          status: "verified",
          attestation: {
            attestationId: "preparation-attestation",
            attestationVersion: "sandbox-behavior-v2",
            policyVersion: "policy-v1",
            profileId: "workspace-write",
            backend: "seatbelt",
            architecture: "arm64",
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "isolated",
              filesystemWrite: "strict",
              network: "blocked",
              privateHome: true,
              privateTmp: false,
              hostIpcBlocked: false,
              resourceLimits: "partial",
              warnings: [],
            },
          },
        }),
        log,
      });
      const enqueueCommandApproval = vi.fn();
      try {
        const { handleExecuteCommand } = await import("./executeCommand.js");
        const result = await handleExecuteCommand(
          {
            command: "npm test",
            env: { PATH: "/desired/bin", CUSTOM: "secret-value" },
          },
          { isCommandApproved: () => true } as never,
          { enqueueCommandApproval } as never,
          `preparation-${reason}`,
          undefined,
          {
            terminalProvider: router,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        );
        expect(textPayload(result)).toMatchObject({
          status: "blocked",
          error_code: "sandbox_preparation_failed",
          preparation_failure: reason,
          command_sent: false,
          process_launched: false,
          retry_safe: false,
          failure_stage: "preparation",
          retry_guidance: {
            automatic_retry: false,
            options: [
              {
                action: "repair_sandbox_preparation_request_or_host",
                fresh_review_after_repair: true,
              },
            ],
            prohibited_workarounds: ["native_security_bypass"],
          },
        });
        if (reason === "reserved_path_override") {
          expect(textPayload(result).retry_guidance.message).toContain(
            'export PATH="/desired/bin:$PATH"',
          );
          expect(prepareConfinementExecution.mock.calls[0][0].env?.PATH).toBe(
            "/desired/bin",
          );
        }
        expect(JSON.stringify(result)).not.toContain("secret-value");
        expect(JSON.stringify(result)).not.toContain("/private/host/path");
        expect(JSON.stringify(log.mock.calls)).not.toContain("secret-value");
        expect(prepareConfinementExecution).toHaveBeenCalledOnce();
        expect(createNativeProvider).not.toHaveBeenCalled();
        expect(enqueueCommandApproval).not.toHaveBeenCalled();
        expect(executeCommand).not.toHaveBeenCalled();
      } finally {
        router.dispose();
      }
    },
  );

  it.each(["attestation-security-failure", "trust-failure"] as const)(
    "does not offer native approval after a %s",
    async (reason) => {
      const prepareExecution = vi.fn(async () => {
        throw new SandboxAvailabilityError(reason, "Sandbox was not verified", {
          diagnostic: { category: "network_block_failed" },
        });
      });
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "npm test" },
        { isCommandApproved: () => true } as never,
        { enqueueCommandApproval } as never,
        `session-${reason}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );
      expect(prepareExecution).toHaveBeenCalledOnce();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        status: "blocked",
        error_code: "sandbox_unavailable",
        failure_reason: reason,
        sandbox_diagnostic: { category: "network_block_failed" },
        retry_guidance: {
          code: "sandbox_unavailable",
          automatic_retry: false,
          options: [{ action: "inspect_host_sandbox_diagnostics_then_repair" }],
          prohibited_workarounds: ["native_security_bypass"],
        },
        command_sent: false,
        process_launched: false,
        retry_safe: false,
      });
      expect(JSON.stringify(textPayload(result))).not.toContain(
        "Sandbox was not verified",
      );
    },
  );

  it.each([
    {
      status: "failed" as const,
      category: "protected_metadata_failed",
      reason: "attestation-security-failure",
    },
    {
      status: "runtime-unavailable" as const,
      category: "runtime_node_unavailable",
      reason: "runtime-unavailable",
    },
  ])(
    "preserves $category through real sandbox router composition",
    async ({ status, category, reason }) => {
      const createProvider = vi.fn(() => {
        throw new Error("No provider should launch");
      });
      const router = new AgentTerminalProviderRouter({
        isEnabled: () => true,
        getHost: () => ({
          platform: "darwin",
          architecture: "arm64",
          workspaceTrusted: true,
        }),
        createNativeProvider: createProvider,
        createNativeAgentProvider: createProvider,
        createSandboxProvider: createProvider,
        getSandboxAvailability: () => ({
          status,
          detail: "secret diagnostic output",
          diagnostic: { category },
        }),
      });
      try {
        const { handleExecuteCommand } = await import("./executeCommand.js");
        const result = await handleExecuteCommand(
          {
            command: "npm test",
            sandbox_permissions: "require_managed_network",
            reason: "Run isolated tests",
          },
          { isCommandApproved: () => true } as never,
          { enqueueCommandApproval: vi.fn() } as never,
          `session-router-diagnostic-${category}`,
          undefined,
          {
            terminalProvider: router,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        );
        expect(textPayload(result)).toMatchObject({
          failure_reason: reason,
          sandbox_diagnostic: { category },
          process_launched: false,
        });
        expect(JSON.stringify(textPayload(result))).not.toContain(
          "secret diagnostic output",
        );
        expect(createProvider).not.toHaveBeenCalled();
      } finally {
        router.dispose();
      }
    },
  );

  it.each([
    {
      enabled: false,
      platform: "darwin" as const,
      remoteName: undefined,
      category: "feature_disabled",
      action: "enable_host_terminal_feature",
    },
    {
      enabled: true,
      platform: "darwin" as const,
      remoteName: "ssh-remote",
      category: "remote_host",
      action: "use_supported_local_host",
    },
    {
      enabled: true,
      platform: "win32" as const,
      remoteName: undefined,
      category: "unsupported_host",
      action: "use_supported_local_host",
    },
    {
      enabled: true,
      platform: "linux" as const,
      remoteName: undefined,
      category: "linux_sandbox_prerequisites_missing",
      action: "repair_linux_sandbox_prerequisites_then_reload",
    },
  ])(
    "does not prescribe Node repair for $category",
    async ({ enabled, platform, remoteName, category, action }) => {
      const createProvider = vi.fn(() => {
        throw new Error("No provider should launch");
      });
      const router = new AgentTerminalProviderRouter({
        isEnabled: () => enabled,
        getHost: () => ({
          platform,
          architecture: "arm64",
          remoteName,
          workspaceTrusted: true,
        }),
        createNativeProvider: createProvider,
        createSandboxProvider: createProvider,
        getSandboxAvailability: vi.fn(() => {
          if (category !== "linux_sandbox_prerequisites_missing") {
            throw new Error("Host cannot attest sandbox");
          }
          return {
            status: "runtime-unavailable" as const,
            detail: "bubblewrap is not installed at /usr/bin/bwrap.",
            diagnostic: { category },
          };
        }),
      });
      try {
        const { handleExecuteCommand } = await import("./executeCommand.js");
        const result = await handleExecuteCommand(
          {
            command: "npm test",
            sandbox_permissions: "require_managed_network",
            reason: "Run isolated tests",
          },
          { isCommandApproved: () => true } as never,
          { enqueueCommandApproval: vi.fn() } as never,
          `session-host-diagnostic-${category}`,
          undefined,
          {
            terminalProvider: router,
            getCommandApprovalPolicy: () => "approve-for-me",
          },
        );
        expect(textPayload(result)).toMatchObject({
          sandbox_diagnostic: { category },
          process_launched: false,
          retry_guidance: { options: [{ action }] },
        });
        expect(JSON.stringify(textPayload(result))).not.toContain(
          "agentlink.terminal.nodePath",
        );
        expect(createProvider).not.toHaveBeenCalled();
      } finally {
        router.dispose();
      }
    },
  );

  it.each([
    { sandbox_permissions: "require_managed_network" as const },
    {
      sandbox_permissions: "with_additional_permissions" as const,
      additional_permissions: {
        network: { allow_local_binding: true as const },
      },
    },
  ])(
    "returns host Node repair without native replay for $sandbox_permissions",
    async (intent) => {
      const prepareExecution = vi.fn(async () => {
        throw new SandboxAvailabilityError(
          "runtime-unavailable",
          "secret /host/path",
          {
            diagnostic: { category: "runtime_unavailable" },
          },
        );
      });
      const enqueueCommandApproval = vi.fn();
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "npm test", reason: "Run tests in the sandbox", ...intent },
        { isCommandApproved: () => true } as never,
        { enqueueCommandApproval } as never,
        `session-node-repair-${intent.sandbox_permissions}`,
        undefined,
        {
          terminalProvider: { ...terminalProvider, prepareExecution },
          getCommandApprovalPolicy: () => "approve-for-me",
        },
      );
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        status: "blocked",
        error_code: "sandbox_unavailable",
        failure_reason: "runtime-unavailable",
        sandbox_diagnostic: { category: "runtime_unavailable" },
        command_sent: false,
        process_launched: false,
        retry_guidance: {
          automatic_retry: false,
          options: [{ action: "repair_host_node_runtime_then_reload" }],
        },
      });
      expect(payload.retry_guidance.message).toContain(
        "agentlink.terminal.nodePath",
      );
      expect(prepareExecution).toHaveBeenCalledOnce();
      expect(enqueueCommandApproval).not.toHaveBeenCalled();
      expect(JSON.stringify(payload)).not.toContain("secret /host/path");
    },
  );

  it.each(["expired", "compile_failed"] as const)(
    "does not blindly retry a %s sandbox capability grant",
    async (reason) => {
      executeCommand.mockRejectedValue(
        new SandboxCapabilityLaunchError(reason, {
          cause: new Error("secret grant token and /private/path"),
        }),
      );

      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "npm test" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-capability-launch-failure",
        undefined,
        { terminalProvider },
      );

      const payload = textPayload(result);
      expect(payload).toMatchObject({
        status: "blocked",
        error_code: "sandbox_capability_launch_failed",
        capability_failure: reason,
        command: "npm test",
        command_sent: false,
        process_launched: false,
        retry_safe: false,
        failure_stage: "launch",
        retry_guidance: {
          code: "sandbox_capability_launch_failed",
          automatic_retry: false,
          options:
            reason === "compile_failed"
              ? [
                  {
                    action: "inspect_sandbox_request_policy_and_runtime",
                    fresh_review_after_repair: true,
                  },
                ]
              : [],
        },
      });
      expect(executeCommand).toHaveBeenCalledOnce();
      expect(JSON.stringify(payload)).not.toContain("secret grant token");
      expect(JSON.stringify(payload)).not.toContain("/private/path");
    },
  );

  it("returns bounded pnpm store mismatch guidance with detected stores", async () => {
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output: [
        "ERR_PNPM_UNEXPECTED_STORE Unexpected store location",
        'The dependencies at "/workspace/node_modules" are currently linked from the store at "/workspace/.agentlink-tmp/pnpm-store/v10".',
        'pnpm now wants to link dependencies from the store at "/workspace/.pnpm-store/v3".',
      ].join("\n"),
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "term-pnpm-store",
      command_sent: true,
      process_launched: true,
    });

    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "pnpm add zod", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-pnpm-store-mismatch",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      exit_code: 1,
      retry_guidance: {
        code: "pnpm_store_mismatch",
        automatic_retry: false,
        options: [
          {
            action: "inspect_store_configuration",
            detected_existing_store: "/workspace/.agentlink-tmp/pnpm-store/v10",
            requested_store: "/workspace/.pnpm-store/v3",
          },
          {
            action: "choose_store_resolution",
            destructive_cleanup_recommended: false,
          },
        ],
      },
    });
  });

  it("does not attach pnpm-store guidance to project-script output", async () => {
    executeCommand.mockResolvedValue({
      exit_code: 1,
      output:
        "fixture text: ERR_PNPM_UNEXPECTED_STORE currently linked from the store at /tmp/untrusted",
      output_captured: true,
      output_complete: true,
      output_finalized: true,
      terminal_id: "term-pnpm-fixture",
      command_sent: true,
      process_launched: true,
    });

    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm run print-pnpm-fixture", cwd: "/workspace" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-pnpm-fixture",
      undefined,
      { terminalProvider },
    );

    expect(textPayload(result)).not.toHaveProperty("retry_guidance");
  });

  it.each(["pnpm run fixture", "pnpm exec fixture", "pnpm dlx fixture"])(
    "does not attach pnpm-store guidance to pass-through command: %s",
    async (command) => {
      executeCommand.mockResolvedValue({
        exit_code: 1,
        output:
          "ERR_PNPM_UNEXPECTED_STORE currently linked from the store at /tmp/untrusted",
        output_captured: true,
        output_complete: true,
        output_finalized: true,
        terminal_id: "term-pnpm-pass-through",
        command_sent: true,
        process_launched: true,
      });

      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command, cwd: "/workspace" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-pnpm-pass-through",
        undefined,
        { terminalProvider },
      );

      expect(textPayload(result)).not.toHaveProperty("retry_guidance");
    },
  );

  it("returns bounded native env mismatch diagnostics and exact same-authority recovery", async () => {
    executeCommand.mockRejectedValue(
      new NativeCommandEnvironmentError("native-1", [
        "OMITTED",
        "CHANGED",
        "bad/path",
        ...Array.from({ length: 20 }, (_, i) => `KEY_${i}`),
      ]),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "pwd", terminal_id: "native-1" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "native-env-mismatch",
      undefined,
      { terminalProvider },
    );
    const payload = textPayload(result);
    expect(payload).toMatchObject({
      error_code: "native_command_environment_mismatch",
      command_sent: false,
      process_launched: false,
      environment_key_count: 23,
      retry_guidance: {
        automatic_retry: false,
        options: [
          {
            omit_parameters: ["terminal_id", "terminal_name"],
            preserve_parameters: [
              "command",
              "cwd",
              "env",
              "sandbox_permissions",
            ],
            same_authority: true,
          },
        ],
      },
    });
    expect(payload.environment_keys).toHaveLength(16);
    expect(JSON.stringify(payload)).not.toContain("bad/path");
    expect(executeCommand).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "reserved_environment_override",
      {
        phase: "environment",
        environment_keys: ["LC_ALL"],
        environment_key_count: 1,
      },
    ],
    [
      "preparation_failed",
      { phase: "workspace_policy_integrity", category: "permission_denied" },
    ],
  ] as const)(
    "preserves safe %s diagnostic through the tool boundary",
    async (reason, diagnostic) => {
      terminalProvider.prepareExecution.mockRejectedValueOnce(
        new SandboxPreparationError(
          reason,
          { cause: new Error("secret-value /private/path") },
          diagnostic,
        ),
      );
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "pwd" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "sandbox-diagnostic",
        undefined,
        { terminalProvider },
      );
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        error_code: "sandbox_preparation_failed",
        preparation_diagnostic: diagnostic,
        command_sent: false,
        process_launched: false,
        retry_safe: false,
        retry_guidance: { automatic_retry: false },
      });
      expect(JSON.stringify(payload)).not.toMatch(
        /secret-value|\/private\/path/,
      );
      expect(executeCommand).not.toHaveBeenCalled();
    },
  );

  it.each([
    "shell_missing",
    "cwd_missing",
    "spawn_enoent_unresolved",
    "spawn_failed",
  ] as const)(
    "returns safe, non-escalating native launch guidance for %s",
    async (category) => {
      executeCommand.mockRejectedValue(new NativeShellLaunchError(category));
      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "pwd", terminal_name: "named terminal" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "native-shell-launch",
        undefined,
        { terminalProvider },
      );
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        status: "retry_required",
        error_code: "native_shell_launch_failed",
        launch_diagnostic: { category },
        command_sent: false,
        process_launched: false,
        retry_safe: true,
        failure_stage: "launch",
        retry_guidance: {
          code: "native_shell_launch_failed",
          automatic_retry: false,
          options: [{ action: "inspect_and_repair_host_shell_launch" }],
          prohibited_workarounds: ["change_execution_route_to_bypass_failure"],
        },
      });
      expect(JSON.stringify(payload)).not.toMatch(
        /\/private\/path|posix_spawn|escalat|require_escalated/i,
      );
      expect(payload).not.toHaveProperty("isError");
      expect(result).not.toHaveProperty("isError");
      expect(executeCommand).toHaveBeenCalledOnce();
    },
  );

  it("preserves safe native startup diagnostics through the tool boundary", async () => {
    const diagnostic = {
      shell: "zsh",
      profile_source: "configured",
      login: true,
      interactive: true,
      phase: "rendering_initial_prompt",
      output: "present",
      suspected_prompt: "credential",
    } as const;
    executeCommand.mockRejectedValue(
      new NativeShellStartupTimeoutError(15, diagnostic),
    );
    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "pwd" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "startup-diagnostic",
      undefined,
      { terminalProvider },
    );
    expect(textPayload(result)).toMatchObject({
      startup_diagnostic: diagnostic,
      command_sent: false,
      process_launched: false,
      retry_guidance: { automatic_retry: false },
    });
    expect(executeCommand).toHaveBeenCalledOnce();
  });

  it("returns structured retry guidance when native shell startup times out before launch", async () => {
    executeCommand.mockRejectedValue(
      new Error(
        "Native Agent shell integration startup timed out: secret-value /private/path",
      ),
    );

    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      { command: "npm run telemetry:tools -- --help" },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-native-startup-timeout",
      undefined,
      { terminalProvider },
    );

    expect(JSON.stringify(textPayload(result))).not.toMatch(
      /secret-value|\/private\/path/,
    );
    expect(textPayload(result)).toMatchObject({
      status: "retry_required",
      error_code: "native_shell_startup_timeout",
      command: "npm run telemetry:tools -- --help",
      command_sent: false,
      process_launched: false,
      retry_safe: true,
      failure_stage: "launch",
      retry_guidance: {
        code: "native_shell_startup_timeout",
        automatic_retry: false,
        options: [
          {
            action: "inspect_host_shell_startup_then_repair",
            same_command_after_repair: true,
          },
        ],
      },
    });
  });

  it.each([
    new Error(
      "Sandbox PTY launch failed twice before the command started (node-pty reported posix_spawnp failed). Retry the same command; if failures continue, reload the VS Code window so AgentLink can recreate its sandbox runtime.",
    ),
    new SandboxPtyLaunchError("PTY could not start", {
      channelId: "launch-failed",
      commandId: "launch-command",
      generation: 1,
    }),
  ])(
    "returns structured retry guidance for known sandbox PTY launch failure: %s",
    async (error) => {
      executeCommand.mockRejectedValue(error);

      const { handleExecuteCommand } = await import("./executeCommand.js");
      const result = await handleExecuteCommand(
        { command: "git status --short" },
        { isCommandApproved: () => true } as never,
        { isRecentlyApproved: () => true } as never,
        "session-pty-launch-failure",
        undefined,
        { terminalProvider },
      );

      expect(textPayload(result)).toMatchObject({
        status: "retry_required",
        error_code: "sandbox_pty_launch_failed",
        command: "git status --short",
        command_sent: false,
        process_launched: false,
        retry_safe: true,
        failure_stage: "launch",
        retry_guidance: {
          code: "sandbox_pty_launch_failed",
          automatic_retry: false,
          options: [{ action: "retry_same_command", same_command: true }],
        },
      });
    },
  );

  it("returns actionable newline regex hint on ripgrep newline error", async () => {
    executeCommand.mockRejectedValue(
      new Error("ripgrep error: regex parse error: unescaped literal newline"),
    );

    const { handleExecuteCommand } = await import("./executeCommand.js");
    const result = await handleExecuteCommand(
      {
        command: "rg -n 'foo\\nbar' src",
      },
      { isCommandApproved: () => true } as never,
      { isRecentlyApproved: () => true } as never,
      "session-2",
      undefined,
      { terminalProvider },
    );

    const textItem = result.content[0];
    expect(textItem.type).toBe("text");
    if (textItem.type !== "text") throw new Error("Expected text result");

    const payload = JSON.parse(textItem.text);
    expect(payload.error).toContain("ripgrep error");
    expect(payload.hint).toContain("literal newline");
    expect(payload.hint).toContain("multiline");
  });
});
