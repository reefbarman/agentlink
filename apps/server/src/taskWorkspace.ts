import type { ChangedFile } from "./findingScope.js";
import { promises as fs } from "node:fs";
import path from "node:path";

import {
  GitLaunchError,
  type GitCommand,
  type ProcessRunner,
} from "./gitCommand.js";
import { planRepositories } from "./projectCatalog.js";
import {
  isSafeBranchName,
  referenceFolder,
  TASK_REFERENCES_FOLDER,
  taskTemporaryFolder,
  type TaskRun,
  type ValidationCommandResult,
} from "./taskStore.js";

/**
 * Task workspaces: one fresh clone per task, at
 * `<tasksRoot>/<taskId>/<repository folder>`, on the task's own branch,
 * with any reference repositories beside it, read-only, at
 * `<tasksRoot>/<taskId>/refs/<owner>/<name>`. Nothing else uses a task's
 * folder: it is mounted as its own hidden project, so the task's file tools
 * cannot reach other tasks or projects. The checks, validation and diff
 * only ever look at the clone, never at `refs/`.
 *
 * `tasksRoot` is `<projectsRoot>/.tasks`: a project ID cannot start with a
 * dot, so no project created in the app can ever own that folder.
 */

/**
 * Every task commit's author. A task bound to a GitHub connection also
 * credits that connection's person with a `Co-authored-by` trailer.
 */
export const TASK_COMMIT_NAME = "AgentLink Assistant";
export const TASK_COMMIT_EMAIL = "assistant@agentlink.invalid";
/** Holds the `Co-authored-by` trailer the commit hook adds. */
const CO_AUTHOR_FILE = "agentlink-co-author";
/**
 * Adds the trailer to every commit message, including `git commit -m` and
 * `--no-verify` (which skips other hooks, not this one). The trailer is read
 * from a file, so the person's name is never part of the script.
 */
const CO_AUTHOR_HOOK = `#!/bin/sh
# Added by AgentLink Assistant: credits this task's GitHub connection.
trailer_file="$(git rev-parse --git-dir)/${CO_AUTHOR_FILE}"
[ -f "$trailer_file" ] || exit 0
exec git interpret-trailers --in-place --if-exists addIfDifferent \\
  --trailer "$(cat "$trailer_file")" "$1"
`;
const MAX_DETAIL_LENGTH = 2_000;
/** Each validation command's time limit. */
const VALIDATION_TIMEOUT_MS = 20 * 60 * 1_000;
const MAX_VALIDATION_OUTPUT_TAIL = 4_000;
/**
 * Where the kernel counts what it killed for memory in the container that
 * runs the checks. Outside a container with its own limit there is no such
 * file (or not on this kernel), and nothing is detected.
 */
const MEMORY_EVENTS_FILE = "/sys/fs/cgroup/memory.events";
const MEMORY_EVENTS_TIMEOUT_MS = 10_000;
const TEMPORARY_FILES_TIMEOUT_MS = 5 * 60_000;
/**
 * Empties the folder `$0`. Tests leave read-only folders behind, which only
 * delete once writable; links are removed, never followed.
 */
const DELETE_TEMPORARY_FILES =
  '[ -L "$0" ] || chmod -R u+rwX "$0" 2>/dev/null; rm -rf "$0"';
/** Commit messages read for a pull request's description. */
const MAX_MESSAGES_BYTES = 64 * 1024;
/** Diff given to the reviewer; longer ones are cut, with a note. */
const MAX_DIFF_BYTES = 120 * 1024;
/** Diffs compared after a rebase; a longer one counts as changed. */
const MAX_COMPARED_DIFF_BYTES = 4 * 1024 * 1024;
/** Shown to validation commands, so quick checks can find what changed. */
export const TASK_BASE_VARIABLE = "AGENTLINK_TASK_BASE";

export interface ValidationRun {
  /** Every command exited 0 and none changed tracked files. */
  readonly passed: boolean;
  /** In order, up to and including the first that failed. */
  readonly commands: readonly ValidationCommandResult[];
  /** Tracked files the commands changed, before they were restored. */
  readonly changedFiles?: string;
}

export interface TaskDiff {
  readonly stat: string;
  readonly patch: string;
  readonly truncated: boolean;
}

export class TaskWorkspaceError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "TaskWorkspaceError";
  }
}

/** The person a task's commits credit as co-author. */
export interface TaskCoAuthor {
  readonly name: string;
  readonly email: string;
}

/**
 * Writes a git bundle of the base branch to `destination` (the publisher
 * fetching it with a GitHub connection) and names the branch it holds.
 */
export type BaseSnapshot = (
  destination: string,
) => Promise<{ readonly branch: string }>;

export interface PrepareOptions {
  /** Every commit made in the clone credits them. */
  readonly coAuthor?: TaskCoAuthor;
  /**
   * Clone from this instead of the repository URL, so private repositories
   * work without a token reaching the clone.
   */
  readonly snapshot?: BaseSnapshot;
  /**
   * How to fetch each of the task's references (by URL): a bundle from the
   * publisher for a private one, or else a shallow clone of the URL.
   */
  readonly referenceSnapshot?: (reference: string) => BaseSnapshot | undefined;
}

export interface PreparedWorkspace {
  readonly baseCommit: string;
  readonly resolvedBaseBranch: string;
}

/** The task's commits, copied onto a newer base. */
export interface RebasedWork {
  readonly baseCommit: string;
  readonly headCommit: string;
  /** `baseCommit..headCommit`, oldest first. */
  readonly commits: readonly string[];
  /** The change itself is the same, so a review of it still holds. */
  readonly samePatch: boolean;
}

export interface WorkspaceInspection {
  /** The checked-out branch; undefined when HEAD is detached. */
  readonly branch: string | undefined;
  readonly head: string;
  /** No staged, unstaged or untracked change. */
  readonly clean: boolean;
  /** `git status --short`, shortened, when not clean. */
  readonly status: string;
  /** `baseCommit..head`, oldest first. */
  readonly commits: readonly string[];
}

export interface TaskWorkspaces {
  /** Where a new task's clone goes. */
  workspaceFor(taskId: string, repository: string): string;
  /** Fresh clone at the base on the task branch; replaces any earlier try. */
  prepare(task: TaskRun, options?: PrepareOptions): Promise<PreparedWorkspace>;
  inspect(task: TaskRun): Promise<WorkspaceInspection>;
  /**
   * Files changed since `commit`: committed after it, staged, unstaged or
   * untracked (sorted, at most 200). For handing an edited folder back.
   */
  changedSince(task: TaskRun, commit: string): Promise<readonly string[]>;
  exists(task: TaskRun): Promise<boolean>;
  /**
   * Fetch the base branch and, when it has moved on, copy the task's commits
   * onto it. The task branch and its files are left alone: `moveBranch`
   * switches to the result. Undefined when there is nothing to do (or the
   * work holds a merge, which a rebase would undo); `conflict` when the
   * commits do not apply.
   */
  rebase(
    task: TaskRun,
    options?: { readonly snapshot?: BaseSnapshot },
  ): Promise<RebasedWork | { readonly conflict: string } | undefined>;
  /**
   * Fetch the base branch into the clone, as `origin/<branch>`, for the task
   * to merge: nothing else changes. Returns its latest commit.
   */
  fetchBase(
    task: TaskRun,
    options?: { readonly snapshot?: BaseSnapshot },
  ): Promise<string>;
  /**
   * Fetch another branch of the repository into the clone, as
   * `origin/<branch>`, for the task to read. Returns its latest commit.
   */
  fetchBranch(
    task: TaskRun,
    branch: string,
    options?: { readonly snapshot?: BaseSnapshot },
  ): Promise<string>;
  /** The commit where the task branch and `commit` last met. */
  mergeBase(task: TaskRun, commit: string): Promise<string>;
  /** Move the task branch from `headCommit` to `commit`, keeping no changes. */
  moveBranch(task: TaskRun, commit: string): Promise<void>;
  /**
   * Whether the task branch is at, or builds on, `commit`, whatever is
   * checked out. Throws when git cannot tell.
   */
  contains(task: TaskRun, commit: string): Promise<boolean>;
  /**
   * Run validation commands in the clone, in order, stopping at the first
   * failure. The tree was clean and committed before; anything the
   * commands change or leave behind is put back afterwards.
   */
  validate(task: TaskRun, commands: readonly string[]): Promise<ValidationRun>;
  /** The messages of `baseCommit..headCommit`, oldest first. */
  commitMessages(task: TaskRun): Promise<readonly string[]>;
  /**
   * Every path `baseCommit..headCommit` touches, with its changed lines. A
   * rename counts as both of its paths.
   */
  changes(task: TaskRun): Promise<readonly ChangedFile[]>;
  /** `baseCommit..HEAD`, for the reviewer. */
  diff(task: TaskRun): Promise<TaskDiff>;
  /** Give the task's commands an empty folder for temporary files. */
  clearTemporaryFiles(task: TaskRun): Promise<void>;
  /** Delete the task's folder. */
  remove(task: TaskRun): Promise<void>;
}

export function createTaskWorkspaces(options: {
  /** Canonical absolute folder for every task's clone. */
  readonly tasksRoot: string;
  readonly git: GitCommand;
  /** Runs validation commands where commands run. */
  readonly run: ProcessRunner;
  /** Absolute shell there; each command runs as `<shell> -c <command>`. */
  readonly shell: string;
  readonly validationTimeoutMs?: number;
  /** Defaults to this container's own; read where commands run. */
  readonly memoryEventsFile?: string;
}): TaskWorkspaces {
  const { tasksRoot, git } = options;

  /** The task's own folder, after checking the record points inside it. */
  const taskFolder = (task: Pick<TaskRun, "id" | "workspace">) => {
    const folder = path.join(tasksRoot, task.id);
    if (path.dirname(task.workspace) !== folder) {
      throw new TaskWorkspaceError("workspace_invalid");
    }
    return folder;
  };

  const run = async (
    args: readonly string[],
    cwd: string,
    code: string,
  ): Promise<string> => {
    let result;
    try {
      result = await git({ args, cwd, purpose: "task-workspace" });
    } catch (error) {
      if (error instanceof GitLaunchError) {
        throw new TaskWorkspaceError("git_unavailable", error.message);
      }
      throw error;
    }
    if (result.exitCode !== 0) {
      throw new TaskWorkspaceError(
        code,
        result.output.trim().slice(-MAX_DETAIL_LENGTH) ||
          (result.signal ? `git stopped (${result.signal})` : undefined),
      );
    }
    return result.output;
  };

  /**
   * How many processes were killed for memory so far where checks run. A
   * check's own exit code does not say: a build whose helper was killed
   * often reports an ordinary failure.
   */
  const memoryKills = async (cwd: string): Promise<number | undefined> => {
    try {
      const { exitCode, output } = await options.run({
        executable: options.shell,
        args: [
          "-c",
          'cat "$0" 2>/dev/null',
          options.memoryEventsFile ?? MEMORY_EVENTS_FILE,
        ],
        cwd,
        purpose: "task-validation",
        timeoutMs: MEMORY_EVENTS_TIMEOUT_MS,
      });
      const count = /^oom_kill (\d+)$/mu.exec(output)?.[1];
      return exitCode === 0 && count !== undefined ? Number(count) : undefined;
    } catch {
      // Only explains a failure; the check itself reports a broken worker.
      return undefined;
    }
  };

  /**
   * Run where commands run, which sees no more than they do: what they left
   * in the folder cannot lead the deletion anywhere else.
   */
  const deleteTemporaryFiles = async (
    task: Pick<TaskRun, "id" | "workspace">,
    then = "",
  ) => {
    const { exitCode, output } = await options.run({
      executable: options.shell,
      args: [
        "-c",
        `${DELETE_TEMPORARY_FILES}${then}`,
        taskTemporaryFolder(task.workspace),
      ],
      cwd: taskFolder(task),
      purpose: "task-workspace",
      timeoutMs: TEMPORARY_FILES_TIMEOUT_MS,
    });
    if (exitCode !== 0) {
      throw new TaskWorkspaceError(
        "temporary_files_failed",
        output.trim().slice(-MAX_DETAIL_LENGTH) || undefined,
      );
    }
  };

  /** Delete a task's folder, including its read-only parts. */
  const removeFolder = async (task: Pick<TaskRun, "id" | "workspace">) => {
    const folder = taskFolder(task);
    const temporary = await fs
      .lstat(taskTemporaryFolder(task.workspace))
      .catch(() => undefined);
    // Without it, removing the whole folder below still gets most of it.
    if (temporary) await deleteTemporaryFiles(task).catch(() => undefined);
    await removeTaskFolder(folder);
  };

  const isAncestor = async (cwd: string, commit: string, of: string) => {
    const { exitCode, output } = await git({
      args: ["merge-base", "--is-ancestor", commit, of],
      cwd,
      purpose: "task-workspace",
    });
    if (exitCode === 0) return true;
    // 1 is git's "no"; anything else means it could not look.
    if (exitCode === 1) return false;
    throw new TaskWorkspaceError(
      "workspace_unreadable",
      output.trim().slice(-MAX_DETAIL_LENGTH) || undefined,
    );
  };

  /**
   * A diff without what only its place decides (line numbers, blob IDs), to
   * tell whether a rebase changed the change. Undefined when too long.
   */
  const comparablePatch = async (
    cwd: string,
    from: string,
    to: string,
  ): Promise<string | undefined> => {
    const result = await git({
      args: [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        `${from}..${to}`,
      ],
      cwd,
      purpose: "task-workspace",
      maxOutputBytes: MAX_COMPARED_DIFF_BYTES,
      keep: "head",
      streams: "stdout",
    });
    if (result.exitCode !== 0 || result.truncated) return undefined;
    return (
      result.output
        .split("\n")
        .filter((line) => !line.startsWith("index "))
        // Only the line numbers: the heading after them says where it applies.
        .map((line) => line.replace(/^@@ [^@]* @@/u, "@@"))
        .join("\n")
    );
  };

  /** The base branch's latest commit, now also in the clone. */
  const fetchTip = async (
    task: TaskRun,
    snapshot: BaseSnapshot | undefined,
  ): Promise<string> => {
    const { baseCommit, resolvedBaseBranch: branch } = task;
    if (!baseCommit || !branch) throw new TaskWorkspaceError("base_unknown");
    return fetchHead(task, branch, snapshot);
  };

  /** A branch's latest commit in the repository, now also in the clone. */
  const fetchHead = async (
    task: TaskRun,
    branch: string,
    snapshot: BaseSnapshot | undefined,
  ): Promise<string> => {
    const folder = taskFolder(task);
    const { workspace } = task;
    const fetchFrom = (from: string) =>
      run(
        ["fetch", "-q", "--no-tags", "--", from, `refs/heads/${branch}`],
        workspace,
        "fetch_failed",
      );
    if (snapshot) {
      const bundle = path.join(folder, "base.bundle");
      try {
        await snapshot(bundle);
        await fetchFrom(bundle);
      } finally {
        await fs.rm(bundle, { force: true });
      }
    } else {
      await fetchFrom("origin");
    }
    return lastLine(
      await run(["rev-parse", "FETCH_HEAD"], workspace, "base_unreadable"),
    );
  };

  return {
    workspaceFor(taskId, repository) {
      const [planned] = planRepositories([repository]);
      return path.join(tasksRoot, taskId, planned!.directory);
    },
    async prepare(task, prepareOptions = {}) {
      const { coAuthor, snapshot } = prepareOptions;
      const folder = taskFolder(task);
      await removeFolder(task);
      await fs.mkdir(tasksRoot, { recursive: true, mode: 0o755 });
      await fs.mkdir(folder, { mode: 0o755 });
      const workspace = task.workspace;
      if (snapshot) {
        // Beside the clone, never inside it, and gone once cloned.
        const bundle = path.join(folder, "base.bundle");
        try {
          const { branch } = await snapshot(bundle);
          await run(
            [
              "clone",
              "--branch",
              branch,
              "--",
              bundle,
              path.basename(workspace),
            ],
            folder,
            "clone_failed",
          );
        } finally {
          await fs.rm(bundle, { force: true });
        }
        // `origin` names the repository, never a token or the bundle.
        await run(
          ["remote", "set-url", "origin", task.repository],
          workspace,
          "config_failed",
        );
      } else {
        await run(
          [
            "clone",
            ...(task.baseBranch ? ["--branch", task.baseBranch] : []),
            "--",
            task.repository,
            path.basename(workspace),
          ],
          folder,
          "clone_failed",
        );
      }
      const baseCommit = lastLine(
        await run(["rev-parse", "HEAD"], workspace, "base_unreadable"),
      );
      const branch = lastLine(
        await run(
          ["rev-parse", "--abbrev-ref", "HEAD"],
          workspace,
          "base_unreadable",
        ),
      );
      await run(
        ["checkout", "-q", "-b", task.branch],
        workspace,
        "branch_failed",
      );
      for (const [key, value] of [
        ["user.name", TASK_COMMIT_NAME],
        ["user.email", TASK_COMMIT_EMAIL],
      ] as const) {
        await run(["config", key, value], workspace, "config_failed");
      }
      if (coAuthor) {
        const gitDirectory = path.join(workspace, ".git");
        await fs.writeFile(
          path.join(gitDirectory, CO_AUTHOR_FILE),
          `Co-authored-by: ${coAuthor.name} <${coAuthor.email}>\n`,
          { mode: 0o644 },
        );
        await fs.mkdir(path.join(gitDirectory, "hooks"), { recursive: true });
        await fs.writeFile(
          path.join(gitDirectory, "hooks", "prepare-commit-msg"),
          CO_AUTHOR_HOOK,
          { mode: 0o755 },
        );
      }
      for (const [index, reference] of (task.references ?? []).entries()) {
        const target = path.join(folder, referenceFolder(reference));
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
        const referenceSnapshot = prepareOptions.referenceSnapshot?.(reference);
        try {
          if (referenceSnapshot) {
            const bundle = path.join(folder, `reference-${index}.bundle`);
            try {
              const { branch } = await referenceSnapshot(bundle);
              await run(
                ["clone", "-q", "--branch", branch, "--", bundle, target],
                folder,
                "clone_failed",
              );
            } finally {
              await fs.rm(bundle, { force: true });
            }
            await run(
              ["remote", "set-url", "origin", reference],
              target,
              "config_failed",
            );
          } else {
            await run(
              [
                "clone",
                "-q",
                "--depth=1",
                "--single-branch",
                "--",
                reference,
                target,
              ],
              folder,
              "clone_failed",
            );
          }
        } catch (error) {
          const detail =
            error instanceof TaskWorkspaceError
              ? `${error.code}${error.detail ? `: ${error.detail}` : ""}`
              : error instanceof Error
                ? error.message
                : String(error);
          throw new TaskWorkspaceError(
            "reference_failed",
            `${reference}: ${detail}`.slice(0, MAX_DETAIL_LENGTH),
          );
        }
      }
      // References are for reading: take away write permission, so file
      // tools and commands cannot change them by accident.
      await setWritable(path.join(folder, TASK_REFERENCES_FOLDER), false);
      return {
        baseCommit,
        // `HEAD` when the base was a tag: the name asked for is the base.
        resolvedBaseBranch:
          branch && branch !== "HEAD" ? branch : (task.baseBranch ?? "HEAD"),
      };
    },
    async inspect(task) {
      taskFolder(task);
      const workspace = task.workspace;
      const head = lastLine(
        await run(["rev-parse", "HEAD"], workspace, "workspace_unreadable"),
      );
      const branch = lastLine(
        await run(
          ["rev-parse", "--abbrev-ref", "HEAD"],
          workspace,
          "workspace_unreadable",
        ),
      );
      const status = await run(
        ["status", "--porcelain=v1", "--untracked-files=all"],
        workspace,
        "workspace_unreadable",
      );
      const commits = task.baseCommit
        ? (
            await run(
              ["rev-list", "--reverse", `${task.baseCommit}..HEAD`],
              workspace,
              "workspace_unreadable",
            )
          )
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
      return {
        branch: branch === "HEAD" ? undefined : branch,
        head,
        clean: status.trim() === "",
        status: status.trim().slice(0, MAX_DETAIL_LENGTH),
        commits,
      };
    },
    async changedSince(task, commit) {
      taskFolder(task);
      if (!/^[0-9a-f]{7,64}$/u.test(commit)) {
        throw new TaskWorkspaceError("workspace_unreadable");
      }
      const workspace = task.workspace;
      const lines = (output: string) =>
        output
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
      // Against the working tree: commits since, staged and unstaged.
      const tracked = lines(
        await run(
          ["diff", "--name-only", commit, "--"],
          workspace,
          "workspace_unreadable",
        ),
      );
      const untracked = lines(
        await run(
          ["ls-files", "--others", "--exclude-standard"],
          workspace,
          "workspace_unreadable",
        ),
      );
      return [...new Set([...tracked, ...untracked])].sort().slice(0, 200);
    },
    async exists(task) {
      try {
        taskFolder(task);
        return (await fs.stat(task.workspace)).isDirectory();
      } catch {
        return false;
      }
    },
    async rebase(task, rebaseOptions = {}) {
      const folder = taskFolder(task);
      const { workspace, baseCommit, resolvedBaseBranch: branch } = task;
      if (!baseCommit || !branch) throw new TaskWorkspaceError("base_unknown");
      const latest = await fetchTip(task, rebaseOptions.snapshot);
      // Also when the branch was wound back: the work holds that already.
      if (await isAncestor(workspace, latest, "HEAD")) return undefined;
      const list = async (cwd: string, ...args: string[]) =>
        (await run(["rev-list", ...args], cwd, "workspace_unreadable"))
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
      if (
        (await list(workspace, "--merges", `${baseCommit}..HEAD`)).length > 0
      ) {
        return undefined;
      }
      // In its own checkout: stopping halfway leaves the clone as it was.
      // A name of its own: the clone beside it is named by its repository.
      const scratch = await fs.mkdtemp(path.join(folder, "base-update-"));
      const quiet = ["-c", "core.hooksPath=/dev/null"];
      const discard = async () => {
        await fs.rm(scratch, { recursive: true, force: true });
        await run(["worktree", "prune"], workspace, "workspace_unreadable");
      };
      try {
        await run(
          [...quiet, "worktree", "add", "-q", "--detach", scratch, "HEAD"],
          workspace,
          "rebase_failed",
        );
        try {
          await run(
            [...quiet, "rebase", "-q", "--onto", latest, baseCommit],
            scratch,
            "rebase_failed",
          );
        } catch (error) {
          if (!(error instanceof TaskWorkspaceError)) throw error;
          if (error.code !== "rebase_failed") throw error;
          return { conflict: error.detail ?? error.code };
        }
        const headCommit = lastLine(
          await run(["rev-parse", "HEAD"], scratch, "rebase_failed"),
        );
        const commits = await list(
          scratch,
          "--reverse",
          `${latest}..${headCommit}`,
        );
        if (commits.length === 0) {
          return { conflict: `${branch} already contains this change` };
        }
        const before = await comparablePatch(workspace, baseCommit, "HEAD");
        const after = await comparablePatch(workspace, latest, headCommit);
        return {
          baseCommit: latest,
          headCommit,
          commits,
          samePatch: before !== undefined && before === after,
        };
      } finally {
        await discard();
      }
    },
    async fetchBase(task, fetchOptions = {}) {
      const latest = await fetchTip(task, fetchOptions.snapshot);
      await run(
        [
          "update-ref",
          `refs/remotes/origin/${task.resolvedBaseBranch}`,
          latest,
        ],
        task.workspace,
        "branch_failed",
      );
      return latest;
    },
    async fetchBranch(task, branch, fetchOptions = {}) {
      if (!isSafeBranchName(branch)) {
        throw new TaskWorkspaceError("branch_invalid");
      }
      const head = await fetchHead(task, branch, fetchOptions.snapshot);
      await run(
        ["update-ref", `refs/remotes/origin/${branch}`, head],
        task.workspace,
        "branch_failed",
      );
      return head;
    },
    async mergeBase(task, commit) {
      taskFolder(task);
      return lastLine(
        await run(
          ["merge-base", commit, `refs/heads/${task.branch}`],
          task.workspace,
          "workspace_unreadable",
        ),
      );
    },
    async moveBranch(task, commit) {
      taskFolder(task);
      const [head, branch] = [
        lastLine(
          await run(
            ["rev-parse", "HEAD"],
            task.workspace,
            "workspace_unreadable",
          ),
        ),
        lastLine(
          await run(
            ["rev-parse", "--abbrev-ref", "HEAD"],
            task.workspace,
            "workspace_unreadable",
          ),
        ),
      ];
      if (head !== task.headCommit || branch !== task.branch) {
        throw new TaskWorkspaceError("clone_moved");
      }
      // Refuses, rather than drops, changes someone made meanwhile.
      await run(
        ["reset", "-q", "--keep", commit],
        task.workspace,
        "branch_failed",
      );
    },
    async contains(task, commit) {
      taskFolder(task);
      return isAncestor(task.workspace, commit, `refs/heads/${task.branch}`);
    },
    async clearTemporaryFiles(task) {
      // A file still being written may survive; the folder must exist.
      await deleteTemporaryFiles(task, '; mkdir -p "$0"');
    },
    async remove(task) {
      await removeFolder(task);
    },
    async validate(task, commands) {
      taskFolder(task);
      const workspace = task.workspace;
      const head = lastLine(
        await run(["rev-parse", "HEAD"], workspace, "workspace_unreadable"),
      );
      const results: ValidationCommandResult[] = [];
      const setBase = /^[0-9a-f]{7,64}$/u.test(task.baseCommit ?? "")
        ? `export ${TASK_BASE_VARIABLE}=${task.baseCommit}\n`
        : "";
      for (const command of commands) {
        const killsBefore = await memoryKills(workspace);
        let result;
        try {
          result = await options.run({
            executable: options.shell,
            args: ["-c", `${setBase}${command}`],
            cwd: workspace,
            purpose: "task-validation",
            timeoutMs: options.validationTimeoutMs ?? VALIDATION_TIMEOUT_MS,
          });
        } catch (error) {
          if (error instanceof GitLaunchError) {
            throw new TaskWorkspaceError(
              "validation_unavailable",
              error.message,
            );
          }
          throw error;
        }
        const killsAfter =
          result.exitCode !== 0 && killsBefore !== undefined
            ? await memoryKills(workspace)
            : undefined;
        results.push({
          command,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
          outputTail: result.output.slice(-MAX_VALIDATION_OUTPUT_TAIL),
          ...(killsAfter !== undefined && killsAfter > killsBefore!
            ? { outOfMemory: true }
            : {}),
        });
        if (result.exitCode !== 0) break;
      }
      // What the commands changed, then put the clone back as it was.
      const after = lastLine(
        await run(["rev-parse", "HEAD"], workspace, "workspace_unreadable"),
      );
      const status = (
        await run(
          ["status", "--porcelain=v1", "--untracked-files=no"],
          workspace,
          "workspace_unreadable",
        )
      ).trim();
      const changedFiles =
        after !== head
          ? `the commands moved HEAD from ${head} to ${after}`
          : status.slice(0, MAX_DETAIL_LENGTH);
      await run(["reset", "-q", "--hard", head], workspace, "restore_failed");
      // Untracked, not ignored: only what the commands made (it was clean).
      await run(["clean", "-fdq"], workspace, "restore_failed");
      return {
        passed:
          !changedFiles && results.every((result) => result.exitCode === 0),
        commands: results,
        ...(changedFiles ? { changedFiles } : {}),
      };
    },
    async commitMessages(task) {
      taskFolder(task);
      if (!task.baseCommit || !task.headCommit) {
        throw new TaskWorkspaceError("base_unknown");
      }
      let log;
      try {
        log = await git({
          args: [
            "log",
            "-z",
            "--reverse",
            "--no-color",
            "--no-show-signature",
            "--format=%s%n%b",
            `${task.baseCommit}..${task.headCommit}`,
            "--",
          ],
          cwd: task.workspace,
          purpose: "task-workspace",
          maxOutputBytes: MAX_MESSAGES_BYTES,
          keep: "head",
          streams: "stdout",
        });
      } catch (error) {
        if (error instanceof GitLaunchError) {
          throw new TaskWorkspaceError("git_unavailable", error.message);
        }
        throw error;
      }
      if (log.exitCode !== 0) {
        throw new TaskWorkspaceError("workspace_unreadable");
      }
      // Each message ends with a NUL; the last may be cut short instead.
      const messages = log.output.split("\0").map((message) => message.trim());
      if (messages.at(-1) === "") messages.pop();
      return messages;
    },
    async changes(task) {
      taskFolder(task);
      if (!task.baseCommit || !task.headCommit) {
        throw new TaskWorkspaceError("base_unknown");
      }
      let numstat;
      try {
        numstat = await git({
          args: [
            "diff",
            // Modes first, then line counts.
            "--raw",
            "--numstat",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            // What the repository or its config hides still counts.
            "--ignore-submodules=none",
            `${task.baseCommit}..${task.headCommit}`,
            "--",
          ],
          cwd: task.workspace,
          purpose: "task-workspace",
          maxOutputBytes: MAX_DIFF_BYTES,
          keep: "head",
          streams: "stdout",
        });
      } catch (error) {
        if (error instanceof GitLaunchError) {
          throw new TaskWorkspaceError("git_unavailable", error.message);
        }
        throw error;
      }
      if (numstat.exitCode !== 0 || numstat.truncated) {
        throw new TaskWorkspaceError("diff_failed");
      }
      const entries = numstat.output.split("\0").filter(Boolean);
      /** Links and submodules: one line that is not text. */
      const special = new Set<string>();
      while (entries[0]?.startsWith(":")) {
        const [modes, path] = entries.splice(0, 2);
        if (/^:(?:\d+ )?1[26]0000 /u.test(modes!)) special.add(path!);
      }
      return entries.map((entry) => {
        const [, added, removed, path] =
          /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/u.exec(entry) ?? [];
        if (!path) throw new TaskWorkspaceError("diff_failed");
        return added === "-" || special.has(path)
          ? { path }
          : { path, lines: Number(added) + Number(removed) };
      });
    },
    async diff(task) {
      taskFolder(task);
      if (!task.baseCommit) throw new TaskWorkspaceError("base_unknown");
      const range = `${task.baseCommit}..HEAD`;
      const stat = await run(
        ["diff", "--stat", range],
        task.workspace,
        "diff_failed",
      );
      let patch;
      try {
        patch = await git({
          args: ["diff", "--no-color", range],
          cwd: task.workspace,
          purpose: "task-workspace",
          maxOutputBytes: MAX_DIFF_BYTES,
          keep: "head",
          streams: "stdout",
        });
      } catch (error) {
        if (error instanceof GitLaunchError) {
          throw new TaskWorkspaceError("git_unavailable", error.message);
        }
        throw error;
      }
      if (patch.exitCode !== 0) {
        throw new TaskWorkspaceError("diff_failed", patch.output.slice(-500));
      }
      return {
        stat: stat.trim(),
        patch: patch.output,
        truncated: patch.truncated,
      };
    },
  };
}

/** Delete a task folder, including its read-only references. */
async function removeTaskFolder(folder: string): Promise<void> {
  await setWritable(path.join(folder, TASK_REFERENCES_FOLDER), true);
  await fs.rm(folder, { recursive: true, force: true });
}

/**
 * Make a tree read-only (files 0444, folders 0555) or writable again by
 * its owner. Links are never followed. A missing tree is left alone.
 */
export async function setWritable(
  root: string,
  writable: boolean,
): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    // Writable before descending (to remove), read-only after (to lock).
    if (writable) await fs.chmod(root, 0o755);
    for (const name of await fs.readdir(root)) {
      await setWritable(path.join(root, name), writable);
    }
    if (!writable) await fs.chmod(root, 0o555);
    return;
  }
  if (stat.isFile()) {
    await fs.chmod(
      root,
      writable ? (stat.mode | 0o200) & 0o777 : stat.mode & 0o555,
    );
  }
}

/** git output is stdout and stderr together: a value is its last line. */
function lastLine(output: string): string {
  return (
    output
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}
