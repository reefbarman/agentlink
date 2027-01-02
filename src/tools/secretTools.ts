import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import {
  assertSecretName,
  assertSecretValue,
  generateSecretValue,
  runPrivateCommand,
  SecretClipboardError,
  type GeneratedSecretFormat,
  type HeldSecretSummary,
  type PrivateCommandInput,
  type PrivateCommandResult,
  type SecretClipboard,
} from "@agentlink/node-host";
import type { OnApprovalRequest } from "@agentlink/protocol/inline-approval";
import {
  errorResult,
  jsonResult,
  type ToolResult,
} from "@agentlink/protocol/tool-result";

import {
  assertFieldFits,
  checkPageForSecrets,
  describeBrowserField,
  fillBrowserField,
  isPictureTool,
  isSecretBrowserServer,
  RECORDING_TOOLS,
  type BrowserField,
  type SecretBrowserCall,
  type SecretBrowserTool,
} from "./secretBrowser.js";
import {
  describeBrowserCapture,
  maskBrowserValue,
  releaseBrowserCopy,
  takeBrowserValue,
  type BrowserCaptureDescription,
  type BrowserCaptureTarget,
} from "./secretBrowserCapture.js";
import { BrowserReads, type PausedBrowserStore } from "./secretBrowserReads.js";

export const SECRET_TOOL_NAMES: ReadonlySet<string> = new Set([
  "secret_capture",
  "secret_send",
  "secret_list",
]);

const DEFAULT_TIMEOUT_SECONDS = 60;
const DEFAULT_BROWSER_TIMEOUT_SECONDS = 20;
const MAX_TIMEOUT_SECONDS = 600;
const MAX_OUTPUT_CHARS = 4000;

const MAX_SENDS = 20;
/** Keeps expect_prefix too short to be used to guess a value. */
const MAX_PREFIX_LENGTH = 12;
const MAX_FINGERPRINT_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_COMMAND_CHARS = 120;
/** Longer arguments could not be read properly on the approval card. */
const MAX_MCP_INPUT_CHARS = 20_000;
/** Stands for a held secret in the arguments of an MCP send. */
const PLACEHOLDER_PATTERN = /\{\{secret:([^{}]*)\}\}/g;
/** Also matches misspelled placeholders, which would be sent as plain text. */
const PLACEHOLDER_START_PATTERN = /\{\{\s*secrets?\s*:/i;

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Commands that usually print or re-encode what they are given. */
const PRINTING_PATTERN =
  /(?:^|[\s;|&(])(?:env|printenv|set\s+-\w*x\w*|base64|xxd|od|hexdump|rev|tee|cat)(?:$|[\s;|&)])|\s(?:-v|--verbose|--debug|--trace)(?:$|\s)/;

export interface SecretPromptRequest {
  readonly name: string;
  readonly replaces: boolean;
  /** Untrusted text from the agent about what to enter. */
  readonly agentMessage: string | undefined;
  readonly signal: AbortSignal | undefined;
}

export interface SecretToolHostOptions {
  readonly clipboard: SecretClipboard;
  readonly isEnabled: () => boolean;
  /** Private input owned by the host. Resolves undefined when dismissed. */
  readonly promptForSecret: (
    request: SecretPromptRequest,
  ) => Promise<string | undefined>;
  /** Without it, a reload ends a pause the user has not confirmed. */
  readonly pausedBrowsers?: PausedBrowserStore;
}

/**
 * Calls the MCP tool the host resolved. Resolves undefined, without calling
 * it, when the request ended or the server changed since then.
 */
export type SecretMcpCall = (
  input: Record<string, unknown>,
) => Promise<ToolResult | undefined>;

/**
 * Checks that this chat may use an MCP tool and keeps its server available
 * while `use` runs. Resolves to `result` when the tool cannot be used.
 */
export type UseSecretMcpTool = <T>(
  server: string,
  tool: string,
  use: (call: SecretMcpCall) => Promise<T>,
) => Promise<T | { result: ToolResult }>;

/** Like UseSecretMcpTool, for the fixed calls AgentLink makes to a browser. */
export type UseSecretBrowser = <T>(
  server: string,
  tools: readonly SecretBrowserTool[],
  use: (call: SecretBrowserCall) => Promise<T>,
) => Promise<T | { result: ToolResult }>;

interface CapturedSecret {
  readonly value: string;
  readonly source: string;
  /** Added to the tool result. Must never contain any of the value. */
  readonly fields: Record<string, unknown>;
  /** Runs once the value is stored and masked. Adds to the tool result. */
  readonly afterHold?: () => Promise<Record<string, unknown>>;
}

export interface McpCallRequest {
  readonly server: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly tools: readonly { readonly name: string }[];
  readonly call: SecretBrowserCall;
}

interface ApprovalContext {
  readonly sessionId: string;
  readonly isBackground: boolean;
  readonly onApprovalRequest: OnApprovalRequest | undefined;
}

export interface SecretToolContext extends ApprovalContext {
  readonly projectRoot: string | undefined;
  readonly signal: AbortSignal | undefined;
  readonly useMcpTool: UseSecretMcpTool | undefined;
  readonly useBrowser: UseSecretBrowser | undefined;
}

interface SecretInput {
  readonly name: string;
  readonly as: PrivateCommandInput["as"];
  readonly envName: string | undefined;
}

interface SecretCommand {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly inputs: readonly SecretInput[];
}

/** Held values, and where each came from, as they are right now. */
interface SecretValues {
  readonly values: ReadonlyMap<string, { id: string; value: string }>;
  readonly sources: ReadonlyMap<string, string>;
}

/** A command with the values, sources and files it would use right now. */
interface PreparedCommand extends SecretCommand, SecretValues {
  readonly files: ReadonlyMap<string, string>;
  /** Identifies exactly what an approval covers. */
  readonly grantKey: string;
}

/** One destination of secret_send, ready to approve and then run. */
interface PreparedSend {
  readonly kind: "command" | "MCP tool" | "browser field";
  /** False when a later step, such as submitting a form, saves the value. */
  readonly delivers: boolean;
  readonly values: SecretValues["values"];
  /** Describes exactly what will happen, for the approval card. */
  readonly card: readonly string[];
  /** What a session approval covers. Undefined when it must always ask. */
  readonly grantKey: string | undefined;
  readonly hasChanged: () => Promise<boolean>;
  readonly run: () => Promise<{
    readonly status: "succeeded" | "failed" | "unknown" | "not_run";
    readonly fields: Record<string, unknown>;
  }>;
}

interface BrowserRecording {
  readonly tool: string;
  readonly pageId: number | undefined;
  /** Shows whichever tab is in front, not only its own page. */
  readonly showsAnyPage: boolean;
}

interface ApprovalOutcome {
  readonly approved: boolean;
  readonly fields: Record<string, unknown>;
}

/** Owns held secrets and session approvals for the secret tools. */
export class SecretToolHost {
  readonly clipboard: SecretClipboard;
  /** Exact command approvals by session. In memory, so a reload asks again. */
  private readonly grants = new Map<string, Set<string>>();
  /** Browser recordings that are, or may still be, running on each server. */
  private readonly recordings = new Map<string, BrowserRecording[]>();
  private readonly browserReads: BrowserReads;
  /** Open questions about paused browsers, so parallel calls share one card. */
  private readonly resumeQuestions = new Map<
    string,
    Promise<ToolResult | undefined>
  >();

  constructor(private readonly options: SecretToolHostOptions) {
    this.clipboard = options.clipboard;
    this.browserReads = new BrowserReads(options.pausedBrowsers);
  }

  isEnabled(): boolean {
    return this.options.isEnabled();
  }

  /**
   * Runs an ordinary MCP call, unless its browser is paused or it would take a
   * picture showing a held value. Returns an error for the agent in that case.
   */
  async guardMcpCall(
    request: McpCallRequest,
    context: ApprovalContext,
    run: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const { server } = request;
    for (;;) {
      const refusal = await this.refusePausedBrowser(server, context);
      if (refusal) return refusal;
      // Another capture can start while that was being decided.
      if (!this.browserReads.getPause(server)) {
        return this.browserReads.track(server, () =>
          this.guardPicture(request, run),
        );
      }
    }
  }

  /**
   * Undefined when the browser can be used. After a failed capture, only the
   * user can say that the page no longer shows a secret.
   */
  private async refusePausedBrowser(
    server: string,
    context: ApprovalContext,
  ): Promise<ToolResult | undefined> {
    const pause = this.browserReads.getPause(server);
    if (!pause) return undefined;
    const refuse = (message: string, fields: Record<string, unknown> = {}) =>
      errorResult(message, {
        status: "browser_reads_paused",
        server,
        ...fields,
      });
    if (pause.isCapturing) {
      return refuse(
        "AgentLink is taking a secret from this browser, so nothing was called. Try again in a moment.",
      );
    }
    if (context.isBackground || !context.onApprovalRequest) {
      return refuse(
        "This browser may be showing a secret, so nothing was called. The user must confirm in the main chat that it is clear.",
      );
    }
    const open = this.resumeQuestions.get(server);
    if (open) return open;
    const question = (async () => {
      const approval = await this.approve(
        {
          title: "Is the browser clear of secrets?",
          detail: [
            "AgentLink paused the agent's use of this browser because it could not finish taking and hiding a secret.",
            `Browser: MCP server ${visibleText(server)}`,
            ...(pause.page ? [`Page: ${visibleText(pause.page)}`] : []),
            "",
            "Before you confirm:",
            "- If you still need the secret, save it first.",
            "- Close that tab, or make sure it no longer shows the secret. Closing it is safest: the agent can otherwise read the page's network history, which may still contain it.",
          ],
          acceptLabel: "Page Is Clear",
          rejectLabel: "Keep Paused",
        },
        context,
      );
      if (!approval.approved) {
        return refuse(
          "The user has not confirmed that this browser is clear of secrets, so nothing was called. Do not use it again, or read the page another way, until they say so.",
          approval.fields,
        );
      }
      if (this.browserReads.getPause(server) === pause) {
        await this.browserReads.resume(server);
      }
      return undefined;
    })();
    this.resumeQuestions.set(server, question);
    try {
      return await question;
    } finally {
      this.resumeQuestions.delete(server);
    }
  }

  private async guardPicture(
    request: McpCallRequest,
    run: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const { server, tool, input } = request;
    const stops = [...RECORDING_TOOLS].find(([, end]) => end === tool)?.[0];
    if (
      (!stops && !isPictureTool(tool)) ||
      !isSecretBrowserServer(request.tools, server)
    ) {
      return run();
    }
    const pageId = typeof input.pageId === "number" ? input.pageId : undefined;
    const forget = (isOver: (recording: BrowserRecording) => boolean) =>
      this.recordings.set(
        server,
        (this.recordings.get(server) ?? []).filter((item) => !isOver(item)),
      );
    if (stops) {
      const result = await run();
      if (result.mcpMeta && !result.isError) {
        forget((item) => item.tool === stops && item.pageId === pageId);
      }
      return result;
    }

    const isRecording = RECORDING_TOOLS.has(tool);
    const recording: BrowserRecording = {
      tool,
      pageId,
      showsAnyPage: pageId === undefined || input.browserWindow === true,
    };
    // Before the check, so no field is filled between it and the start.
    if (isRecording) {
      this.recordings.set(server, [
        ...(this.recordings.get(server) ?? []),
        recording,
      ]);
    }
    const refusal = await this.refusePicture(
      tool,
      pageId,
      // Only one page is checked, and a window can show others.
      input.browserWindow === true ? undefined : request.call,
      isRecording,
    );
    if (refusal) {
      forget((item) => item === recording);
      return refusal;
    }
    const result = await run();
    const endsByItself =
      tool !== "screencast_start" && input.autoStop !== false;
    // Without a reply from the server, it may still be recording.
    if (
      !RECORDING_TOOLS.get(tool) ||
      (result.mcpMeta && (result.isError || endsByItself))
    ) {
      forget((item) => item === recording);
    }
    return result;
  }

  private async refusePicture(
    tool: string,
    pageId: number | undefined,
    call: SecretBrowserCall | undefined,
    isRecording: boolean,
  ): Promise<ToolResult | undefined> {
    await this.clipboard.ready().catch(() => undefined);
    if (!this.clipboard.hasMaskedValues()) return undefined;
    const visibility = call
      ? await checkPageForSecrets(
          call,
          pageId,
          (text) => this.clipboard.mask(text) !== text,
          isRecording,
        ).catch(() => "unknown" as const)
      : "unknown";
    if (visibility === "clear") return undefined;
    return errorResult(
      visibility === "shown"
        ? "This page contains a held secret that a picture could show, so the tool was not called. Use take_snapshot, which masks it. Pictures work again once the value is gone from the page, for example after the form is submitted or the page is reloaded."
        : "AgentLink could not check whether this would show a held secret, so the tool was not called. Use take_snapshot, which masks held values, or ask the user to look at the page.",
      { status: "secret_may_be_visible", tool },
    );
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    if (!this.isEnabled()) {
      return errorResult(
        "Secret handling is turned off (agentlink.secrets.enabled).",
      );
    }
    if (context.isBackground) {
      return errorResult(
        "Background agents cannot use held secrets. Report what is needed so the main chat can do it.",
      );
    }
    try {
      switch (toolName) {
        case "secret_capture":
          return await this.capture(params, context);
        case "secret_send":
          return await this.send(params, context);
        case "secret_list":
          return await this.list(params, context);
        default:
          return errorResult(`Unknown secret tool: ${toolName}`);
      }
    } catch (error) {
      if (error instanceof SecretClipboardError) {
        return errorResult(error.message);
      }
      // An unexpected error could quote a value that is not held yet.
      return errorResult(
        "The secret tool failed unexpectedly. Call secret_list to see what is held.",
      );
    }
  }

  private async capture(
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    const name = requireString(params.name, "name");
    // Held until the value is stored, so a show-once value always has a place.
    const release = await this.clipboard.reserve(name);
    try {
      return await this.captureReserved(name, params, context);
    } finally {
      release();
    }
  }

  private async captureReserved(
    name: string,
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    const prefix = parsePrefix(params.expect_prefix);
    const replace = params.replace === true;
    const existing = await this.clipboard.get(name);
    if (existing && !replace) {
      throw new SecretClipboardError(
        `A secret named ${name} is already held. Use another name, or set replace to true.`,
      );
    }
    const replaces = existing !== undefined;

    const hold = async (captured: CapturedSecret): Promise<ToolResult> => {
      const { summary, persisted } = await this.clipboard.put({
        name,
        value: captured.value,
        source: captured.source,
        replace,
      });
      return jsonResult({
        status: "held",
        ...describeSecret(summary),
        ...(prefix === undefined
          ? {}
          : { has_expected_prefix: captured.value.startsWith(prefix) }),
        ...(persisted
          ? {}
          : {
              warning:
                "The value could not be saved to secure storage, so it will be lost when VS Code reloads. Send it where it belongs now.",
            }),
        ...captured.fields,
        ...(await captured.afterHold?.()),
      });
    };

    let captured: CapturedSecret;
    switch (params.source) {
      case "generate": {
        const format = (params.format ?? "base64url") as GeneratedSecretFormat;
        const length = Number(params.length ?? 32);
        const value = generateSecretValue(format, length);
        let fields: Record<string, unknown> = {};
        if (existing && !existing.deliveredAt) {
          const approval = await this.approveLoss(
            [existing],
            "Replace",
            context,
          );
          if (!approval.approved) return rejected(approval);
          fields = approval.fields;
        }
        captured = {
          value,
          source: `generated (${format}, ${length} ${format === "alphanumeric" ? "characters" : "bytes"})`,
          fields,
        };
        break;
      }
      case "user": {
        const value = await this.options.promptForSecret({
          name,
          replaces,
          agentMessage:
            typeof params.prompt === "string"
              ? visibleText(params.prompt).slice(0, 300)
              : undefined,
          signal: context.signal,
        });
        if (value === undefined) {
          return jsonResult({
            status: "cancelled_by_user",
            name,
            message:
              "The user closed the private input box. Nothing was stored. Do not ask them to paste the value in chat.",
          });
        }
        captured = { value, source: "entered by the user", fields: {} };
        break;
      }
      case "command": {
        const outcome = await this.captureFromCommand(
          name,
          params,
          existing,
          context,
        );
        if ("result" in outcome) return outcome.result;
        captured = outcome;
        break;
      }
      case "mcp": {
        const outcome = await this.captureFromMcp(
          name,
          params,
          existing,
          context,
        );
        if ("result" in outcome) return outcome.result;
        captured = outcome;
        break;
      }
      case "browser":
        return this.captureFromBrowser(
          name,
          params,
          prefix,
          existing,
          context,
          hold,
        );
      default:
        throw new SecretClipboardError(
          "source must be generate, user, command, mcp or browser",
        );
    }
    return hold(captured);
  }

  private async captureFromCommand(
    name: string,
    params: Record<string, unknown>,
    existing: HeldSecretSummary | undefined,
    context: SecretToolContext,
  ): Promise<CapturedSecret | { result: ToolResult }> {
    const field =
      params.json_field === undefined
        ? undefined
        : requireString(params.json_field, "json_field");
    const command = await this.prepare(
      await parseCommand(params, context.projectRoot, false),
    );
    const approval = await this.approve(
      {
        title: `Run a command and hold its output as ${name}?`,
        detail: [
          ...describeCommand(command),
          "",
          `Holds: ${field ? `the JSON field ${visibleText(field)} of its output` : "its whole output"}, without showing it to the agent`,
          ...describeReplacement(existing),
          ...describeReason(params.reason),
        ],
        acceptLabel: "Run and Hold",
      },
      context,
    );
    if (!approval.approved) return { result: rejected(approval) };
    if (await this.hasChanged(command)) {
      return { result: changedSinceApproval(approval.fields) };
    }

    const output = await this.run(command, context.signal);
    const failure = (message: string, details: Record<string, unknown> = {}) =>
      errorResult(message, {
        status: "not_held",
        name,
        ...details,
        ...approval.fields,
      });
    if (!succeeded(output)) {
      return {
        result: failure(
          `${describeFailure(output)} Nothing was stored. Its output and error text are not shown because they may contain the secret. Check things like sign-in status with a separate command that cannot print a secret.`,
          { exit_code: output.exitCode },
        ),
      };
    }
    if (output.truncated) {
      return { result: failure("The command's output was too large to hold.") };
    }
    let value = output.stdout.replace(/(?:\r?\n)+$/, "");
    if (field !== undefined) {
      const selected = readField(parseJson(value), field);
      if (selected === undefined) {
        return {
          result: failure(
            "The command succeeded, but its output was not JSON with text at json_field. Nothing was stored, and the output is not shown because it may contain the secret. If the command created a key, that key may now need to be revoked.",
          ),
        };
      }
      value = selected;
    }
    return {
      value,
      source: `output of: ${shorten(this.clipboard.mask(visibleText(command.command)))}`,
      fields: approval.fields,
    };
  }

  private async captureFromMcp(
    name: string,
    params: Record<string, unknown>,
    existing: HeldSecretSummary | undefined,
    context: SecretToolContext,
  ): Promise<CapturedSecret | { result: ToolResult }> {
    const { server, tool, input, card } = parseMcpCall(params);
    const field =
      params.json_field === undefined
        ? undefined
        : requireString(params.json_field, "json_field");
    if (PLACEHOLDER_START_PATTERN.test(JSON.stringify(input))) {
      throw new SecretClipboardError(
        "{{secret:name}} works only in secret_send. secret_capture would pass it on as plain text.",
      );
    }
    if (!context.useMcpTool) {
      throw new SecretClipboardError("MCP tools are not available here.");
    }
    const refusal = await this.refusePausedBrowser(server, context);
    if (refusal) return { result: refusal };

    return context.useMcpTool(
      server,
      tool,
      async (call): Promise<CapturedSecret | { result: ToolResult }> => {
        const approval = await this.approve(
          {
            title: `Call an MCP tool and hold its result as ${name}?`,
            detail: [
              ...card,
              "",
              `Holds: ${field ? `the field ${visibleText(field)} of its result` : "its whole result"}, without showing any of the result to the agent`,
              ...(field
                ? [
                    "If that field is missing or unusable, holds the whole result instead if it can, so a value shown only once is not lost.",
                  ]
                : []),
              ...describeReplacement(existing),
              ...describeReason(params.reason),
            ],
            acceptLabel: "Call and Hold",
          },
          context,
        );
        if (!approval.approved) return { result: rejected(approval) };

        const output = await this.browserReads.trackUnlessPaused(server, () =>
          call(input),
        );
        if (!output) {
          return {
            result: errorResult(
              "The request ended, or the MCP server changed or was paused while approval was pending, so the tool was not called.",
              { status: "changed_since_approval", ...approval.fields },
            ),
          };
        }
        // Only a reply from the server has mcpMeta. Without this check, a
        // host error such as "not connected" would be held as the secret.
        if (output.isError || !output.mcpMeta) {
          return {
            result: errorResult(
              "The MCP call did not succeed, or its result is unknown. Nothing was stored. Its error text is not shown because it may contain the secret. Check the connection with find_mcp_tools. If the tool creates a key, check whether one was created before calling it again.",
              {
                status: "not_held",
                name,
                ...(output.error ? { error_kind: output.error.kind } : {}),
                ...approval.fields,
              },
            ),
          };
        }

        const source = `result of the MCP tool ${shorten(this.clipboard.mask(visibleText(`${server}.${tool}`)))}`;
        const selected =
          field === undefined ? undefined : readMcpField(output, field);
        if (selected !== undefined && canHold(selected)) {
          return { value: selected, source, fields: approval.fields };
        }
        const extract = `To hold one field of it, call secret_capture with another name, source command, a command that copies standard input to standard output such as cat, secrets set to ${name}, and json_field.`;
        const value = mcpTextBlocks(output).join("\n");
        if (!canHold(value)) {
          return {
            result: errorResult(
              "The MCP call succeeded, but its result could not be held: it is too short, too long or not text. Nothing was stored, and the result is not shown because it may contain the secret. If the tool created a key, do not call it again: that key may need to be revoked first.",
              { status: "not_held", name, ...approval.fields },
            ),
          };
        }
        const isJson = typeof parseJson(value) === "object";
        return {
          value,
          source: `whole ${source}`,
          fields: {
            ...(field !== undefined
              ? {
                  status: "field_not_found",
                  message: `The call succeeded, but json_field did not match one usable text value, so the whole result is held as ${name} instead. Do not call the tool again if it creates a key, and do not send this value as if it were the key. ${isJson ? extract : "It is not JSON, so extract the key with a command that receives it through stdin and prints only the key."}`,
                }
              : isJson
                ? { note: `The held value is JSON. ${extract}` }
                : {}),
            ...approval.fields,
          },
        };
      },
    );
  }

  /** Stores the value with `hold` while the agent cannot read the browser. */
  private async captureFromBrowser(
    name: string,
    params: Record<string, unknown>,
    prefix: string | undefined,
    existing: HeldSecretSummary | undefined,
    context: SecretToolContext,
    hold: (captured: CapturedSecret) => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const { server, ...target } = parseCaptureTarget(params.browser);
    const timeoutMs = parseTimeout(params, DEFAULT_BROWSER_TIMEOUT_SECONDS);
    if (!context.useBrowser) {
      throw new SecretClipboardError("Browser tools are not available here.");
    }
    const refusal = await this.refusePausedBrowser(server, context);
    if (refusal) return refusal;

    const tools: SecretBrowserTool[] = ["evaluate_script", "take_snapshot"];
    if (target.clickUid) tools.push("click");
    const outcome = await context.useBrowser(server, tools, async (call) => {
      this.assertNotRecording(server, target.pageId);
      const describe = async () => {
        const found = await describeBrowserCapture(call, target);
        if (typeof found === "string") throw new SecretClipboardError(found);
        return found;
      };
      const description = await describe();
      if (!description) {
        throw new SecretClipboardError(
          "That page or element was not found. Take a new snapshot and use the page ID and uid from it.",
        );
      }
      const approval = await this.approve(
        {
          title: `Take a secret from a web page and hold it as ${name}?`,
          detail: [
            ...describeCapture(description, target, server),
            ...describeReplacement(existing),
            ...describeReason(params.reason),
          ],
          acceptLabel: target.clickUid ? "Click and Hold" : "Hold",
        },
        context,
      );
      if (!approval.approved) return rejected(approval);
      if (this.browserReads.getPause(server)) {
        return errorResult(
          "Another capture from this browser started first, so nothing was clicked or taken. Try again.",
          { status: "browser_reads_paused", ...approval.fields },
        );
      }

      // From the click until the value is held and masked, a page read could
      // show it. Any way out of here that is not clearly safe stays paused.
      let isSafe = true;
      try {
        const pause = await this.browserReads.pause(
          server,
          description.pageUrl,
        );
        if (pause !== "ready") {
          return errorResult(
            pause === "busy"
              ? "Another browser call did not finish, so nothing was clicked or taken. Try again when it has ended."
              : "VS Code could not save that this browser is paused, so nothing was clicked or taken. Ask the user to enter the value with source user.",
            { status: "not_held", name, ...approval.fields },
          );
        }
        this.assertNotRecording(server, target.pageId);
        if (JSON.stringify(await describe()) !== JSON.stringify(description)) {
          return changedSinceApproval(approval.fields);
        }

        isSafe = false;
        const taken = await takeBrowserValue(call, target, description, {
          timeoutMs,
          prefix,
          signal: context.signal,
        });
        await releaseBrowserCopy(call, target);
        if (taken.status === "not_started") {
          isSafe = true;
          return errorResult(taken.message, {
            status: "not_held",
            name,
            ...approval.fields,
          });
        }
        const notHeld = (message: string) =>
          errorResult(
            `${message} Nothing was stored. ${target.clickUid ? "The click may still have created a key, so do not repeat it. " : ""}${PAUSED_ADVICE} If the page shows the secret, offer to hold it with source user, so they can copy it into the private input box before confirming.`,
            {
              status: "not_held",
              name,
              browser_reads: "paused",
              ...approval.fields,
            },
          );
        if (taken.status === "failed") return notHeld(taken.message);
        if (!canHold(taken.value)) {
          return notHeld("The value is too short or too long to hold.");
        }

        return await hold({
          value: taken.value,
          source: `web page at ${parseUrl(description.pageUrl)?.origin ?? "an unknown site"}`,
          fields: {
            ...(taken.wasShown
              ? {
                  exposure:
                    "The page was already displaying this value. If an earlier page read or screenshot included it, tell the user it was exposed and recommend replacing it.",
                }
              : {}),
            ...approval.fields,
          },
          afterHold: async () => {
            const problem = await maskBrowserValue(
              call,
              target,
              taken,
              `[secret:${name}]`,
              (text) => this.clipboard.mask(text),
            );
            isSafe = problem === undefined;
            return isSafe
              ? {
                  browser_reads: "resumed",
                  message:
                    "The value is hidden on the page, and browser tools work again.",
                }
              : {
                  browser_reads: "paused",
                  message: `The value is held, so do not take it again. ${problem} ${PAUSED_ADVICE}`,
                };
          },
        });
      } finally {
        if (isSafe) await this.browserReads.resume(server);
        else this.browserReads.keepPaused(server);
      }
    });
    return "result" in outcome ? outcome.result : outcome;
  }

  private assertNotRecording(server: string, pageId: number): void {
    const recording = this.recordings
      .get(server)
      ?.find((item) => item.showsAnyPage || item.pageId === pageId);
    if (!recording) return;
    const endTool = RECORDING_TOOLS.get(recording.tool);
    const page =
      recording.pageId === undefined ? "" : ` for page ${recording.pageId}`;
    throw new SecretClipboardError(
      `The browser is being recorded, which could show the secret. ${endTool ? `Call ${endTool}${page}` : `Wait for ${recording.tool} to finish`} first.`,
    );
  }

  private async send(
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    const sends = Array.isArray(params.sends) ? params.sends : [];
    if (sends.length === 0 || sends.length > MAX_SENDS) {
      throw new SecretClipboardError(
        `sends must list from 1 to ${MAX_SENDS} commands, MCP calls or browser fields`,
      );
    }
    const outcome = await this.withSends(
      sends.map((item) => (item ?? {}) as Record<string, unknown>),
      context,
      (prepared) => this.approveAndSend(prepared, params.reason, context),
    );
    return "result" in outcome ? outcome.result : outcome;
  }

  /** Nested, so every MCP server stays available until the last send ends. */
  private async withSends(
    items: readonly Record<string, unknown>[],
    context: SecretToolContext,
    use: (sends: readonly PreparedSend[]) => Promise<ToolResult>,
    prepared: readonly PreparedSend[] = [],
  ): Promise<ToolResult | { result: ToolResult }> {
    const item = items[prepared.length];
    if (!item) return use(prepared);
    const next = (send: PreparedSend) =>
      this.withSends(items, context, use, [...prepared, send]);

    const isMcp = item.server !== undefined || item.tool !== undefined;
    const isBrowser = item.browser_field !== undefined;
    const isCommand = item.command !== undefined;
    if ([isMcp, isBrowser, isCommand].filter(Boolean).length !== 1) {
      throw new SecretClipboardError(
        "Each send needs exactly one of: command, server and tool, or browser_field",
      );
    }
    if (isBrowser) {
      if (item.secrets !== undefined || item.input !== undefined) {
        throw new SecretClipboardError(
          "A browser send takes only browser_field, with the secret's name inside it",
        );
      }
      if (!context.useBrowser) {
        throw new SecretClipboardError("Browser tools are not available here.");
      }
      const target = parseBrowserTarget(item.browser_field);
      const refusal = await this.refusePausedBrowser(target.server, context);
      if (refusal) return { result: refusal };
      return context.useBrowser(
        target.server,
        ["evaluate_script", "fill", "take_snapshot"],
        async (call) => next(await this.prepareBrowserSend(target, call)),
      );
    }
    if (isCommand) {
      const command = await parseCommand(item, context.projectRoot, true);
      return next(await this.prepareCommandSend(command, context));
    }
    if (item.secrets !== undefined) {
      throw new SecretClipboardError(
        "An MCP send has no secrets list. Write {{secret:name}} in input where each value belongs.",
      );
    }
    if (!context.useMcpTool) {
      throw new SecretClipboardError("MCP tools are not available here.");
    }
    const target = parseMcpCall(item);
    return context.useMcpTool(target.server, target.tool, async (call) =>
      next(await this.prepareMcpSend(target, call)),
    );
  }

  private async prepareCommandSend(
    parsed: SecretCommand,
    context: SecretToolContext,
  ): Promise<PreparedSend> {
    const command = await this.prepare(parsed);
    return {
      kind: "command",
      delivers: true,
      values: command.values,
      card: describeCommand(command),
      grantKey: command.grantKey,
      hasChanged: () => this.hasChanged(command),
      run: async () => {
        const output = await this.run(command, context.signal);
        const ok = succeeded(output);
        return {
          status: ok
            ? "succeeded"
            : output.started && (output.timedOut || output.cancelled)
              ? "unknown"
              : "failed",
          fields: {
            exit_code: output.exitCode,
            ...(ok ? {} : { message: describeFailure(output) }),
            ...this.maskedOutput(output),
          },
        };
      },
    };
  }

  private async prepareMcpSend(
    { server, tool, input, card }: McpCallTarget,
    call: SecretMcpCall,
  ): Promise<PreparedSend> {
    const names = placeholderNames(input);
    if (names.length === 0) {
      throw new SecretClipboardError(
        "An MCP send needs {{secret:name}} in at least one text argument",
      );
    }
    const { values, sources } = await this.readValues(names);
    return {
      kind: "MCP tool",
      delivers: true,
      values,
      card: [
        ...card,
        "Receives:",
        ...names.map(
          (name) =>
            `- ${name} in place of {{secret:${name}}} (${sources.get(name)})`,
        ),
        "⚠ The server gets the real value. AgentLink cannot control where it stores or sends it.",
      ],
      // The same call can have a different effect each time.
      grantKey: undefined,
      hasChanged: () => this.haveValuesChanged(values),
      run: async () => {
        const output = await call(fillPlaceholders(input, values));
        if (!output) {
          return {
            status: "not_run",
            fields: {
              server,
              tool,
              message:
                "The request ended or the MCP server changed after approval, so the tool was not called.",
            },
          };
        }
        // Only a reply from the server has mcpMeta. Anything else, such as a
        // timeout, does not say whether the server acted on the call.
        const status = !output.mcpMeta
          ? "unknown"
          : output.isError
            ? "failed"
            : "succeeded";
        const text = lastChars(
          this.clipboard.mask(mcpTextBlocks(output).join("\n")),
        );
        return {
          status,
          fields: {
            server,
            tool,
            ...(status === "failed"
              ? { message: "The MCP tool reported an error." }
              : status === "unknown"
                ? {
                    message:
                      "No usable reply came from the MCP server, so the tool may or may not have run.",
                  }
                : {}),
            ...(text ? { output: text } : {}),
            // A picture cannot be masked.
            ...(output.content.some((block) => block.type === "image")
              ? { images: "Withheld because they could show the secret." }
              : {}),
          },
        };
      },
    };
  }

  private async haveValuesChanged(
    values: SecretValues["values"],
  ): Promise<boolean> {
    for (const [name, { id }] of values) {
      if ((await this.clipboard.read(name))?.id !== id) return true;
    }
    return false;
  }

  private async prepareBrowserSend(
    { server, pageId, uid, secret }: BrowserTarget,
    call: SecretBrowserCall,
  ): Promise<PreparedSend> {
    const { values, sources } = await this.readValues([secret]);
    const { value } = values.get(secret)!;
    this.assertNotRecording(server, pageId);
    const field = await describeBrowserField(call, pageId, uid);
    if (!field) {
      throw new SecretClipboardError(
        "That page or field was not found. Take a new snapshot and use the page ID and uid from it.",
      );
    }
    assertFieldFits(field, value);
    const identity = JSON.stringify(field);
    return {
      kind: "browser field",
      delivers: false,
      values,
      card: describeField(field, server, secret, sources.get(secret)!),
      // Another page or field could be behind the same IDs next time.
      grantKey: undefined,
      hasChanged: async () => {
        if (await this.haveValuesChanged(values)) return true;
        const current = await describeBrowserField(call, pageId, uid);
        return JSON.stringify(current) !== identity;
      },
      run: async () => {
        this.assertNotRecording(server, pageId);
        const outcome =
          (await this.browserReads.trackUnlessPaused(server, () =>
            fillBrowserField(call, pageId, uid, value),
          )) ?? "not_run";
        return {
          status:
            outcome === "filled"
              ? "succeeded"
              : outcome === "rejected"
                ? "failed"
                : outcome,
          fields: {
            page: this.clipboard.mask(visibleText(field.pageUrl)),
            message: FILL_MESSAGES[outcome],
          },
        };
      },
    };
  }

  private async approveAndSend(
    sends: readonly PreparedSend[],
    reason: unknown,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    const granted = this.grants.get(context.sessionId);
    const grantKeys = sends.flatMap(({ grantKey }) => grantKey ?? []);
    const canGrant = grantKeys.length === sends.length;
    let fields: Record<string, unknown> = {};
    if (!canGrant || !grantKeys.every((key) => granted?.has(key))) {
      const names = new Set(sends.flatMap(({ values }) => [...values.keys()]));
      const kinds = new Set(sends.map(({ kind }) => kind));
      const kind = kinds.size === 1 ? sends[0]!.kind : "destination";
      const destination =
        sends.length > 1
          ? `${sends.length} ${kind}s`
          : `${kind === "MCP tool" ? "an" : "a"} ${kind}`;
      const approval = await this.approve(
        {
          title: `Send ${names.size === 1 ? `the secret ${[...names][0]}` : `${names.size} secrets`} to ${destination}?`,
          detail: [
            ...sends.flatMap((send, index) => [
              ...(sends.length > 1
                ? [
                    `${index > 0 ? "\n" : ""}${send.kind[0]!.toUpperCase()}${send.kind.slice(1)} (${index + 1} of ${sends.length})`,
                  ]
                : []),
              ...send.card,
            ]),
            ...describeReason(reason),
            ...(canGrant
              ? [
                  "",
                  "Allow for Session also covers later sends in this chat of the same secrets to exactly the same commands. It asks again if a value or a file listed above changes, but cannot detect changes to other files a command loads.",
                ]
              : []),
          ],
          acceptLabel: "Send",
          ...(canGrant ? { sessionLabel: "Allow for Session" } : {}),
        },
        context,
      );
      if (!approval.approved) return rejected(approval);
      fields = approval.fields;
      if (approval.forSession) {
        const grants = granted ?? new Set<string>();
        for (const key of grantKeys) grants.add(key);
        this.grants.set(context.sessionId, grants);
      }
      for (const send of sends) {
        if (await send.hasChanged()) return changedSinceApproval(fields);
      }
    }

    const results: Record<string, unknown>[] = [];
    let stopped = false;
    for (const send of sends) {
      const secrets = [...send.values.keys()];
      if (stopped) {
        results.push({ secrets, status: "not_run" });
        continue;
      }
      // An earlier send may have edited this one's script, or taken long
      // enough for a value to expire.
      if (await send.hasChanged()) {
        stopped = true;
        results.push({
          secrets,
          status: "not_run",
          message:
            "A secret, file or browser field this send uses changed after approval. Call secret_send again for the remaining sends.",
        });
        continue;
      }
      const outcome = await send.run();
      stopped = outcome.status !== "succeeded";
      if (!stopped && send.delivers) {
        for (const [name, { id }] of send.values) {
          await this.clipboard.markDelivered(name, id);
        }
      }
      results.push({ secrets, status: outcome.status, ...outcome.fields });
    }
    const payload = {
      status: stopped ? "incomplete" : "sent",
      results,
      note: stopped
        ? "The values are still held. For an unknown result, check the destination before sending again."
        : "Every send reported success. Confirm at the destination without printing the value, for example by listing its name or version. The values are still held until discarded or expired.",
      ...fields,
    };
    return stopped
      ? errorResult("Not every send succeeded.", payload)
      : jsonResult(payload);
  }

  private async list(
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    if ((params.action ?? "list") === "list") {
      return jsonResult({
        secrets: (await this.clipboard.list()).map(describeSecret),
      });
    }
    const names = Array.isArray(params.names) ? params.names.map(String) : [];
    if (names.length === 0) {
      throw new SecretClipboardError("names is required to discard secrets");
    }
    const held: HeldSecretSummary[] = [];

    for (const name of new Set(names)) {
      assertSecretName(name);
      const secret = await this.clipboard.get(name);
      if (!secret) throw notHeld(name);
      held.push(secret);
    }
    let fields: Record<string, unknown> = {};
    const unsent = held.filter((secret) => !secret.deliveredAt);
    if (unsent.length > 0) {
      const approval = await this.approveLoss(unsent, "Discard", context);
      if (!approval.approved) return rejected(approval);
      fields = approval.fields;
    }
    const discarded: string[] = [];
    const kept: string[] = [];
    for (const { name, id } of held) {
      const removed = await this.clipboard.discard(name, id);
      (removed ? discarded : kept).push(name);
    }
    return jsonResult({
      status: "discarded",
      names: discarded,
      ...(kept.length > 0 ? { expired_or_replaced: kept } : {}),
      ...fields,
    });
  }

  /** AgentLink may hold the only copy of a value that was never sent. */
  private approveLoss(
    secrets: readonly HeldSecretSummary[],
    action: "Discard" | "Replace",
    context: SecretToolContext,
  ): Promise<ApprovalOutcome> {
    return this.approve(
      {
        title: `${action} ${secrets.length === 1 ? `the held secret ${secrets[0]!.name}` : `${secrets.length} held secrets`}?`,
        detail: [
          "These have not been sent anywhere by AgentLink, so this may be the only copy:",
          ...secrets.map(({ name, source }) => `- ${name} (${source})`),
        ],
        acceptLabel: action,
      },
      context,
    );
  }

  /**
   * Always asks a person. Approve for Me and saved command rules do not apply
   * because this never goes through their reviewers.
   */
  private async approve(
    request: {
      title: string;
      detail: readonly string[];
      acceptLabel: string;
      sessionLabel?: string;
      rejectLabel?: string;
    },
    context: ApprovalContext,
  ): Promise<ApprovalOutcome & { readonly forSession: boolean }> {
    if (!context.onApprovalRequest) {
      return { approved: false, forSession: false, fields: {} };
    }
    const choices = [
      { label: request.acceptLabel, value: "accept", isPrimary: true },
      ...(request.sessionLabel
        ? [{ label: request.sessionLabel, value: "accept-session" }]
        : []),
      { label: request.rejectLabel ?? "Deny", value: "reject", isDanger: true },
    ];
    const raw = await context.onApprovalRequest(
      {
        kind: "write",
        title: request.title,
        // A command can itself contain a held value the agent obtained earlier.
        detail: this.clipboard.mask(request.detail.join("\n")),
        choices,
        writeChoices: choices,
      },
      context.sessionId,
    );
    const response = typeof raw === "string" ? { decision: raw } : raw;
    const forSession =
      request.sessionLabel !== undefined &&
      response.decision === "accept-session";
    return {
      approved: response.decision === "accept" || forSession,
      forSession,
      fields: {
        ...("followUp" in response && response.followUp
          ? { follow_up: response.followUp }
          : {}),
        ...("rejectionReason" in response && response.rejectionReason
          ? { reason: response.rejectionReason }
          : {}),
      },
    };
  }

  private async readValues(names: readonly string[]): Promise<SecretValues> {
    const values = new Map<string, { id: string; value: string }>();
    const sources = new Map<string, string>();
    for (const name of names) {
      const secret = await this.clipboard.read(name);
      const summary = await this.clipboard.get(name);
      if (!secret || !summary) throw notHeld(name);
      values.set(name, secret);
      sources.set(name, summary.source);
    }
    return { values, sources };
  }

  private async prepare(command: SecretCommand): Promise<PreparedCommand> {
    const { values, sources } = await this.readValues(
      command.inputs.map(({ name }) => name),
    );
    const files = await fingerprintFiles(command);
    const grantKey = JSON.stringify([
      command.command,
      command.cwd,
      command.inputs.map(({ name, as, envName }) => [
        name,
        values.get(name)!.id,
        as,
        envName,
      ]),
      [...files],
    ]);
    return { ...command, values, sources, files, grantKey };
  }

  /** A script or value can change while the approval card is open. */
  private async hasChanged(command: PreparedCommand): Promise<boolean> {
    try {
      return (await this.prepare(command)).grantKey !== command.grantKey;
    } catch (error) {
      // The secret expired or was discarded.
      if (error instanceof SecretClipboardError) return true;
      throw error;
    }
  }

  private run(
    command: PreparedCommand,
    signal: AbortSignal | undefined,
  ): Promise<PrivateCommandResult> {
    return runPrivateCommand({
      command: command.command,
      cwd: command.cwd,
      timeoutMs: command.timeoutMs,
      signal,
      inputs: command.inputs.map(({ name, as, envName }) => {
        const { value } = command.values.get(name)!;
        return as === "stdin"
          ? { as, value }
          : { as, envName: envName!, value };
      }),
    });
  }

  private maskedOutput(output: PrivateCommandResult): Record<string, unknown> {
    if (output.truncated) {
      return { output: "Withheld because it was too large to mask reliably." };
    }
    const stdout = lastChars(this.clipboard.mask(output.stdout));
    const stderr = lastChars(this.clipboard.mask(output.stderr));
    return {
      ...(stdout ? { stdout } : {}),
      ...(stderr ? { stderr } : {}),
    };
  }
}

function describeSecret(secret: HeldSecretSummary): Record<string, unknown> {
  const { looksMasked, surroundingWhitespace, multiline, sameAs } =
    secret.checks;
  const problems = [
    ...(looksMasked ? ["looks like a masked placeholder, not a value"] : []),
    ...(surroundingWhitespace ? ["starts or ends with whitespace"] : []),
    ...(multiline ? ["has more than one line"] : []),
    ...(sameAs.length > 0 ? [`same value as ${sameAs.join(", ")}`] : []),
  ];
  return {
    name: secret.name,
    source: secret.source,
    expires_at: new Date(secret.expiresAt).toISOString(),
    sent: secret.deliveredAt !== undefined,
    ...(problems.length > 0 ? { check: problems } : {}),
  };
}

function describeCommand(command: PreparedCommand): string[] {
  const fileNames = [...command.files.keys()];
  const exposed = command.inputs.filter((input) =>
    mayExposeAsArgument(command.command, input),
  );
  return [
    visibleText(command.command),
    `Folder: ${command.cwd}`,
    ...(command.inputs.length > 0
      ? [
          "Receives:",
          ...command.inputs.map(
            ({ name, as, envName }) =>
              `- ${name} ${
                as === "stdin"
                  ? "through standard input"
                  : as === "env"
                    ? `in the environment variable ${envName}`
                    : `in a temporary file named by ${envName}`
              } (${command.sources.get(name)})`,
          ),
        ]
      : []),
    ...(fileNames.length > 0
      ? [`Uses files: ${fileNames.map(visibleText).join(", ")}`]
      : []),
    "Runs privately with your normal access, outside the sandbox.",
    ...(exposed.length > 0
      ? [
          `⚠ ${exposed.map(({ name }) => name).join(", ")} may become part of a command line, which other programs on this computer can see.`,
        ]
      : []),
    ...(PRINTING_PATTERN.test(command.command)
      ? [
          "⚠ This may print or re-encode what it receives. AgentLink masks common encodings only.",
        ]
      : []),
  ];
}

function describeReplacement(
  existing: HeldSecretSummary | undefined,
): string[] {
  return existing
    ? [
        `⚠ Replaces the value already held as ${existing.name}${existing.deliveredAt ? "" : ", which has not been sent anywhere"}.`,
      ]
    : [];
}

function describeReason(reason: unknown): string[] {
  return typeof reason === "string" && reason.trim()
    ? ["", `Agent's reason: ${visibleText(reason.trim()).slice(0, 500)}`]
    : [];
}

function mayExposeAsArgument(command: string, input: SecretInput): boolean {
  if (input.as === "stdin") {
    return /\$\(\s*(?:cat|<)|`\s*cat|\bread\b|\bxargs\b/.test(command);
  }
  const reference = new RegExp(
    `\\$\\{?${input.envName}\\b|\\$env:${input.envName}\\b`,
    "i",
  );
  if (!reference.test(command)) return false;
  return input.as === "env" || /\$\(\s*(?:cat|<)|`\s*cat/.test(command);
}

async function parseCommand(
  params: Record<string, unknown>,
  projectRoot: string | undefined,
  needsSecret: boolean,
): Promise<SecretCommand> {
  const command = requireString(params.command, "command");
  if (PLACEHOLDER_START_PATTERN.test(command)) {
    throw new SecretClipboardError(
      "{{secret:name}} works only in the input of an MCP send. Give a command its secrets through the secrets list.",
    );
  }
  const cwd = path.resolve(
    projectRoot ?? os.homedir(),
    typeof params.cwd === "string" ? params.cwd : ".",
  );
  const isDirectory = await fs.stat(cwd).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isDirectory) {
    throw new SecretClipboardError(`cwd is not a folder: ${cwd}`);
  }
  const timeoutMs = parseTimeout(params, DEFAULT_TIMEOUT_SECONDS);
  const inputs = (Array.isArray(params.secrets) ? params.secrets : []).map(
    parseInput,
  );
  if (needsSecret && inputs.length === 0) {
    throw new SecretClipboardError("Each send needs at least one secret");
  }
  if (inputs.filter((input) => input.as === "stdin").length > 1) {
    throw new SecretClipboardError(
      "Only one secret can use stdin. Send the others as env or file.",
    );
  }
  const envNames = inputs.flatMap(({ envName }) =>
    envName === undefined
      ? []
      : // Windows treats names that differ only in case as the same variable.
        [process.platform === "win32" ? envName.toUpperCase() : envName],
  );
  if (new Set(envNames).size !== envNames.length) {
    throw new SecretClipboardError("Each env_name must be different");
  }
  return { command, cwd, timeoutMs, inputs };
}

function parseTimeout(
  params: Record<string, unknown>,
  defaultSeconds: number,
): number {
  const seconds = Number(params.timeout_seconds ?? defaultSeconds);
  if (!(seconds > 0 && seconds <= MAX_TIMEOUT_SECONDS)) {
    throw new SecretClipboardError(
      `timeout_seconds must be from 1 to ${MAX_TIMEOUT_SECONDS}`,
    );
  }
  return seconds * 1000;
}

function parseInput(item: unknown): SecretInput {
  const input = (item ?? {}) as Record<string, unknown>;
  const name = requireString(input.name, "secrets.name");
  assertSecretName(name);
  const as = input.as ?? "stdin";
  if (as !== "stdin" && as !== "env" && as !== "file") {
    throw new SecretClipboardError("secrets.as must be stdin, env or file");
  }
  if (as === "stdin") return { name, as, envName: undefined };
  const envName = input.env_name;
  if (typeof envName !== "string" || !ENV_NAME_PATTERN.test(envName)) {
    throw new SecretClipboardError(
      `env_name is required when a secret is sent as ${as}, and must be a valid environment variable name`,
    );
  }
  return { name, as, envName };
}

/** Hashes files the command names, so an edited script asks again. */
async function fingerprintFiles(
  command: SecretCommand,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const text = command.command;
  const words = new Set([
    ...(text.match(/[^\s'"`;|&<>()=]+/g) ?? []),
    // Whole shell words, for paths with quoted or escaped spaces in any part.
    ...(
      text.match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"`;|&<>()=\\])+/g) ?? []
    ).map((word) =>
      word.replace(
        /'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/g,
        (_match, single?: string, double?: string, escaped?: string) =>
          single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped ?? "",
      ),
    ),
  ]);
  for (const word of words) {
    const target = path.resolve(
      command.cwd,
      word.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/)/, os.homedir()),
    );
    const stats = await fs.stat(target).catch(() => undefined);
    if (!stats?.isFile()) continue;
    files.set(
      word,
      stats.size > MAX_FINGERPRINT_BYTES
        ? `${stats.size}:${stats.mtimeMs}`
        : await fs.readFile(target).then(
            (bytes) => createHash("sha256").update(bytes).digest("hex"),
            () => "unreadable",
          ),
    );
  }
  return files;
}

const FILL_MESSAGES = {
  filled:
    "The field has the exact value and shows dots. The page has not been submitted, so nothing is saved there yet and the secret still counts as unsent.",
  not_run:
    "The request ended, or the field or MCP server changed or was paused after approval, so the secret was not put in the page.",
  rejected:
    "The page did not keep the exact value covered with dots, so the field was emptied again. Ask the user to fill it.",
  unknown:
    "The field could not be read back. It may hold part of the secret, or the page may have moved on. Do not read the page until the user has checked it.",
} as const;

const PAUSED_ADVICE =
  "Browser tools are paused, because the page may show a secret. Tell the user to check the page. Your next browser call will ask them to confirm it is clear.";

function parseCaptureTarget(
  item: unknown,
): BrowserCaptureTarget & { readonly server: string } {
  const target = (item ?? {}) as Record<string, unknown>;
  const optional = (key: string) =>
    target[key] === undefined
      ? undefined
      : requireString(target[key], `browser.${key}`).trim();
  const server = requireString(target.server, "browser.server").trim();
  const pageId = Number(target.page_id ?? Number.NaN);
  if (!Number.isInteger(pageId)) {
    throw new SecretClipboardError("browser.page_id is required");
  }
  const clickUid = optional("click_uid");
  const valueUid = optional("value_uid");
  const valueSelector = optional("value_selector");
  if (valueUid !== undefined && valueSelector !== undefined) {
    throw new SecretClipboardError(
      "Give browser.value_uid or browser.value_selector, not both",
    );
  }
  if (!clickUid && !valueUid && !valueSelector) {
    throw new SecretClipboardError(
      "browser needs click_uid, value_uid or value_selector",
    );
  }
  return { server, pageId, clickUid, valueUid, valueSelector };
}

function describeCapture(
  { pageUrl, click, value }: BrowserCaptureDescription,
  { valueSelector }: BrowserCaptureTarget,
  server: string,
): string[] {
  const page = parseUrl(pageUrl);
  const frames = new Set(
    [click?.url, value?.url].filter(
      (url) => url !== undefined && url !== pageUrl,
    ),
  );
  const oneLine = (text: string) => visibleText(text).replace(/\s+/g, " ");
  const label = value && oneLine(value.label || value.name);
  return [
    `Site: ${page?.origin ?? "unknown"}`,
    `Page: ${visibleText(pageUrl)}`,
    ...[...frames].map((url) => `Frame inside it: ${visibleText(url!)}`),
    ...(click
      ? [
          `Clicks: ${click.label ? `"${oneLine(click.label)}"` : "an element with no label"}`,
        ]
      : []),
    `Takes: ${
      value
        ? `the value of ${label ? `"${label}"` : "an element with no label"} (${value.tag.toLowerCase()})`
        : valueSelector !== undefined
          ? `the value at ${visibleText(valueSelector)}`
          : "what the click copies, or the one new key it shows on the page"
    }`,
    `Browser: MCP server ${visibleText(server)}`,
    "",
    "The agent cannot use this browser until the value is held and hidden on the page. If that fails, it stays paused until you confirm the page is clear. Labels come from the page, so check the site.",
    ...[...frames].flatMap((url) => {
      const frame = parseUrl(url!);
      return frame?.origin === page?.origin
        ? []
        : [
            `⚠ Part of this is in a frame from a different site: ${frame?.origin ?? "unknown"}`,
          ];
    }),
    ...(page && !isPrivateConnection(page)
      ? ["⚠ The connection to this page is not encrypted."]
      : []),
  ];
}

interface BrowserTarget {
  readonly server: string;
  readonly pageId: number;
  readonly uid: string;
  readonly secret: string;
}

function parseBrowserTarget(item: unknown): BrowserTarget {
  const target = (item ?? {}) as Record<string, unknown>;
  const pageId = Number(target.page_id ?? Number.NaN);
  if (!Number.isInteger(pageId)) {
    throw new SecretClipboardError("browser_field.page_id is required");
  }
  const secret = requireString(target.secret, "browser_field.secret");
  assertSecretName(secret);
  return {
    server: requireString(target.server, "browser_field.server").trim(),
    pageId,
    uid: requireString(target.uid, "browser_field.uid").trim(),
    secret,
  };
}

function describeField(
  field: BrowserField,
  server: string,
  secret: string,
  source: string,
): string[] {
  const page = parseUrl(field.pageUrl);
  const frame = parseUrl(field.url);
  const form = parseUrl(field.formUrl);
  const isInFrame = field.url !== field.pageUrl;
  const label = visibleText(field.label).replace(/\s+/g, " ");
  const name = visibleText(field.name).replace(/\s+/g, " ");
  const kind =
    field.tag === "TEXTAREA"
      ? "text area"
      : field.type === "password"
        ? "password field"
        : "text field";
  return [
    `Site: ${page?.origin ?? "unknown"}`,
    `Page: ${visibleText(field.pageUrl)}`,
    ...(isInFrame ? [`Frame inside it: ${visibleText(field.url)}`] : []),
    `Field: ${label ? `"${label}"` : "no label"} (${kind}${name ? `, named "${name}"` : ""})`,
    `Receives: ${secret} (${source})`,
    `Browser: MCP server ${visibleText(server)}`,
    "",
    "Fills the field but does not submit the page. The page can read the value as soon as it is filled. The field's label comes from the page, so check the site.",
    ...(isInFrame && frame?.origin !== page?.origin
      ? [
          `⚠ The field belongs to a different site: ${frame?.origin ?? "unknown"}`,
        ]
      : []),
    ...(form && form.origin !== frame?.origin
      ? [`⚠ Its form submits to a different site: ${form.origin}`]
      : []),
    ...([page, frame].some((url) => url && !isPrivateConnection(url))
      ? ["⚠ The connection to this page is not encrypted."]
      : []),
    ...(field.hasText ? ["⚠ Replaces what is already in the field."] : []),
  ];
}

function parseUrl(url: string): URL | undefined {
  return URL.canParse(url) ? new URL(url) : undefined;
}

function isPrivateConnection({ protocol, hostname }: URL): boolean {
  return (
    protocol !== "http:" ||
    /^(?:localhost|127(?:\.\d+){3}|\[::1\])$|\.localhost$/.test(hostname)
  );
}

interface McpCallTarget {
  readonly server: string;
  readonly tool: string;
  readonly input: Record<string, unknown>;
  /** The exact call, for the approval card. */
  readonly card: readonly string[];
}

function parseMcpCall(params: Record<string, unknown>): McpCallTarget {
  const server = requireString(params.server, "server").trim();
  const tool = requireString(params.tool, "tool").trim();
  const input = params.input ?? {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new SecretClipboardError("input must be an object");
  }
  const inputText = JSON.stringify(input, null, 2);
  if (inputText.length > MAX_MCP_INPUT_CHARS) {
    throw new SecretClipboardError(
      "input is too long to show on the approval card",
    );
  }
  return {
    server,
    tool,
    input: input as Record<string, unknown>,
    card: [
      `Server: ${visibleText(server)}`,
      `Tool: ${visibleText(tool)}`,
      `Arguments: ${visibleText(inputText)}`,
    ],
  };
}

/** Lists the secrets named in text values, refusing any that would not fill. */
function placeholderNames(input: unknown): string[] {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const rest = value.replace(
        PLACEHOLDER_PATTERN,
        (_match, name: string) => {
          assertSecretName(name);
          names.add(name);
          return " ";
        },
      );
      if (PLACEHOLDER_START_PATTERN.test(rest)) {
        throw new SecretClipboardError(
          "A placeholder in input is misspelled. Write it exactly as {{secret:name}}.",
        );
      }
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (PLACEHOLDER_START_PATTERN.test(key)) {
          throw new SecretClipboardError(
            "{{secret:name}} can be used in argument values, not argument names",
          );
        }
        visit(entry);
      }
    }
  };
  visit(input);
  return [...names];
}

/** Fills in one pass, so a value that looks like a placeholder stays as is. */
function fillPlaceholders(
  input: Record<string, unknown>,
  values: SecretValues["values"],
): Record<string, unknown> {
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(
        PLACEHOLDER_PATTERN,
        (_match, name: string) => values.get(name)!.value,
      );
    }
    if (Array.isArray(value)) return value.map(fill);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, fill(entry)]),
    );
  };
  return fill(input) as Record<string, unknown>;
}

function mcpTextBlocks(result: ToolResult): string[] {
  return result.content.flatMap((block) =>
    block.type === "text" ? [block.text] : [],
  );
}

function canHold(value: string): boolean {
  try {
    assertSecretValue(value);
    return true;
  } catch {
    return false;
  }
}

/** Structured content first, then JSON text, which must agree on one value. */
function readMcpField(result: ToolResult, field: string): string | undefined {
  const structured = readField(result.data, field);
  if (structured !== undefined) return structured;
  const found = new Set(
    mcpTextBlocks(result)
      .map((text) => readField(parseJson(text), field))
      .filter((value) => value !== undefined),
  );
  return found.size === 1 ? [...found][0] : undefined;
}

/** Undefined when the text is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readField(root: unknown, field: string): string | undefined {
  let current = root;
  for (const key of field.split(".")) {
    if (
      typeof current !== "object" ||
      current === null ||
      !Object.hasOwn(current, key)
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : undefined;
}

function parsePrefix(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value || value.length > MAX_PREFIX_LENGTH) {
    throw new SecretClipboardError(
      `expect_prefix must be from 1 to ${MAX_PREFIX_LENGTH} characters`,
    );
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new SecretClipboardError(`${field} is required`);
  }
  return value;
}

function succeeded(output: PrivateCommandResult): boolean {
  return output.exitCode === 0 && !output.timedOut && !output.cancelled;
}

function describeFailure(output: PrivateCommandResult): string {
  if (!output.started) {
    return output.cancelled
      ? "The command was cancelled before it started."
      : "The command could not be started.";
  }
  if (output.timedOut)
    return "The command timed out, so its result is unknown.";
  if (output.cancelled) {
    return "The command was stopped, so its result is unknown.";
  }
  return output.exitCode === null
    ? "The command was ended by a signal."
    : `The command failed with exit code ${output.exitCode}.`;
}

function rejected(approval: ApprovalOutcome): ToolResult {
  return jsonResult({ status: "rejected_by_user", ...approval.fields });
}

function changedSinceApproval(fields: Record<string, unknown>): ToolResult {
  return errorResult(
    "A secret, file or browser field in use changed while approval was pending, so nothing was run. Call the tool again to ask about the current version.",
    { status: "changed_since_approval", ...fields },
  );
}

function notHeld(name: string): SecretClipboardError {
  return new SecretClipboardError(
    `No secret named ${name} is held. It may have expired. Call secret_list to see the names.`,
  );
}

/** Shows characters that could hide or reorder text on an approval card. */
function visibleText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === "\n" || character === "\t"
      ? character
      : `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

function shorten(command: string): string {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length > MAX_SOURCE_COMMAND_CHARS
    ? `${line.slice(0, MAX_SOURCE_COMMAND_CHARS)}…`
    : line;
}

function lastChars(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_OUTPUT_CHARS
    ? `…${trimmed.slice(-MAX_OUTPUT_CHARS)}`
    : trimmed;
}
