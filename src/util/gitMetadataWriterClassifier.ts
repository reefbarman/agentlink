import { scanShellLexBoundaries, scanShellLexWords } from "./shellLex.js";

export type PredictableGitMetadataWriterSubcommand =
  | "init"
  | "add"
  | "apply"
  | "commit"
  | "rm"
  | "mv"
  | "branch"
  | "stash"
  | "restore"
  | "checkout"
  | "switch"
  | "merge"
  | "merge-tree"
  | "reset"
  | "remote"
  | "config"
  | "fetch"
  | "pull"
  | "rebase";

export interface GitMetadataWriterClassificationInput {
  readonly command: string;
  readonly hasEnvironmentOverrides: boolean;
  readonly hasInlineFiles: boolean;
}

export interface PredictableGitMetadataWriterClassification {
  readonly kind: "predictable_git_metadata_writer";
  readonly subcommands: readonly PredictableGitMetadataWriterSubcommand[];
}

const SUBCOMMANDS = new Set<PredictableGitMetadataWriterSubcommand>([
  "init",
  "add",
  "apply",
  "commit",
  "rm",
  "mv",
  "branch",
  "stash",
  "restore",
  "checkout",
  "switch",
  "merge",
  "merge-tree",
  "reset",
  "remote",
  "config",
  "fetch",
  "pull",
  "rebase",
]);

interface ParsedArguments {
  options: Map<string, string[]>;
  operands: string[];
  separatorIndex: number | undefined;
}

function hasUnsupportedShellSyntax(command: string): boolean {
  let quote: "single" | "double" | null = null;
  let escaped = false;
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (escaped) {
      if (character === "\n" || character === "\r") return true;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "single") {
      escaped = true;
      continue;
    }
    if (character === "'" && quote !== "double") {
      quote = quote === "single" ? null : "single";
      continue;
    }
    if (character === '"' && quote !== "single") {
      quote = quote === "double" ? null : "double";
      continue;
    }
    if (quote === "single") continue;
    if (character === "$" || character === "`" || character === "\0")
      return true;
    if (quote === "double") {
      if (character === "!") return true;
      continue;
    }
    if (
      character === "&" ||
      character === "|" ||
      character === ";" ||
      character === "<" ||
      character === ">" ||
      character === "(" ||
      character === ")" ||
      character === "*" ||
      character === "?" ||
      character === "[" ||
      character === "{" ||
      character === "\n" ||
      character === "\r" ||
      (character.charCodeAt(0) < 0x20 && character !== "\t")
    ) {
      return true;
    }
  }
  return escaped || quote !== null;
}

/**
 * An unquoted `&` that backgrounds a job. Redirections such as `2>&1`, `>&2`
 * and `&>` are not background operators.
 */
function hasBackgroundOperator(command: string): boolean {
  let quote: "single" | "double" | null = null;
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (character === "\\" && quote !== "single") {
      index++;
      continue;
    }
    if (character === "'" && quote !== "double") {
      quote = quote === "single" ? null : "single";
      continue;
    }
    if (character === '"' && quote !== "single") {
      quote = quote === "double" ? null : "double";
      continue;
    }
    if (quote || character !== "&") continue;
    const previous = command[index - 1];
    const next = command[index + 1];
    if (previous === ">" || previous === "<" || next === ">") continue;
    return true;
  }
  return false;
}

function decodeWord(raw: string): string | null {
  let decoded = "";
  let quote: "single" | "double" | null = null;
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (character === "\\" && quote !== "single") {
      const next = raw[++index];
      if (next === undefined || next === "\n" || next === "\r") return null;
      decoded += next;
      continue;
    }
    if (character === "'" && quote !== "double") {
      quote = quote === "single" ? null : "single";
      continue;
    }
    if (character === '"' && quote !== "single") {
      quote = quote === "double" ? null : "double";
      continue;
    }
    if (quote !== "single" && (character === "$" || character === "`")) {
      return null;
    }
    decoded += character;
  }
  return quote === null ? decoded : null;
}

function parseArguments(
  args: readonly string[],
  booleanOptions: ReadonlySet<string>,
  valueOptions: ReadonlySet<string>,
  allowInterleavedOptions = false,
): ParsedArguments | null {
  const options = new Map<string, string[]>();
  const operands: string[] = [];
  let separatorIndex: number | undefined;
  let operandsStarted = false;

  const record = (name: string, value = ""): void => {
    const values = options.get(name) ?? [];
    values.push(value);
    options.set(name, values);
  };

  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--") {
      if (separatorIndex !== undefined) return null;
      separatorIndex = operands.length;
      operandsStarted = true;
      continue;
    }
    if (
      argument.startsWith("-") &&
      argument !== "-" &&
      separatorIndex === undefined
    ) {
      if (operandsStarted && !allowInterleavedOptions) return null;
      const equals = argument.indexOf("=");
      const name = equals < 0 ? argument : argument.slice(0, equals);
      if (booleanOptions.has(name)) {
        if (equals >= 0) return null;
        record(name);
        continue;
      }
      if (!valueOptions.has(name)) return null;
      const value = equals >= 0 ? argument.slice(equals + 1) : args[++index];
      if (!value) return null;
      record(name, value);
      continue;
    }
    operandsStarted = true;
    operands.push(argument);
  }
  return { options, operands, separatorIndex };
}

function hasAny(
  options: Map<string, string[]>,
  names: readonly string[],
): boolean {
  return names.some((name) => options.has(name));
}

function classifyInit(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set(["-q", "--quiet"]),
    new Set(["-b", "--initial-branch", "--object-format", "--ref-format"]),
  );
  return Boolean(parsed && parsed.operands.length === 0);
}

function classifyAdd(args: readonly string[], allowPatch = false): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "-A",
      "--all",
      "-u",
      "--update",
      "--renormalize",
      "-N",
      "--intent-to-add",
      "--sparse",
      "-f",
      "--force",
      ...(allowPatch ? ["-p", "--patch"] : []),
    ]),
    new Set(),
  );
  return Boolean(
    parsed &&
    (parsed.operands.length > 0 ||
      hasAny(parsed.options, [
        "-A",
        "--all",
        "-u",
        "--update",
        "--renormalize",
      ])),
  );
}

function classifyApply(args: readonly string[], checkOnly = false): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "--cached",
      "--index",
      "--check",
      "--apply",
      "-R",
      "--reverse",
      "--recount",
      "--unidiff-zero",
      "--ignore-space-change",
      "--ignore-whitespace",
      "--allow-empty",
      "-v",
      "--verbose",
      "-q",
      "--quiet",
    ]),
    new Set(["--whitespace", "-p", "-C"]),
  );
  return Boolean(
    parsed &&
    hasAny(parsed.options, ["--cached", "--index"]) &&
    (parsed.options.has("--check") && !parsed.options.has("--apply")) ===
      checkOnly &&
    ["-p", "-C"].every((name) =>
      (parsed.options.get(name) ?? []).every((value) => /^\d+$/.test(value)),
    ) &&
    (parsed.options.get("--whitespace") ?? []).every((value) =>
      ["nowarn", "warn", "fix", "error", "error-all"].includes(value),
    ),
  );
}

function classifyCommit(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "-a",
      "--all",
      "--amend",
      "--no-edit",
      "--allow-empty",
      "--no-verify",
      "-s",
      "--signoff",
      "--no-gpg-sign",
      "-q",
      "--quiet",
      "-o",
      "--only",
    ]),
    new Set([
      "-m",
      "--message",
      "-F",
      "--file",
      "--author",
      "--date",
      "--cleanup",
    ]),
  );
  if (!parsed) return false;
  if (parsed.operands.length > 0 && parsed.separatorIndex === undefined)
    return false;
  // A message file must be a real path, never stdin.
  if (
    [
      ...(parsed.options.get("-F") ?? []),
      ...(parsed.options.get("--file") ?? []),
    ].some((value) => value === "-")
  )
    return false;
  const hasMessage = hasAny(parsed.options, [
    "-m",
    "--message",
    "-F",
    "--file",
  ]);
  return (
    hasMessage ||
    (parsed.options.has("--amend") && parsed.options.has("--no-edit"))
  );
}

function classifyRm(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "-r",
      // `git rm` takes the index lock before honouring a dry run, so it still
      // fails in the sandbox.
      "-n",
      "--dry-run",
      "--cached",
      "--ignore-unmatch",
      "--sparse",
      "-q",
      "--quiet",
    ]),
    new Set(),
  );
  return Boolean(parsed && parsed.operands.length > 0);
}

function classifyMv(args: readonly string[]): boolean {
  const parsed = parseArguments(args, new Set(["-k", "-n", "-v"]), new Set());
  return Boolean(parsed && parsed.operands.length >= 2);
}

function classifyBranch(args: readonly string[]): boolean {
  if (args.length === 0) return false;
  const operation = args[0];
  const operands = args.slice(1);
  const hasOnlyOperands = operands.every(
    (operand) => operand !== "--" && !operand.startsWith("-"),
  );
  if (["-d", "--delete"].includes(operation)) {
    return operands.length >= 1 && hasOnlyOperands;
  }
  if (["-m", "--move", "-c", "--copy"].includes(operation)) {
    return (operands.length === 1 || operands.length === 2) && hasOnlyOperands;
  }
  if (operation === "--unset-upstream")
    return operands.length <= 1 && hasOnlyOperands;
  if (operation === "--set-upstream-to") {
    return (operands.length === 1 || operands.length === 2) && hasOnlyOperands;
  }
  if (operation.startsWith("--set-upstream-to=")) {
    return (
      operation.length > "--set-upstream-to=".length &&
      operands.length <= 1 &&
      hasOnlyOperands
    );
  }
  const parsed = parseArguments(
    args,
    new Set(["--track", "--no-track"]),
    new Set(),
  );
  return Boolean(
    parsed && parsed.operands.length >= 1 && parsed.operands.length <= 2,
  );
}

function classifyStash(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  const operation = args[0];
  const rest = args.slice(1);
  if (operation === "push") {
    const parsed = parseArguments(
      rest,
      new Set([
        "-k",
        "--keep-index",
        "-S",
        "--staged",
        "-u",
        "--include-untracked",
        "-a",
        "--all",
        "-q",
        "--quiet",
      ]),
      new Set(["-m", "--message"]),
    );
    return Boolean(
      parsed &&
      (parsed.operands.length === 0 || parsed.separatorIndex !== undefined),
    );
  }
  if (operation === "pop" || operation === "apply") {
    const parsed = parseArguments(
      rest,
      new Set(["--index", "-q", "--quiet"]),
      new Set(),
    );
    return Boolean(parsed && parsed.operands.length <= 1);
  }
  if (operation === "drop") {
    const parsed = parseArguments(rest, new Set(["-q", "--quiet"]), new Set());
    return Boolean(parsed && parsed.operands.length <= 1);
  }
  if (operation === "branch") return rest.length === 1 || rest.length === 2;
  if (operation === "store") {
    const parsed = parseArguments(
      rest,
      new Set(["-q", "--quiet"]),
      new Set(["-m", "--message"]),
    );
    return Boolean(parsed && parsed.operands.length === 1);
  }
  return false;
}

function classifyRestore(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "-S",
      "--staged",
      "-W",
      "--worktree",
      "--ours",
      "--theirs",
      "--overlay",
      "--no-overlay",
    ]),
    new Set(["-s", "--source"]),
  );
  return Boolean(
    parsed && parsed.separatorIndex === 0 && parsed.operands.length > 0,
  );
}

function classifyCheckout(args: readonly string[]): boolean {
  if (args.length === 0) return false;
  if (args[0] === "-b") return args.length === 2 || args.length === 3;
  if (args[0] === "--detach") return args.length === 2;
  if (args[0] === "--ours" || args[0] === "--theirs") {
    return args[1] === "--" && args.length > 2;
  }
  const separator = args.indexOf("--");
  if (separator >= 0) {
    return (
      (separator === 0 ||
        (separator === 1 && !args[0].startsWith("-") && args[0] !== "-")) &&
      args.length > separator + 1
    );
  }
  if (args[0] === "--no-guess") return args.length === 2;
  return args.length === 1 && !args[0].startsWith("-");
}

function classifySwitch(args: readonly string[]): boolean {
  if (args.length === 0) return false;
  if (["-c", "--create"].includes(args[0]))
    return args.length === 2 || args.length === 3;
  if (args[0] === "--detach") return args.length === 2;
  if (args[0] === "--no-guess") return args.length === 2;
  return args.length === 1 && !args[0].startsWith("-");
}

function classifyMerge(args: readonly string[]): boolean {
  if (args.length === 1 && ["--abort", "--quit"].includes(args[0])) return true;
  const parsed = parseArguments(
    args,
    new Set([
      "--no-edit",
      "--ff",
      "--no-ff",
      "--ff-only",
      "--squash",
      "--no-squash",
      "--commit",
      "--no-commit",
      "--stat",
      "--no-stat",
      "--no-log",
      "--no-verify",
      "-q",
      "--quiet",
      "-v",
      "--verbose",
    ]),
    new Set(),
  );
  return Boolean(
    parsed &&
    parsed.operands.length > 0 &&
    (parsed.options.has("--no-edit") ||
      (parsed.options.has("--ff-only") &&
        !parsed.options.has("--ff") &&
        !parsed.options.has("--no-ff") &&
        parsed.operands.length === 1)),
  );
}

function classifyMergeTree(args: readonly string[]): boolean {
  const parsed = parseArguments(args, new Set(["--write-tree"]), new Set());
  return Boolean(
    parsed &&
    parsed.options.has("--write-tree") &&
    parsed.operands.length === 2,
  );
}

function classifyReset(args: readonly string[]): boolean {
  if (args.length === 2 && ["--soft", "--mixed"].includes(args[0])) return true;
  const separator = args.indexOf("--");
  return (
    (separator === 0 ||
      (separator === 1 && !args[0].startsWith("-") && args[0] !== "-")) &&
    args.length > separator + 1
  );
}

function classifyRemote(args: readonly string[]): boolean {
  return (
    args.length === 3 &&
    args[0] === "add" &&
    args[1].length > 0 &&
    !args[1].startsWith("-") &&
    args[2].length > 0 &&
    !args[2].startsWith("-")
  );
}

function classifyFetch(args: readonly string[]): boolean {
  const booleanOptions = new Set([
    "-a",
    "--append",
    "--atomic",
    "--all",
    "-f",
    "--force",
    "-k",
    "--keep",
    "--multiple",
    "-n",
    "--no-tags",
    "-p",
    "--prune",
    "--prune-tags",
    "--refetch",
    "--show-forced-updates",
    "--no-show-forced-updates",
    "-t",
    "--tags",
    "-u",
    "--update-head-ok",
    "-v",
    "--verbose",
    "-q",
    "--quiet",
    "--write-fetch-head",
    "--no-write-fetch-head",
  ]);
  const valueOptions = new Set([
    "--depth",
    "--deepen",
    "--shallow-since",
    "--shallow-exclude",
    "--negotiation-tip",
    "--filter",
    "-j",
    "--jobs",
  ]);
  const operands: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (
      argument === "--" ||
      argument === "--dry-run" ||
      argument === "--help"
    ) {
      return false;
    }
    const equals = argument.indexOf("=");
    const name = equals < 0 ? argument : argument.slice(0, equals);
    if (booleanOptions.has(name)) {
      if (equals >= 0) return false;
      continue;
    }
    if (valueOptions.has(name)) {
      const value = equals < 0 ? args[++index] : argument.slice(equals + 1);
      if (!value || value.startsWith("-")) return false;
      continue;
    }
    if (argument.startsWith("-")) return false;
    operands.push(argument);
  }
  if (operands.length > 2) return false;
  const remote = operands[0];
  return remote === undefined || /^[a-z0-9._-]+$/i.test(remote);
}

/**
 * A pull that cannot stop for an editor: fast-forward only, rebase, or an
 * explicit `--no-edit` merge. Remotes are names, never URLs.
 */
function classifyPull(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set([
      "--ff-only",
      "--ff",
      "--no-ff",
      "--rebase",
      "-r",
      "--no-rebase",
      "--no-edit",
      "--autostash",
      "--no-autostash",
      "-p",
      "--prune",
      "-t",
      "--tags",
      "--no-tags",
      "--stat",
      "--no-stat",
      "-q",
      "--quiet",
      "-v",
      "--verbose",
    ]),
    new Set(),
  );
  if (!parsed || parsed.separatorIndex !== undefined) return false;
  if (!hasAny(parsed.options, ["--ff-only", "--rebase", "-r", "--no-edit"]))
    return false;
  if (parsed.operands.length > 2) return false;
  const remote = parsed.operands[0];
  return remote === undefined || /^[a-z0-9._-]+$/i.test(remote);
}

function classifyRebase(args: readonly string[]): boolean {
  if (
    args.length === 1 &&
    ["--continue", "--abort", "--skip", "--quit"].includes(args[0])
  ) {
    return true;
  }
  if (
    args.some((argument) =>
      [
        "-i",
        "--interactive",
        "-x",
        "--exec",
        "--edit-todo",
        "--show-current-patch",
        "--help",
      ].some(
        (option) => argument === option || argument.startsWith(`${option}=`),
      ),
    )
  ) {
    return false;
  }
  if (args[0] === "--onto") {
    return (
      (args.length === 3 || args.length === 4) &&
      args.slice(1).every((argument) => !argument.startsWith("-"))
    );
  }
  return (
    (args.length === 1 || args.length === 2) &&
    args.every((argument) => !argument.startsWith("-"))
  );
}

function classifyLocalConfigWrite(args: readonly string[]): boolean {
  const parsed = parseArguments(args, new Set(["--local", "--add"]), new Set());
  return Boolean(
    parsed &&
    parsed.options.has("--local") &&
    parsed.operands.length === 2 &&
    /^(?:user\.name|user\.email)$/i.test(parsed.operands[0]),
  );
}

const CLASSIFIERS: Record<
  PredictableGitMetadataWriterSubcommand,
  (args: readonly string[]) => boolean
> = {
  init: classifyInit,
  add: classifyAdd,
  apply: classifyApply,
  commit: classifyCommit,
  rm: classifyRm,
  mv: classifyMv,
  branch: classifyBranch,
  stash: classifyStash,
  restore: classifyRestore,
  checkout: classifyCheckout,
  switch: classifySwitch,
  merge: classifyMerge,
  "merge-tree": classifyMergeTree,
  reset: classifyReset,
  remote: classifyRemote,
  config: classifyLocalConfigWrite,
  fetch: classifyFetch,
  pull: classifyPull,
  rebase: classifyRebase,
};

function classifyDirectGitMetadataWriter(
  command: string,
  allowPatch = false,
): PredictableGitMetadataWriterSubcommand | null {
  if (!command.trim() || hasUnsupportedShellSyntax(command)) return null;
  const wordScan = scanShellLexWords(command);
  if (
    wordScan.finalState.quote !== null ||
    wordScan.finalState.danglingEscape ||
    wordScan.words.length < 2 ||
    wordScan.words[0].raw !== "git"
  ) {
    return null;
  }
  let subcommandIndex = 1;
  while (wordScan.words[subcommandIndex]?.raw === "-c") {
    if (
      decodeWord(wordScan.words[subcommandIndex + 1]?.raw ?? "") !==
      "color.ui=false"
    )
      return null;
    subcommandIndex += 2;
  }
  const subcommand = wordScan.words[subcommandIndex]
    ?.raw as PredictableGitMetadataWriterSubcommand;
  if (!SUBCOMMANDS.has(subcommand)) return null;
  const args = wordScan.words
    .slice(subcommandIndex + 1)
    .map(({ raw }) => decodeWord(raw));
  if (args.some((argument) => argument === null)) return null;
  const recognized =
    subcommand === "add"
      ? classifyAdd(args as string[], allowPatch)
      : CLASSIFIERS[subcommand](args as string[]);
  return recognized ? subcommand : null;
}

function classifyInputPipedGitMetadataWriter(
  command: string,
): PredictableGitMetadataWriterSubcommand | null {
  const scan = scanShellLexBoundaries(command, {
    separators: ["|"],
    comments: true,
  });
  const boundary = scan.boundaries[0];
  if (
    scan.boundaries.length !== 1 ||
    boundary.kind === "comment" ||
    boundary.operator !== "|"
  )
    return null;
  const producer = command.slice(0, boundary.start).trim();
  if (hasUnsupportedShellSyntax(producer)) return null;
  const words = scanShellLexWords(producer).words;
  if (words[0]?.raw !== "printf" || words.length < 2) return null;
  const args = words.slice(1).map(({ raw }) => decodeWord(raw));
  if (args.some((arg) => arg === null) || args[0]?.startsWith("-")) return null;
  const writer = classifyDirectGitMetadataWriter(
    command.slice(boundary.end),
    true,
  );
  return writer === "add" ? writer : null;
}

function classifyPipedGitApply(
  command: string,
): PredictableGitMetadataWriterSubcommand | null {
  const scan = scanShellLexBoundaries(command, {
    separators: ["|"],
    comments: true,
  });
  if (
    scan.boundaries.length === 0 ||
    scan.finalState.quote !== null ||
    scan.finalState.danglingEscape ||
    scan.boundaries.some(
      (boundary) => boundary.kind === "comment" || boundary.operator !== "|",
    )
  )
    return null;
  let start = 0;
  for (const boundary of scan.boundaries) {
    const producer = command.slice(start, boundary.start).trim();
    if (!producer || hasUnsupportedShellSyntax(producer)) return null;
    const words = scanShellLexWords(producer).words.map(({ raw }) =>
      decodeWord(raw),
    );
    if (words.some((word) => word === null)) return null;
    // Recognising a literal producer is capability detection, not approval of
    // its script or payload. The complete pipeline still requires review.
    const recognised =
      isDirectGitInspection(producer) ||
      (words[0] === "cat" &&
        words.length > 1 &&
        words.slice(1).every((word) => word && !word.startsWith("-"))) ||
      (words[0] === "printf" && words[1] && !words[1].startsWith("-")) ||
      (["python", "python3"].includes(words[0] ?? "") &&
        words[1] === "-c" &&
        words.length === 3);
    if (!recognised) return null;
    start = boundary.end;
  }
  return classifyDirectGitMetadataWriter(command.slice(start)) === "apply"
    ? "apply"
    : null;
}

function isDirectGitStatusFollowup(command: string): boolean {
  if (!command.trim() || hasUnsupportedShellSyntax(command)) return false;
  const wordScan = scanShellLexWords(command);
  if (
    wordScan.finalState.quote !== null ||
    wordScan.finalState.danglingEscape ||
    wordScan.words.length < 2 ||
    wordScan.words[0].raw !== "git" ||
    wordScan.words[1].raw !== "status"
  ) {
    return false;
  }
  const args = wordScan.words.slice(2).map(({ raw }) => decodeWord(raw));
  if (args.some((argument) => argument === null)) return false;
  return (args as string[]).every((argument) =>
    [
      "--short",
      "-s",
      "--branch",
      "-b",
      "--porcelain",
      "--untracked-files=no",
    ].includes(argument),
  );
}

function isReadOnlyGitSubstitutionTest(command: string): boolean {
  const match =
    /^test[ \t]+-z[ \t]+"\$\((git[ \t]+(?:ls-files|diff)[^\r\n]*)\)"$/.exec(
      command.trim(),
    );
  return Boolean(match && isDirectGitInspection(match[1]));
}

function classifyLsFilesPipedGitAdd(
  command: string,
): PredictableGitMetadataWriterSubcommand | null {
  const scan = scanShellLexBoundaries(command, {
    separators: ["|"],
    comments: true,
  });
  const boundary = scan.boundaries[0];
  if (
    scan.boundaries.length !== 1 ||
    boundary.kind === "comment" ||
    boundary.operator !== "|"
  )
    return null;
  const producerText = command.slice(0, boundary.start).trim();
  const consumerText = command.slice(boundary.end).trim();
  if (
    hasUnsupportedShellSyntax(producerText) ||
    hasUnsupportedShellSyntax(consumerText)
  )
    return null;
  const producer = scanShellLexWords(producerText);
  const consumer = scanShellLexWords(consumerText);
  if (
    producer.finalState.quote !== null ||
    producer.finalState.danglingEscape ||
    consumer.finalState.quote !== null ||
    consumer.finalState.danglingEscape
  )
    return null;
  const decodedSource = producer.words.map(({ raw }) => decodeWord(raw));
  const decodedSink = consumer.words.map(({ raw }) => decodeWord(raw));
  if (
    decodedSource.some((word) => word === null) ||
    decodedSink.some((word) => word === null)
  )
    return null;
  const source = decodedSource as string[];
  const sink = decodedSink as string[];
  const sourceOperands = source[3] === "--" ? source.slice(4) : source.slice(3);
  if (
    source[0] !== "git" ||
    source[1] !== "ls-files" ||
    source[2] !== "-z" ||
    (source[3] === "--" && sourceOperands.length === 0) ||
    sourceOperands.some((word) => word.startsWith("-")) ||
    sink.length !== 5 ||
    sink.join(" ") !== "xargs -0 git add --"
  )
    return null;
  return "add";
}

/**
 * A literal checksum list piped into a SHA-256 check, used as a content guard
 * before a commit (for example `printf '<hash>  <path>\n' | shasum -a 256 -c`).
 */
function isReadOnlyChecksumVerification(command: string): boolean {
  const scan = scanShellLexBoundaries(command, {
    separators: ["|"],
    comments: true,
  });
  const boundary = scan.boundaries[0];
  if (
    scan.boundaries.length !== 1 ||
    boundary.kind === "comment" ||
    boundary.operator !== "|"
  )
    return false;
  const producerText = command.slice(0, boundary.start).trim();
  const consumerText = command.slice(boundary.end).trim();
  if (
    hasUnsupportedShellSyntax(producerText) ||
    hasUnsupportedShellSyntax(consumerText)
  )
    return false;
  const producer = scanShellLexWords(producerText).words.map(({ raw }) =>
    decodeWord(raw),
  );
  const consumer = scanShellLexWords(consumerText).words.map(({ raw }) =>
    decodeWord(raw),
  );
  if (
    producer.some((word) => word === null) ||
    consumer.some((word) => word === null) ||
    producer[0] !== "printf" ||
    producer.length < 2 ||
    producer[1]!.startsWith("-")
  )
    return false;
  const sink = consumer.join(" ");
  return [
    "shasum -a 256 -c",
    "shasum -a 256 --check",
    "shasum -c -a 256",
    "sha256sum -c",
    "sha256sum --check",
  ].some((form) => sink === form || sink === `${form} -`);
}

const GIT_CONFIG_KEY = /^[a-z][a-z0-9-]*(?:\.[a-z0-9._-]+)+$/i;

/** A single-key config read such as `git config user.email`. */
function isGitConfigRead(args: readonly string[]): boolean {
  const parsed = parseArguments(
    args,
    new Set(["--get", "--local", "--global", "--show-origin", "--show-scope"]),
    new Set(),
  );
  return Boolean(
    parsed &&
    parsed.separatorIndex === undefined &&
    parsed.operands.length === 1 &&
    GIT_CONFIG_KEY.test(parsed.operands[0]),
  );
}

function isGitRevisionInspection(
  subcommand: "rev-parse" | "rev-list",
  args: readonly string[],
): boolean {
  const parsed = parseArguments(
    args,
    subcommand === "rev-parse"
      ? new Set([
          "--abbrev-ref",
          "--short",
          "--verify",
          "--symbolic-full-name",
          "--show-toplevel",
          "--show-prefix",
          "--git-dir",
          "--git-common-dir",
          "--absolute-git-dir",
          "--is-inside-work-tree",
          "-q",
          "--quiet",
        ])
      : new Set(["--count", "--left-right", "--first-parent", "--no-merges"]),
    subcommand === "rev-list" ? new Set(["-n", "--max-count"]) : new Set(),
  );
  if (!parsed || parsed.separatorIndex !== undefined) return false;
  if (
    ![
      ...(parsed.options.get("-n") ?? []),
      ...(parsed.options.get("--max-count") ?? []),
    ].every((value) => /^\d+$/.test(value))
  )
    return false;
  return subcommand === "rev-parse"
    ? parsed.options.size > 0 || parsed.operands.length > 0
    : parsed.operands.length > 0;
}

/**
 * `--format`/`--pretty` placeholders `%G…` and `--show-signature` invoke GPG;
 * every other pretty format only renders commit data.
 */
function isSafeLogFormat(value: string): boolean {
  return !/%G/.test(value);
}

function isDirectGitInspection(command: string): boolean {
  if (isDirectGitStatusFollowup(command)) return true;
  if (isReadOnlyGitSubstitutionTest(command)) return true;
  if (isReadOnlyChecksumVerification(command)) return true;
  if (!command.trim() || hasUnsupportedShellSyntax(command)) return false;
  const scan = scanShellLexWords(command);
  if (scan.words[0]?.raw !== "git") return false;
  const subcommand = scan.words[1]?.raw;
  const args = scan.words.slice(2).map(({ raw }) => decodeWord(raw));
  if (args.some((arg) => arg === null)) return false;
  if (subcommand === "apply") return classifyApply(args as string[], true);
  if (subcommand === "config") return isGitConfigRead(args as string[]);
  if (subcommand === "rev-parse" || subcommand === "rev-list")
    return isGitRevisionInspection(subcommand, args as string[]);
  if (subcommand === "branch")
    return args.length === 1 && args[0] === "--show-current";
  if (subcommand === "remote" && args[0] === "get-url") {
    const rest = (args as string[]).slice(1);
    const names = rest.filter((arg) => arg !== "--push");
    return (
      names.length === 1 &&
      rest.length - names.length <= 1 &&
      /^[a-z0-9][a-z0-9._-]*$/i.test(names[0])
    );
  }
  if (subcommand === "remote") return args.length === 1 && args[0] === "-v";
  if (subcommand === "var") {
    return (
      args.length === 1 &&
      ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"].includes(args[0]!)
    );
  }
  const flags =
    subcommand === "diff"
      ? new Set([
          "--cached",
          "--staged",
          "--stat",
          "--shortstat",
          "--numstat",
          "--name-only",
          "--name-status",
          "--check",
          "--summary",
          "--quiet",
          "--exit-code",
          "--no-ext-diff",
          "--no-textconv",
        ])
      : subcommand === "ls-files"
        ? new Set(["--cached", "--stage", "--error-unmatch"])
        : subcommand === "log" || subcommand === "show"
          ? new Set([
              "--oneline",
              "--decorate",
              "--no-decorate",
              "--stat",
              "--shortstat",
              "--name-only",
              "--name-status",
              "--no-renames",
              "--no-color",
              "--no-patch",
            ])
          : undefined;
  if (!flags) return false;
  const isLog = subcommand === "log" || subcommand === "show";
  // `git log -1` style counts are read-only limits.
  const inspectionArgs = isLog
    ? (args as string[]).filter((arg) => !/^-\d+$/.test(arg))
    : (args as string[]);
  const hasCount = inspectionArgs.length !== args.length;
  const valueOptions: ReadonlySet<string> =
    subcommand === "diff"
      ? new Set(["--diff-filter"])
      : isLog
        ? new Set([
            "-n",
            "--max-count",
            "--format",
            "--pretty",
            "--date",
            "--since",
            "--until",
            "--after",
            "--before",
            "--author",
          ])
        : new Set();
  // `git log origin/main --since=...` places revisions before options.
  const parsed = parseArguments(inspectionArgs, flags, valueOptions, isLog);
  if (!parsed) return false;
  if (
    !(parsed.options.get("--diff-filter") ?? []).every((value) =>
      /^[ACDMRTUXB*]+$/i.test(value),
    ) ||
    ![
      ...(parsed.options.get("--format") ?? []),
      ...(parsed.options.get("--pretty") ?? []),
      ...(parsed.options.get("--date") ?? []),
    ].every(isSafeLogFormat) ||
    ![
      ...(parsed.options.get("-n") ?? []),
      ...(parsed.options.get("--max-count") ?? []),
    ].every((value) => /^\d+$/.test(value))
  )
    return false;
  return !isLog || parsed.options.size > 0 || hasCount;
}

/**
 * Recognizes a deliberately narrow set of direct Git metadata writers, including
 * writer/inspection chains joined by top-level `&&` or `;`, read-only Git
 * substitutions inside `test -z`, and constrained `printf` or `git ls-files -z`
 * input piped to Git add (including patch staging), and literal producer pipelines
 * ending in an index-access Git apply. A match enables guidance only;
 * it never grants or selects execution authority. `null` means unrecognized or
 * ineligible, not safe.
 *
 * Every step before the first writer must be a recognised read-only inspection,
 * because an unrecognised step (such as `cd`) could change which repository the
 * writer targets. Steps after the first writer cannot change that, and the
 * writer always fails in the sandbox, so they may be any command: the native
 * retry still reviews the whole chain. `git init` chains stay strict.
 */
export function classifyPredictableGitMetadataWriter(
  input: GitMetadataWriterClassificationInput,
): PredictableGitMetadataWriterClassification | null {
  if (input.hasEnvironmentOverrides || !input.command.trim()) {
    return null;
  }
  const scan = scanShellLexBoundaries(input.command, {
    separators: ["&&", "||", "|", ";", "\n"],
    comments: true,
  });
  if (
    scan.finalState.quote !== null ||
    scan.finalState.danglingEscape ||
    scan.boundaries.some(
      (boundary) =>
        boundary.kind === "comment" ||
        (boundary.operator !== "&&" &&
          boundary.operator !== ";" &&
          boundary.operator !== "|"),
    )
  ) {
    return null;
  }
  const segments: string[] = [];
  let start = 0;
  for (const boundary of scan.boundaries) {
    if (boundary.kind !== "comment" && boundary.operator === "|") continue;
    const segment = input.command.slice(start, boundary.start);
    if (!segment.trim()) return null;
    segments.push(segment);
    start = boundary.end;
  }
  const finalSegment = input.command.slice(start);
  if (!finalSegment.trim()) return null;
  segments.push(finalSegment);
  const writers = segments.map(
    (segment) =>
      classifyDirectGitMetadataWriter(segment) ??
      classifyInputPipedGitMetadataWriter(segment) ??
      classifyLsFilesPipedGitAdd(segment) ??
      classifyPipedGitApply(segment),
  );
  const hasInit = writers.includes("init");
  const subcommands: PredictableGitMetadataWriterSubcommand[] = [];
  for (const [index, segment] of segments.entries()) {
    const subcommand = writers[index];
    if (subcommand) {
      subcommands.push(subcommand);
      continue;
    }
    if (hasInit) {
      if (subcommands.length > 0 && isDirectGitStatusFollowup(segment))
        continue;
      return null;
    }
    if (subcommands.length > 0) {
      if (hasBackgroundOperator(segment)) return null;
      continue;
    }
    if (isDirectGitInspection(segment)) continue;
    return null;
  }
  // Inline files serve as an apply patch or a commit message file; the
  // retry guidance then resubmits the template with fresh files.
  if (
    subcommands.length === 0 ||
    (input.hasInlineFiles &&
      !subcommands.includes("apply") &&
      !subcommands.includes("commit"))
  )
    return null;
  return {
    kind: "predictable_git_metadata_writer",
    subcommands,
  };
}
