import {
  outputFilterFromParams,
  presentCommandOutput,
  readStreamedOutputFilter,
} from "../terminal/commandOutput.js";

import type { TerminalProvider } from "../core/capabilities/terminal.js";
import type { ToolResult } from "@agentlink/protocol/tool-result";
import { detectInteractivePrompt } from "../terminal/interactivePromptDetector.js";
import { protectedGitMetadataRecovery } from "./protectedGitMetadataRecovery.js";
import { macSandboxDiagnostics } from "./macSandboxDiagnostics.js";
import { sandboxDockerRecovery } from "./sandboxDockerRecovery.js";
import { sleep } from "../util/sleep.js";

export interface GetTerminalOutputProviders {
  terminalProvider?: TerminalProvider;
  /** Resolves when a user message arrives while the tool is polling. */
  waitForPendingInterjection?: (timeoutMs: number) => Promise<boolean>;
  /** Stops an in-progress wait when the tool call is completed or cancelled. */
  toolAbortSignal?: AbortSignal;
  /** Allows the completion control to recover output after management state is gone. */
  allowDirectOutputFallback?: boolean;
  /** Workspace roots used to recognise denied writes to protected Git metadata. */
  workspaceRoots?: readonly string[];
}

function unavailableTerminalOutputResult(params: {
  terminal_id: string;
}): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error:
            "Terminal output is unavailable in this runtime. Provide a TerminalProvider to enable get_terminal_output.",
          terminal_id: params.terminal_id,
        }),
      },
    ],
  };
}

export async function handleGetTerminalOutput(
  params: {
    terminal_id: string;
    command_id?: string;
    wait_seconds?: number;
    kill?: boolean;
    output_head?: number;
    output_tail?: number;
    output_offset?: number;
    output_grep?: string;
    output_grep_context?: number;
  },
  providers: GetTerminalOutputProviders = {},
): Promise<ToolResult> {
  if (!providers.terminalProvider) {
    return unavailableTerminalOutputResult(params);
  }
  const terminalProvider = providers.terminalProvider;
  const log = terminalProvider.log;
  const startTime = Date.now();
  let waitInterrupted = false;
  const target = {
    owner: undefined,
    terminalId: params.terminal_id,
    ...(params.command_id ? { commandId: params.command_id } : {}),
  };
  const getState = () => {
    const state = terminalProvider.getBackgroundState(target);
    return !params.command_id || state?.command_id === params.command_id
      ? state
      : undefined;
  };

  log?.(
    `[get_terminal_output] ENTER terminal_id=${params.terminal_id} wait_seconds=${params.wait_seconds ?? "none"}`,
  );

  // If wait_seconds is specified, poll until the command finishes, a user
  // message arrives, or the wait time expires. We intentionally do NOT break
  // on new output — for continuously-producing commands that would exit after
  // ~250ms, making wait_seconds effectively useless.
  if (params.wait_seconds && params.wait_seconds > 0) {
    const deadline = Date.now() + params.wait_seconds * 1000;
    const initialState = getState();

    log?.(
      `[get_terminal_output] POLL_START is_running=${initialState?.is_running ?? "unknown"}`,
    );

    while (Date.now() < deadline) {
      if (providers.toolAbortSignal?.aborted) break;
      const current = getState();
      if (!current) break;

      // Stop waiting only when the command has finished
      if (!current.is_running) break;

      const pollDelay = Math.min(250, deadline - Date.now());
      const waitStartedAt = Date.now();
      const pendingInterjection = providers.waitForPendingInterjection
        ? await providers.waitForPendingInterjection(pollDelay)
        : false;
      if (!pendingInterjection) {
        await sleep(Math.max(0, pollDelay - (Date.now() - waitStartedAt)));
      }
      if (pendingInterjection) {
        waitInterrupted = true;
        break;
      }
      if (providers.toolAbortSignal?.aborted) break;
    }

    log?.(
      `[get_terminal_output] POLL_END elapsed=${Date.now() - startTime}ms interrupted=${waitInterrupted}`,
    );
  }

  // Kill only when the tool is still executing normally. Completing, cancelling,
  // or handing the wait back to the agent aborts this tool call but must not
  // interrupt the command being observed.
  let killed = false;
  if (
    params.kill &&
    !providers.toolAbortSignal?.aborted &&
    getState()?.is_running
  ) {
    log?.(`[get_terminal_output] KILL terminal_id=${params.terminal_id}`);
    killed = terminalProvider.interruptTerminal(target);
    // Brief wait for the process to respond to SIGINT
    await sleep(500);
  }

  let state = getState();
  const recentlyClosed = state
    ? []
    : terminalProvider.getRecentlyClosedTerminals({
        owner: undefined,
        limit: 20,
      });
  const closedState = recentlyClosed.find(
    (terminal) =>
      terminal.id === params.terminal_id &&
      (!params.command_id || terminal.command_id === params.command_id),
  );
  state ??= closedState;

  if (!state && !params.command_id && providers.allowDirectOutputFallback) {
    const directOutput = terminalProvider.getCurrentOutput?.({
      owner: undefined,
      terminalId: params.terminal_id,
      force: true,
    });
    if (directOutput !== undefined) {
      state = {
        is_running: false,
        state: "unknown_termination",
        exit_code: null,
        output: directOutput,
        output_captured: true,
        output_complete: true,
        output_finalized: true,
      };
    }
  }

  if (!state) {
    const history = terminalProvider.getHistoricalOutcome?.(target);
    if (
      history &&
      (params.command_id === undefined ||
        history.commandId === params.command_id)
    ) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              terminal_id: target.terminalId,
              command_id: history.commandId,
              historical: true,
              state:
                history.finishedAt === null ? "outcome_unknown" : "completed",
              is_running: history.finishedAt === null ? null : false,
              exit_code: history.exitCode,
              ended_at:
                history.finishedAt === null
                  ? null
                  : new Date(history.finishedAt).toISOString(),
              output_captured: false,
              ...(params.kill && { killed: false }),
              hint:
                "Only command metadata was retained. No output or process control is available." +
                (history.finishedAt === null
                  ? " No exit was observed; the command may still be running."
                  : ""),
            }),
          },
        ],
      };
    }
    const recent = recentlyClosed.slice(0, 5).map((terminal) => ({
      terminal_id: terminal.id,
      terminal_name: terminal.name,
      closed_at: new Date(terminal.closedAt).toISOString(),
      state: terminal.state,
      exit_code: terminal.exit_code,
      output_captured: terminal.output_captured,
    }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: params.command_id
              ? `Command "${params.command_id}" is unavailable in terminal "${params.terminal_id}". It may have expired from bounded retention; no other command was selected.`
              : `Terminal "${params.terminal_id}" not found. It may have been closed.`,
            ...(params.command_id ? { command_id: params.command_id } : {}),
            ...(recent.length > 0 && { recently_closed_terminals: recent }),
            hint: "Use execute_command with terminal_name for long-running workflows so you can recover by name if terminal_id changes.",
          }),
        },
      ],
    };
  }

  const retainedOutput = terminalProvider.getRetainedOutput?.(target);
  const output = retainedOutput?.output ?? state.output;
  const outputComplete =
    retainedOutput?.complete ?? state.output_complete ?? true;
  const outputFinalized =
    retainedOutput?.finalized ?? state.output_finalized ?? !state.is_running;
  const result: Record<string, unknown> = {
    terminal_id: params.terminal_id,
    ...(state.command_id ? { command_id: state.command_id } : {}),
    ...(state.signal ? { signal: state.signal } : {}),
    is_running: state.is_running,
    state: state.state,
    exit_code: state.exit_code,
    output_captured: state.output_captured,
    output_complete: outputComplete,
    output_finalized: outputFinalized,
    ...(retainedOutput
      ? {
          output_total_bytes: retainedOutput.total_bytes,
          output_retained_bytes: retainedOutput.retained_bytes,
          output_dropped_bytes: retainedOutput.dropped_bytes,
        }
      : state.output_total_bytes !== undefined
        ? {
            output_total_bytes: state.output_total_bytes,
            output_retained_bytes: state.output_retained_bytes,
            output_dropped_bytes: state.output_dropped_bytes,
          }
        : {}),
    ...(closedState
      ? {
          terminal_name: closedState.name,
          closed_at: new Date(closedState.closedAt).toISOString(),
          recently_closed: true,
        }
      : {}),
    ...(state.termination_reason
      ? { termination_reason: state.termination_reason }
      : {}),
    ...(state.interactive_prompt
      ? { interactive_prompt: { ...state.interactive_prompt } }
      : {}),
    ...(params.kill && !providers.toolAbortSignal?.aborted && { killed }),
    ...(waitInterrupted &&
      state.is_running &&
      !params.kill && {
        status: "wait_interrupted",
        reason: "user_message_pending",
        retrySafe: true,
        message:
          "Waiting stopped because a user message is pending for your session. The terminal command was not interrupted and may still be running. Handle the user's message first, then call get_terminal_output again when ready to wait.",
      }),
  };

  const context = state.executionContext;
  const grant = context?.security?.sandbox?.capabilityRequest;
  // Native recovery cannot preserve a binding-only network grant.
  const bindingOnly =
    grant?.allowLocalBinding && !grant.unrestrictedPublicNetwork;
  if (
    context &&
    context.commandId === state.command_id &&
    state.output_captured &&
    !state.termination_reason &&
    !params.kill
  ) {
    const guidance =
      !bindingOnly &&
      sandboxDockerRecovery({
        ...context,
        output,
        exitCode: state.exit_code,
        running: state.is_running,
        complete: outputComplete,
        finalized: outputFinalized,
        state: state.state,
      });
    if (guidance) result.retry_guidance = guidance;
    if (
      !bindingOnly &&
      !guidance &&
      providers.workspaceRoots?.length &&
      context.security?.route === "sandbox" &&
      !state.is_running &&
      outputComplete &&
      outputFinalized &&
      state.state === "completed"
    ) {
      const recovery = await protectedGitMetadataRecovery({
        command: context.command,
        output,
        cwd: context.cwd,
        exitCode: state.exit_code,
        workspaceRoots: providers.workspaceRoots,
        includeCwd: true,
      });
      if (recovery) Object.assign(result, recovery);
    }
    if (
      !result.retry_guidance &&
      !state.is_running &&
      outputComplete &&
      outputFinalized &&
      state.state === "completed"
    ) {
      const diagnostic = macSandboxDiagnostics(
        context.security,
        output,
        state.exit_code,
      );
      if (diagnostic) result.retry_guidance = diagnostic;
    }
  }

  if (state.is_running && state.output_captured) {
    const prompt = detectInteractivePrompt(output);
    if (prompt) {
      result.blocked_on_prompt = true;
      result.prompt_detection = "observation_only";
      result.interactive_prompt = prompt;
      result.prompt_hint =
        "The background command may be waiting for interactive input. get_terminal_output only observes background commands; use kill: true to stop it, or open the terminal UI and answer the prompt.";
    }
  }

  const droppedBytes =
    retainedOutput?.dropped_bytes ?? state.output_dropped_bytes;
  if (state.output_captured && (output || (droppedBytes ?? 0) > 0)) {
    Object.assign(
      result,
      presentCommandOutput({
        output,
        complete: outputComplete,
        finalized: outputFinalized,
        droppedBytes,
        filter: outputFilterFromParams(params),
        streamed: readStreamedOutputFilter(retainedOutput),
      }),
    );
  } else if (!state.output_captured) {
    result.output =
      "Output capture unavailable — shell integration was not active when the background command started.";
    result.verification_hint =
      `The command was started in terminal_id "${params.terminal_id}" without shell integration capture. ` +
      "Use the visible terminal to inspect progress or completion rather than re-running it.";
  } else {
    result.output = "";
  }

  log?.(
    `[get_terminal_output] EXIT elapsed=${Date.now() - startTime}ms terminal_id=${params.terminal_id}`,
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}
