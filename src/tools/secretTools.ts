import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import {
  assertSecretName,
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

export const SECRET_TOOL_NAMES: ReadonlySet<string> = new Set([
  "secret_capture",
  "secret_send",
  "secret_list",
]);

const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_TIMEOUT_SECONDS = 600;
const MAX_OUTPUT_CHARS = 4000;

const MAX_SENDS = 20;
/** Keeps expect_prefix too short to be used to guess a value. */
const MAX_PREFIX_LENGTH = 12;
const MAX_FINGERPRINT_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_COMMAND_CHARS = 120;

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
}

export interface SecretToolContext {
  readonly sessionId: string;
  readonly isBackground: boolean;
  readonly projectRoot: string | undefined;
  readonly onApprovalRequest: OnApprovalRequest | undefined;
  readonly signal: AbortSignal | undefined;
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

/** A command with the values, sources and files it would use right now. */
interface PreparedCommand extends SecretCommand {
  readonly values: ReadonlyMap<string, { id: string; value: string }>;
  readonly sources: ReadonlyMap<string, string>;
  readonly files: ReadonlyMap<string, string>;
  /** Identifies exactly what an approval covers. */
  readonly grantKey: string;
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

  constructor(private readonly options: SecretToolHostOptions) {
    this.clipboard = options.clipboard;
  }

  isEnabled(): boolean {
    return this.options.isEnabled();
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

    let captured: {
      value: string;
      source: string;
      fields: Record<string, unknown>;
    };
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
      default:
        throw new SecretClipboardError(
          "source must be generate, user or command",
        );
    }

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
    });
  }

  private async captureFromCommand(
    name: string,
    params: Record<string, unknown>,
    existing: HeldSecretSummary | undefined,
    context: SecretToolContext,
  ): Promise<
    | { value: string; source: string; fields: Record<string, unknown> }
    | { result: ToolResult }
  > {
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
          ...(existing
            ? [
                `⚠ Replaces the value already held as ${name}${existing.deliveredAt ? "" : ", which has not been sent anywhere"}.`,
              ]
            : []),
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
      const selected = readJsonField(value, field);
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

  private async send(
    params: Record<string, unknown>,
    context: SecretToolContext,
  ): Promise<ToolResult> {
    const sends = Array.isArray(params.sends) ? params.sends : [];
    if (sends.length === 0 || sends.length > MAX_SENDS) {
      throw new SecretClipboardError(
        `sends must list from 1 to ${MAX_SENDS} commands`,
      );
    }
    const commands: PreparedCommand[] = [];
    for (const item of sends) {
      commands.push(
        await this.prepare(
          await parseCommand(
            (item ?? {}) as Record<string, unknown>,
            context.projectRoot,
            true,
          ),
        ),
      );
    }

    const granted = this.grants.get(context.sessionId);
    let fields: Record<string, unknown> = {};
    if (!commands.every(({ grantKey }) => granted?.has(grantKey))) {
      const names = new Set(
        commands.flatMap(({ inputs }) => inputs.map(({ name }) => name)),
      );
      const approval = await this.approve(
        {
          title:
            names.size === 1
              ? `Send the secret ${[...names][0]} to ${commands.length === 1 ? "a command" : `${commands.length} commands`}?`
              : `Send ${names.size} secrets to ${commands.length === 1 ? "a command" : `${commands.length} commands`}?`,
          detail: [
            ...commands.flatMap((command, index) => [
              ...(commands.length > 1
                ? [
                    `${index > 0 ? "\n" : ""}Command ${index + 1} of ${commands.length}`,
                  ]
                : []),
              ...describeCommand(command),
            ]),
            ...describeReason(params.reason),
            "",
            "Allow for Session also covers later sends in this chat of the same secrets to exactly the same commands. It asks again if a value or a file listed above changes, but cannot detect changes to other files a command loads.",
          ],
          acceptLabel: "Send",
          sessionLabel: "Allow for Session",
        },
        context,
      );
      if (!approval.approved) return rejected(approval);
      fields = approval.fields;
      if (approval.forSession) {
        const grants = granted ?? new Set<string>();
        for (const { grantKey } of commands) grants.add(grantKey);
        this.grants.set(context.sessionId, grants);
      }
      for (const command of commands) {
        if (await this.hasChanged(command)) return changedSinceApproval(fields);
      }
    }

    const results: Record<string, unknown>[] = [];
    let stopped = false;
    for (const command of commands) {
      const secrets = command.inputs.map(({ name }) => name);
      if (stopped) {
        results.push({ secrets, status: "not_run" });
        continue;
      }
      // An earlier command may have edited this one's script, or taken long
      // enough for a value to expire.
      if (await this.hasChanged(command)) {
        stopped = true;
        results.push({
          secrets,
          status: "not_run",
          message:
            "A secret or a file this command uses changed after approval. Call secret_send again for the remaining commands.",
        });
        continue;
      }
      const output = await this.run(command, context.signal);
      const ok = succeeded(output);
      stopped = !ok;
      if (ok) {
        for (const [name, { id }] of command.values) {
          await this.clipboard.markDelivered(name, id);
        }
      }
      results.push({
        secrets,
        status: ok
          ? "succeeded"
          : output.started && (output.timedOut || output.cancelled)
            ? "unknown"
            : "failed",
        exit_code: output.exitCode,
        ...(ok ? {} : { message: describeFailure(output) }),
        ...this.maskedOutput(output),
      });
    }
    const payload = {
      status: stopped ? "incomplete" : "sent",
      results,
      note: stopped
        ? "The values are still held. For an unknown result, check the destination before sending again."
        : "Each command exited successfully. Confirm at the destination without printing the value, for example by listing its name or version. The values are still held until discarded or expired.",
      ...fields,
    };
    return stopped
      ? errorResult("Not every command succeeded.", payload)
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
    },
    context: SecretToolContext,
  ): Promise<ApprovalOutcome & { readonly forSession: boolean }> {
    if (!context.onApprovalRequest) {
      return { approved: false, forSession: false, fields: {} };
    }
    const choices = [
      { label: request.acceptLabel, value: "accept", isPrimary: true },
      ...(request.sessionLabel
        ? [{ label: request.sessionLabel, value: "accept-session" }]
        : []),
      { label: "Deny", value: "reject", isDanger: true },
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

  private async prepare(command: SecretCommand): Promise<PreparedCommand> {
    const values = new Map<string, { id: string; value: string }>();
    const sources = new Map<string, string>();
    for (const { name } of command.inputs) {
      const secret = await this.clipboard.read(name);
      const summary = await this.clipboard.get(name);
      if (!secret || !summary) throw notHeld(name);
      values.set(name, secret);
      sources.set(name, summary.source);
    }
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
  const seconds = Number(params.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS);
  if (!(seconds > 0 && seconds <= MAX_TIMEOUT_SECONDS)) {
    throw new SecretClipboardError(
      `timeout_seconds must be from 1 to ${MAX_TIMEOUT_SECONDS}`,
    );
  }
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
  return { command, cwd, timeoutMs: seconds * 1000, inputs };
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

function readJsonField(text: string, field: string): string | undefined {
  let current: unknown;
  try {
    current = JSON.parse(text);
  } catch {
    return undefined;
  }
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
    "A secret or a file the command uses changed while approval was pending, so nothing was run. Call the tool again to ask about the current version.",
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
