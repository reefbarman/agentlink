import { beforeEach, describe, expect, it, vi } from "vitest";

import { StreamingOutputFilter } from "../terminal/output/StreamingOutputFilter.js";
import type { TerminalProvider } from "../core/capabilities/terminal.js";
import { handleGetTerminalOutput } from "./getTerminalOutput.js";

const { resolveBaselineProtectedGitMetadataForCwd } = vi.hoisted(() => ({
  resolveBaselineProtectedGitMetadataForCwd: vi.fn(),
}));

vi.mock("../terminal/sandbox/gitMetadataProtection.js", () => ({
  resolveBaselineProtectedGitMetadataForCwd,
}));

const terminalProvider: TerminalProvider = {
  executeCommand: vi.fn(),
  getBackgroundState: vi.fn(),
  interruptTerminal: vi.fn(),
  getRecentlyClosedTerminals: vi.fn(),
  listTerminals: vi.fn(),
  closeTerminals: vi.fn(),
};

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

describe("handleGetTerminalOutput", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalProvider.getRetainedOutput = undefined;
    vi.mocked(terminalProvider.getRecentlyClosedTerminals).mockReturnValue([]);
    resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue(undefined);
  });

  describe("finished sandbox command guidance", () => {
    const preflightDenial =
      "preflight: EPERM: operation not permitted, mkdir '/workspace/.git/agentlink-preflight/abc123'";

    function mockFinishedCommand(
      overrides: {
        route?: "sandbox" | "native";
        running?: boolean;
        output?: string;
        exitCode?: number;
      } = {},
    ) {
      vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
        command_id: "preflight-command",
        exit_code: overrides.exitCode ?? 2,
        is_running: overrides.running ?? false,
        state: overrides.running ? "running" : "completed",
        output: overrides.output ?? preflightDenial,
        output_captured: true,
        output_complete: true,
        output_finalized: !overrides.running,
        executionContext: {
          commandId: "preflight-command",
          command: "npm run preflight",
          cwd: "/workspace",
          temporaryHome: false,
          replayable: true,
          security: {
            auditId: "preflight-audit",
            route: overrides.route ?? "sandbox",
            confinement: "verified-baseline",
            routeReason: "verified-local-macos",
            executionSurface: "verified-sandbox",
            requiredAuthority: "sandbox",
            permissionIntent: "default",
            approvalRequirement: "policy",
            authorityReason: "approval-policy",
            approvalPolicySnapshot: "on-request",
            approvalReviewerSnapshot: "auto-review",
            executionPresetSnapshot: "workspace-write",
            commandApprovalPolicySnapshot: "approve-for-me",
            executionPolicy: "sandbox-baseline-v2",
            preparedAt: 100,
          },
        },
      });
    }

    it("explains uptime EPERM without relaxing binding-only networking", async () => {
      mockFinishedCommand({ output: "SystemError: uv_uptime returned EPERM" });
      const state = terminalProvider.getBackgroundState({
        owner: undefined,
        terminalId: "preflight-terminal",
        commandId: "preflight-command",
      })!;
      Object.assign(state.executionContext!.security!, {
        permissionIntent: "additional-permissions",
        sandbox: { capabilityRequest: { allowLocalBinding: true } },
      });
      const payload = textPayload(
        await handleGetTerminalOutput(
          {
            terminal_id: "preflight-terminal",
            command_id: "preflight-command",
          },
          { terminalProvider },
        ),
      );
      expect(payload.retry_guidance.automatic_retry).toBe(false);
      expect(payload.retry_guidance.options).toEqual([
        { action: "inspect_uptime_dependency", same_command: false },
      ]);
    });

    it("returns reviewed native retry guidance for a finished background .git denial", async () => {
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });
      mockFinishedCommand();
      const payload = textPayload(
        await handleGetTerminalOutput(
          {
            terminal_id: "preflight-terminal",
            command_id: "preflight-command",
          },
          { terminalProvider, workspaceRoots: ["/workspace"] },
        ),
      );
      expect(resolveBaselineProtectedGitMetadataForCwd).toHaveBeenCalledWith(
        "/workspace",
        ["/workspace"],
      );
      expect(payload).toMatchObject({
        capability_code: "protected_git_metadata",
        protected_path: "/workspace/.git",
        retry_guidance: {
          code: "protected_git_metadata",
          automatic_retry: false,
          options: [
            {
              action: "reviewed_native_retry",
              command: "npm run preflight",
              cwd: "/workspace",
              sandbox_permissions: "require_escalated",
            },
          ],
        },
      });
      expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
    });

    it.each([
      { name: "native route", route: "native" as const },
      { name: "running command", running: true },
      {
        name: "successful uptime log",
        exitCode: 0,
        output: "uv_uptime returned EPERM",
      },
      {
        name: "native uptime error",
        route: "native" as const,
        output: "uv_uptime returned EPERM",
      },
      {
        name: "denial outside .git",
        output:
          "EPERM: operation not permitted, mkdir '/workspace/node_modules/x'",
      },
    ])("does not add guidance for $name", async (scenario) => {
      resolveBaselineProtectedGitMetadataForCwd.mockResolvedValue({
        marker: "/workspace/.git",
      });
      mockFinishedCommand(scenario);
      const payload = textPayload(
        await handleGetTerminalOutput(
          {
            terminal_id: "preflight-terminal",
            command_id: "preflight-command",
          },
          { terminalProvider, workspaceRoots: ["/workspace"] },
        ),
      );
      expect(payload.retry_guidance).toBeUndefined();
      expect(payload.capability_code).toBeUndefined();
    });
  });

  it.each([
    { name: "native output", route: "native" as const },
    { name: "read-only session", readOnly: true },
    { name: "unfinalized output", finalized: false },
    { name: "truncated retained output", complete: false },
    { name: "running command", running: true },
    { name: "inline command files", replayable: false },
    { name: "wrong command context", contextId: "other-command" },
    { name: "explicit kill request", kill: true },
    {
      name: "interactive prompt termination",
      terminationReason: "interactive_prompt" as const,
    },
  ])("does not recommend Docker replay for $name", async (scenario) => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      command_id: "docker-command",
      exit_code: 1,
      is_running: scenario.running ?? false,
      state: scenario.running ? "running" : "completed",
      output:
        "permission denied while trying to connect to the docker API at unix:///Users/test/.colima/default/docker.sock",
      output_captured: true,
      output_complete: scenario.complete ?? true,
      output_finalized: scenario.finalized ?? true,
      termination_reason: scenario.terminationReason,
      executionContext: {
        commandId: scenario.contextId ?? "docker-command",
        command: "mise run test",
        cwd: "/workspace",
        temporaryHome: false,
        replayable: scenario.replayable ?? true,
        security: {
          auditId: "docker-audit",
          route: scenario.route ?? "sandbox",
          confinement: "verified-baseline",
          routeReason: "verified-local-macos",
          executionSurface: "verified-sandbox",
          requiredAuthority: "sandbox",
          permissionIntent: "default",
          approvalRequirement: "policy",
          authorityReason: "approval-policy",
          approvalPolicySnapshot: "on-request",
          approvalReviewerSnapshot: "auto-review",
          executionPresetSnapshot: "workspace-write",
          commandApprovalPolicySnapshot: "approve-for-me",
          executionPolicy: "sandbox-baseline-v2",
          preparedAt: 100,
          ...(scenario.readOnly
            ? { commandExecutionPolicySnapshot: "read-only" as const }
            : {}),
        },
      },
    });
    const payload = textPayload(
      await handleGetTerminalOutput(
        {
          terminal_id: "docker-terminal",
          command_id: "docker-command",
          kill: scenario.kill,
        },
        { terminalProvider },
      ),
    );
    expect(payload.retry_guidance).toBeUndefined();
    expect(terminalProvider.executeCommand).not.toHaveBeenCalled();
  });

  it("forwards an exact command ID and preserves its signal result", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      command_id: "command-old",
      signal: 6,
      exit_code: 134,
      is_running: false,
      state: "completed",
      output: "old output",
      output_captured: true,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: "old full output",
      complete: true,
      finalized: true,
      total_bytes: 15,
      retained_bytes: 15,
      dropped_bytes: 0,
    }));
    const result = textPayload(
      await handleGetTerminalOutput(
        { terminal_id: "term_42", command_id: "command-old", kill: true },
        { terminalProvider },
      ),
    );
    expect(result).toMatchObject({
      command_id: "command-old",
      signal: 6,
      exit_code: 134,
      output: "old full output",
      killed: false,
    });
    expect(terminalProvider.getRetainedOutput).toHaveBeenCalledWith({
      owner: undefined,
      terminalId: "term_42",
      commandId: "command-old",
    });
    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
  });

  it("fails closed if a provider returns a different command and never kills it", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      command_id: "command-new",
      exit_code: null,
      is_running: true,
      state: "running",
      output: "new output",
      output_captured: true,
    });
    const result = textPayload(
      await handleGetTerminalOutput(
        { terminal_id: "term_42", command_id: "command-old", kill: true },
        { terminalProvider, allowDirectOutputFallback: true },
      ),
    );
    expect(result.error).toContain("no other command was selected");
    expect(result.output).toBeUndefined();
    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
  });

  it("returns an explicit unavailable result when no terminal provider is supplied", async () => {
    const result = await handleGetTerminalOutput({ terminal_id: "term_42" });

    expect(textPayload(result)).toEqual({
      error:
        "Terminal output is unavailable in this runtime. Provide a TerminalProvider to enable get_terminal_output.",
      terminal_id: "term_42",
    });
  });

  it("stops a running wait when the tool call is externally completed", async () => {
    const controller = new AbortController();
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output_captured: true,
      output: "still running",
    });
    const waitForPendingInterjection = vi.fn(async () => {
      controller.abort();
      return false;
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_running", wait_seconds: 30 },
      {
        terminalProvider,
        waitForPendingInterjection,
        toolAbortSignal: controller.signal,
      },
    );

    expect(waitForPendingInterjection).toHaveBeenCalledOnce();
    expect(textPayload(result)).toMatchObject({
      terminal_id: "term_running",
      is_running: true,
      output: "still running",
    });
  });

  it("does not honor kill after the wait is externally aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output_captured: true,
      output: "still running",
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_running", wait_seconds: 30, kill: true },
      { terminalProvider, toolAbortSignal: controller.signal },
    );

    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      terminal_id: "term_running",
      is_running: true,
    });
    expect(textPayload(result).killed).toBeUndefined();
  });

  it("returns terminal recovery metadata when terminal id is missing", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue(undefined);
    vi.mocked(terminalProvider.getRecentlyClosedTerminals).mockReturnValue([
      {
        id: "term_5",
        name: "snapshot-run",
        closedAt: Date.now() - 1000,
        is_running: false,
        state: "unknown_termination",
        exit_code: null,
        output: "",
        output_captured: false,
      },
    ]);

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42" },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload.error).toContain('Terminal "term_42" not found');
    expect(payload.hint).toContain("terminal_name");
    expect(payload.recently_closed_terminals).toHaveLength(1);
    expect(payload.recently_closed_terminals[0].terminal_id).toBe("term_5");
    expect(payload.recently_closed_terminals[0].terminal_name).toBe(
      "snapshot-run",
    );
  });

  it("retrieves retained output and status after the terminal closes", async () => {
    const closedAt = Date.now() - 1000;
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue(undefined);
    vi.mocked(terminalProvider.getRecentlyClosedTerminals).mockReturnValue([
      {
        id: "term_closed",
        name: "completed-run",
        closedAt,
        is_running: false,
        state: "completed",
        exit_code: 7,
        output: "one\npartial output before close\nthree",
        output_captured: true,
      },
    ]);

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_closed", output_grep: "partial" },
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      terminal_id: "term_closed",
      terminal_name: "completed-run",
      closed_at: new Date(closedAt).toISOString(),
      recently_closed: true,
      is_running: false,
      state: "completed",
      exit_code: 7,
      output: "partial output before close",
      output_captured: true,
    });
  });

  it("returns verification_hint when output capture is unavailable", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "",
      output_captured: false,
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42" },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload.output_captured).toBe(false);
    expect(payload.output).toContain("Output capture unavailable");
    expect(payload.verification_hint).toContain("term_42");
    expect(payload.verification_hint).toContain("rather than re-running it");
  });

  it("omits duplicate terminal raw output from the model-facing result", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "one\ntwo\nthree",
      terminal_raw_output:
        "\u001b[31mone\u001b[0m\n\u001b[32mtwo\u001b[0m\n\u001b[33mthree\u001b[0m",
      output_captured: true,
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_tail: 2 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload.output).toBe("two\nthree");
    expect(payload.terminal_raw_output).toBeUndefined();
  });

  it("redacts credential lines in later reads and spills without losing the final newline", async () => {
    const { readFileSync, rmSync } = await import("fs");
    const { dirname } = await import("path");
    const { cleanTerminalOutput } = await import("../util/ansi.js");
    const rawOutput =
      "  retained header\r\nSERVICE_TOKEN=synthetic-retained-token\r\nlast\r\n";
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      command_id: "command-secret",
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "last",
      output_captured: true,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: cleanTerminalOutput(rawOutput),
      complete: true,
      finalized: true,
      total_bytes: Buffer.byteLength(rawOutput),
      retained_bytes: Buffer.byteLength(rawOutput),
      dropped_bytes: 0,
    }));
    const params = { terminal_id: "term_42", command_id: "command-secret" };
    const full = textPayload(
      await handleGetTerminalOutput(params, { terminalProvider }),
    );
    expect(full.output).toBe(
      "  retained header\nSERVICE_TOKEN=[REDACTED]\nlast\n",
    );
    const filtered = textPayload(
      await handleGetTerminalOutput(
        { ...params, output_head: 1 },
        { terminalProvider },
      ),
    );
    expect(filtered.output).toBe("  retained header\n");
    expect(filtered.output_file).toEqual(expect.any(String));
    try {
      expect(readFileSync(filtered.output_file, "utf8")).toBe(full.output);
      expect(JSON.stringify(filtered)).not.toContain(
        "synthetic-retained-token",
      );
    } finally {
      rmSync(dirname(filtered.output_file), { recursive: true });
    }
  });

  it("filters exact retained output and saves a truthful full-output file", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "tail-2\ntail-3",
      output_captured: true,
      output_complete: false,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: "head-1\ntail-2\ntail-3",
      complete: true,
      finalized: true,
      total_bytes: 20,
      retained_bytes: 20,
      dropped_bytes: 0,
    }));

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_tail: 1 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload).toMatchObject({
      output: "tail-3",
      output_complete: true,
      output_finalized: true,
      output_total_bytes: 20,
      output_retained_bytes: 20,
      output_dropped_bytes: 0,
      total_lines: 3,
      lines_shown: 1,
      output_file: expect.any(String),
    });
    // The caller's own tail reduced the display; nothing was lost.
    expect(payload.output_warning).toBeUndefined();
    expect(payload.output_note).toContain("no output was lost");
  });

  it.each(["noise 2\nnoise 3", ""])(
    "returns streamed early grep matches after raw loss with cleaned tail %j",
    async (output) => {
      vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
        is_running: false,
        state: "completed",
        exit_code: 0,
        output,
        output_captured: true,
      });
      const streaming = new StreamingOutputFilter({
        output_grep: "^0x2148A4F",
        output_head: 400,
      });
      streaming.append("0x2148A4F4C ldr\n0x2148A4F50 ret\nnoise 1\n");
      terminalProvider.getRetainedOutput = vi.fn(() => ({
        output,
        complete: false,
        finalized: true,
        total_bytes: 133 * 1024 * 1024,
        retained_bytes: 1024 * 1024,
        dropped_bytes: 132 * 1024 * 1024,
        streamed_filter: streaming.snapshot(),
      }));

      const result = await handleGetTerminalOutput(
        { terminal_id: "term_42", output_grep: "^0x2148A4F", output_head: 400 },
        { terminalProvider },
      );
      const payload = textPayload(result);

      expect(payload).toMatchObject({
        output: "0x2148A4F4C ldr\n0x2148A4F50 ret\n",
        lines_shown: 2,
        output_complete: false,
        output_filter_source: "streamed",
      });
      expect(payload.output_file).toBeUndefined();
      expect(payload.output_warning).toContain(
        "132.0 MiB of raw output was not retained",
      );
      expect(payload.streamed_filter).toBeUndefined();
    },
  );

  it("saves complete output when byte bounding truncates a single displayed line", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "x".repeat(70 * 1024),
      output_captured: true,
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_head: 1 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(Buffer.byteLength(payload.output, "utf8")).toBeLessThanOrEqual(
      64 * 1024,
    );
    expect(payload.output_truncated).toBe(true);
    expect(payload.output_file).toEqual(expect.any(String));
    expect(payload.output_warning).toContain("Full output saved");
  });

  it("reports byte truncation while retained output is still incomplete", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "x".repeat(70 * 1024),
      output_captured: true,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: "x".repeat(70 * 1024),
      complete: false,
      finalized: false,
      total_bytes: 70 * 1024,
      retained_bytes: 70 * 1024,
      dropped_bytes: 0,
    }));

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_tail: 1 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload.output_truncated).toBe(true);
    expect(payload.output_file).toBeUndefined();
    expect(payload.output_warning).toContain("still running");
  });

  it("does not publish a final output file while the command is still running", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "one\ntwo\nthree",
      output_captured: true,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: "one\ntwo\nthree",
      complete: false,
      finalized: false,
      total_bytes: 13,
      retained_bytes: 13,
      dropped_bytes: 0,
    }));

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_tail: 1 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload).toMatchObject({
      output: "three",
      output_complete: false,
      output_finalized: false,
      total_lines_scope: "retained",
    });
    expect(payload.output_file).toBeUndefined();
    expect(payload.output_warning).toContain("still running");
  });

  it("reports incomplete retained output without claiming a full-output file", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "tail-2\ntail-3",
      output_captured: true,
    });
    terminalProvider.getRetainedOutput = vi.fn(() => ({
      output: "tail-2\ntail-3",
      complete: false,
      finalized: true,
      total_bytes: 12 * 1024 * 1024,
      retained_bytes: 1024 * 1024,
      dropped_bytes: 11 * 1024 * 1024,
    }));

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", output_tail: 1 },
      { terminalProvider },
    );
    const payload = textPayload(result);

    expect(payload).toMatchObject({
      output: "tail-3",
      output_complete: false,
      output_dropped_bytes: 11 * 1024 * 1024,
    });
    expect(payload.output_file).toBeUndefined();
    expect(payload.output_warning).toContain(
      "no full-output file is available",
    );
  });

  it("observes ANSI prompts in background output without interrupting", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "build output\n\u001b[33mContinue?\u001b[0m ",
      output_captured: true,
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_prompt" },
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      terminal_id: "term_prompt",
      is_running: true,
      blocked_on_prompt: true,
      prompt_detection: "observation_only",
      interactive_prompt: {
        kind: "confirmation",
        confidence: "high",
        evidence: "Continue?",
      },
      prompt_hint: expect.stringContaining("only observes background commands"),
    });
    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
  });

  it("reports low-confidence prompt hints as observation-only", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "Checking custom code preservation settings...",
      output_captured: true,
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_prompt_hint" },
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      blocked_on_prompt: true,
      prompt_detection: "observation_only",
      interactive_prompt: {
        kind: "custom_code_preservation",
        confidence: "observation",
      },
    });
    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
  });

  it("preserves a coordinator-owned interactive prompt termination reason", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: false,
      state: "interactive_prompt",
      exit_code: 143,
      output: "Continue?",
      output_captured: true,
      termination_reason: "interactive_prompt",
      interactive_prompt: {
        kind: "confirmation",
        confidence: "high",
        evidence: "Continue?",
      },
    });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_terminated_prompt" },
      { terminalProvider },
    );

    expect(textPayload(result)).toMatchObject({
      state: "interactive_prompt",
      exit_code: 143,
      termination_reason: "interactive_prompt",
      interactive_prompt: {
        kind: "confirmation",
        confidence: "high",
        evidence: "Continue?",
      },
    });
  });

  it("returns early when a user message interrupts a terminal-output wait", async () => {
    vi.mocked(terminalProvider.getBackgroundState).mockReturnValue({
      is_running: true,
      state: "running",
      exit_code: null,
      output: "still compiling",
      output_captured: true,
    });
    const waitForPendingInterjection = vi.fn().mockResolvedValue(true);

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", wait_seconds: 30 },
      { terminalProvider, waitForPendingInterjection },
    );

    expect(waitForPendingInterjection).toHaveBeenCalledWith(250);
    expect(terminalProvider.interruptTerminal).not.toHaveBeenCalled();
    expect(textPayload(result)).toMatchObject({
      terminal_id: "term_42",
      is_running: true,
      output: "still compiling",
      status: "wait_interrupted",
      reason: "user_message_pending",
      retrySafe: true,
      message: expect.stringContaining("was not interrupted"),
    });
  });

  it("reports completion when the terminal exits during an interrupted wait", async () => {
    vi.mocked(terminalProvider.getBackgroundState)
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "compiling",
        output_captured: true,
      })
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "compiling",
        output_captured: true,
      })
      .mockReturnValueOnce({
        is_running: false,
        state: "completed",
        exit_code: 0,
        output: "complete",
        output_captured: true,
      });

    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", wait_seconds: 30 },
      {
        terminalProvider,
        waitForPendingInterjection: vi.fn().mockResolvedValue(true),
      },
    );

    expect(textPayload(result)).toMatchObject({
      is_running: false,
      state: "completed",
      exit_code: 0,
      output: "complete",
    });
    expect(textPayload(result).status).toBeUndefined();
  });

  it("continues polling when no interjection is pending", async () => {
    vi.mocked(terminalProvider.getBackgroundState)
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "compiling",
        output_captured: true,
      })
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "compiling",
        output_captured: true,
      })
      .mockReturnValue({
        is_running: false,
        state: "completed",
        exit_code: 0,
        output: "complete",
        output_captured: true,
      });
    const waitForPendingInterjection = vi.fn().mockResolvedValue(false);

    const result = await handleGetTerminalOutput(
      // A generous window keeps the poll loop from expiring before its first
      // iteration on a slow runner; the mock completes after one poll.
      { terminal_id: "term_42", wait_seconds: 30 },
      { terminalProvider, waitForPendingInterjection },
    );

    expect(waitForPendingInterjection).toHaveBeenCalledWith(expect.any(Number));
    expect(textPayload(result)).toMatchObject({
      is_running: false,
      output: "complete",
    });
    expect(textPayload(result).status).toBeUndefined();
  });

  it("interrupts the terminal when kill is requested", async () => {
    vi.mocked(terminalProvider.getBackgroundState)
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "stopping",
        output_captured: true,
      })
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "stopping",
        output_captured: true,
      })
      .mockReturnValueOnce({
        is_running: true,
        state: "running",
        exit_code: null,
        output: "stopping",
        output_captured: true,
      })
      .mockReturnValue({
        is_running: false,
        state: "completed",
        exit_code: 130,
        output: "stopped",
        output_captured: true,
      });

    vi.mocked(terminalProvider.interruptTerminal).mockReturnValue(true);
    const result = await handleGetTerminalOutput(
      { terminal_id: "term_42", wait_seconds: 30, kill: true },
      {
        terminalProvider,
        waitForPendingInterjection: vi.fn().mockResolvedValue(true),
      },
    );

    expect(terminalProvider.interruptTerminal).toHaveBeenCalledWith({
      owner: undefined,
      terminalId: "term_42",
    });
    expect(textPayload(result)).toMatchObject({
      killed: true,
      output: "stopped",
    });
    expect(textPayload(result).status).toBeUndefined();
  });
});
