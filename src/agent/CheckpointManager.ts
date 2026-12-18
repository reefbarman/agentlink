import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { simpleGit, type SimpleGit } from "simple-git";

import type { WorkspaceMutationSnapshot } from "./WorkspaceMutationCoordinator.js";

export interface CheckpointFileSnapshot {
  read(signal: AbortSignal): Promise<string | undefined>;
}

const execFileAsync = promisify(execFile);
const MAX_TIMELINE_BLOB_BYTES = 1024 * 1024;

export interface CheckpointProjectSnapshot {
  projectId: string;
  commitHash: string;
  createdAt: number;
  mutation?: WorkspaceMutationSnapshot;
}

/**
 * A logical session checkpoint. Legacy fields anchor the primary project while
 * projectSnapshots captures every workspace project participating in the turn.
 */
export interface Checkpoint {
  /** Unique logical checkpoint ID shown in the transcript. */
  id: string;
  /** Primary project anchor. Missing only on legacy persisted records. */
  projectId?: string;
  /** Primary project shadow-repo commit SHA. */
  commitHash: string;
  /** Per-project shadow commits for workspace-wide turns. */
  projectSnapshots?: CheckpointProjectSnapshot[];
  /**
   * Number of visible user turns already in the transcript at this snapshot.
   *
   * Example: a checkpoint created immediately before the second user message has
   * turnIndex = 1. In the UI that checkpoint is shown on the first user message,
   * and reverting to it truncates the transcript before the user message at
   * index 1 (the second user message).
   */
  turnIndex: number;
  /** Timestamp when the checkpoint was created */
  createdAt: number;
}

/**
 * Summary of files that will be affected by a revert operation.
 * Shown to the user before they confirm.
 */
export interface RevertPreview {
  /** Files that will be modified (present in both old and new state) */
  modified: string[];
  /** Files that will be deleted (exist now, didn't exist at checkpoint) */
  deleted: string[];
  /** Files that will be restored (didn't exist now, existed at checkpoint) */
  restored: string[];
}

// Protected workspace paths — refuse to init shadow repo here.
// Only exact matches are checked — we don't want to block all subdirectories
// under $HOME, just the home directory root and specific high-risk folders.
const PROTECTED_PATHS = [
  process.env.HOME ?? "",
  path.join(process.env.HOME ?? "", "Desktop"),
  path.join(process.env.HOME ?? "", "Documents"),
  path.join(process.env.HOME ?? "", "Downloads"),
].filter(Boolean);

const SHADOW_REPO_ENV = ["GIT_DIR", "GIT_WORK_TREE"] as const;

// Non-GIT_* environment variables that git (or simple-git's safety checks)
// treat as command hooks. Stripped from the inherited environment.
const INHERITED_ENV_DENYLIST = new Set([
  "EDITOR",
  "VISUAL",
  "PAGER",
  "SSH_ASKPASS",
  "PREFIX",
]);

// Files/directories to exclude from checkpoints
const EXCLUDE_PATTERNS = [
  ".git",
  ".agentlink",
  "node_modules",
  "dist",
  ".DS_Store",
  "*.log",
  ".env",
  ".env.local",
  ".env.*.local",
];

/**
 * Manages a shadow git repository for workspace checkpoints.
 *
 * The shadow repo lives at `.agentlink/checkpoints/{hashedWorkspaceDir}/`
 * with `core.worktree` pointing to the workspace root. This is completely
 * isolated from any real git history in the project.
 *
 * Based on the approach used by Roo Code's ShadowCheckpointService.
 */
export class CheckpointManager {
  private readonly workspaceDir: string;
  private readonly shadowDir: string;
  /** Absolute path to the shadow repo's .git directory */
  private readonly gitDir: string;
  private readonly taskId: string;
  private git: SimpleGit | null = null;
  private baseCommitHash: string | null = null;
  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private log: (msg: string) => void;

  constructor(opts: {
    workspaceDir: string;
    taskId: string;
    log?: (msg: string) => void;
  }) {
    this.workspaceDir = opts.workspaceDir;
    this.taskId = opts.taskId;
    this.log = opts.log ?? (() => undefined);

    const hash = crypto
      .createHash("sha256")
      .update(opts.workspaceDir)
      .digest("hex")
      .slice(0, 16);
    this.shadowDir = path.join(
      opts.workspaceDir,
      ".agentlink",
      "checkpoints",
      hash,
    );
    this.gitDir = path.join(this.shadowDir, ".git");
  }

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------

  /**
   * Initialize the shadow git repo. Safe to call multiple times — idempotent.
   * Returns false if the workspace is protected or init fails.
   */
  async initialize(): Promise<boolean> {
    if (this.initialized) return true;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize();
    return this.initPromise;
  }

  private async doInitialize(): Promise<boolean> {
    if (this.initialized) return true;

    // Refuse protected paths (exact match only — don't block subdirectories)
    for (const protected_ of PROTECTED_PATHS) {
      if (protected_ && this.workspaceDir === protected_) {
        this.log(
          `[checkpoint] Refusing to init in protected path: ${this.workspaceDir}`,
        );
        return false;
      }
    }

    try {
      this.log(
        `[checkpoint] Initializing shadow repo at ${this.shadowDir} for workspace ${this.workspaceDir}`,
      );
      fs.mkdirSync(this.shadowDir, { recursive: true });

      // Create simpleGit pointed at the shadow directory.
      // We use getGitEnv() which sets GIT_DIR explicitly to prevent git
      // from walking up and discovering the main project's .git.
      this.git = simpleGit({
        baseDir: this.shadowDir,
        binary: "git",
        maxConcurrentProcesses: 1,
        trimmed: true,
        // getGitEnv() points git at the shadow repo explicitly.
        allowEnvironment: SHADOW_REPO_ENV,
      });

      // Check if the shadow repo's own .git exists (not a parent repo)
      const isRepo = this.isShadowGitRepo();

      if (!isRepo) {
        // git init needs to run WITHOUT GIT_DIR set (the dir doesn't exist yet).
        // `--template=` (empty) keeps a global init.templateDir from planting
        // hooks in the shadow repo. simple-git treats any --template as unsafe,
        // so opt in on a one-off instance used only for this init.
        const initEnv = this.getSanitizedBaseEnv();
        await simpleGit({
          baseDir: this.shadowDir,
          binary: "git",
          maxConcurrentProcesses: 1,
          trimmed: true,
          unsafe: { allowUnsafeTemplateDir: true },
        })
          .env(initEnv)
          .init(["--template="]);

        // Now .git exists — configure it
        const env = this.getGitEnv();
        await this.git.env(env).addConfig("core.worktree", this.workspaceDir);
        await this.git.env(env).addConfig("commit.gpgSign", "false");
        await this.git.env(env).addConfig("user.name", "AgentLink");
        await this.git
          .env(env)
          .addConfig("user.email", "agent@agentlink.local");

        // Write .git/info/exclude to ignore large/unneeded directories
        const excludeFile = path.join(this.gitDir, "info", "exclude");
        fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
        fs.writeFileSync(
          excludeFile,
          EXCLUDE_PATTERNS.join("\n") + "\n",
          "utf-8",
        );

        // Create initial commit as base
        await this.git
          .env(env)
          .add(this.workspaceDir)
          .catch(() => undefined); // ignore errors from unreadable files

        const result = await this.git
          .env(env)
          .commit("initial", { "--allow-empty": null });

        this.baseCommitHash = result.commit;
        this.log(
          `[checkpoint] Initialized, base commit: ${this.baseCommitHash}`,
        );
      } else {
        // Already exists — read the base commit (first commit in history)
        const env = this.getGitEnv();
        const log = await this.git.env(env).log(["--oneline", "--reverse"]);
        this.baseCommitHash = log.all[0]?.hash ?? null;
        this.log(
          `[checkpoint] Reusing existing shadow repo, base commit: ${this.baseCommitHash}`,
        );
      }

      this.initialized = true;
      return true;
    } catch (err) {
      this.log(`[checkpoint] Init failed: ${err}`);
      this.git = null;
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Checkpoint creation
  // ---------------------------------------------------------------------------

  /**
   * Create a checkpoint at the current workspace state.
   *
   * `turnIndex` is the number of visible user turns already committed at this
   * snapshot, not the index of the message that should display the badge.
   * Returns null if checkpoints are not initialized or creation fails.
   */
  async createCheckpoint(turnIndex: number): Promise<Checkpoint | null> {
    // If init is still in progress, wait for it (avoids race on first message)
    if (!this.initialized && this.initPromise) {
      await this.initPromise;
    }
    if (!this.initialized || !this.git) return null;

    const env = this.getGitEnv();
    try {
      const start = Date.now();

      await this.git
        .env(env)
        .add(this.workspaceDir)
        .catch(() => undefined); // ignore errors (unreadable files, etc.)

      const message = `checkpoint-${this.taskId}-turn${turnIndex}`;
      let commitHash: string;

      try {
        const result = await this.git
          .env(env)
          .commit(message, { "--allow-empty": null });
        commitHash = result.commit;
      } catch {
        // Nothing changed — get HEAD
        const head = await this.git.env(env).revparse(["HEAD"]);
        commitHash = head.trim();
      }

      const checkpoint: Checkpoint = {
        id: crypto.randomUUID(),
        commitHash,
        turnIndex,
        createdAt: Date.now(),
      };

      this.log(
        `[checkpoint] Created turn=${turnIndex} hash=${commitHash.slice(0, 8)} (${Date.now() - start}ms)`,
      );
      return checkpoint;
    } catch (err) {
      this.log(`[checkpoint] Create failed: ${err}`);
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Revert
  // ---------------------------------------------------------------------------

  /**
   * Preview what files would change if we reverted to this checkpoint.
   */
  async previewRevert(checkpoint: Checkpoint): Promise<RevertPreview | null> {
    if (!this.initialized || !this.git) return null;

    const env = this.getGitEnv();
    try {
      // Files changed since the checkpoint commit
      const diffOutput = await this.git
        .env(env)
        .diff([`${checkpoint.commitHash}`, "--name-status"]);

      const modified: string[] = [];
      const deleted: string[] = [];
      const restored: string[] = [];

      for (const line of diffOutput.split("\n").filter(Boolean)) {
        const [status, ...rest] = line.split("\t");
        const file = rest.join("\t");
        if (!file) continue;
        if (status === "M") modified.push(file);
        else if (status === "A") deleted.push(file); // added since checkpoint → will be deleted on revert
        else if (status === "D") restored.push(file); // deleted since checkpoint → will be restored
      }

      return { modified, deleted, restored };
    } catch (err) {
      this.log(`[checkpoint] Preview failed: ${err}`);
      return null;
    }
  }

  /** Content-sensitive fingerprint of the current workspace relative to a checkpoint. */
  async getWorkspaceRevision(checkpoint: Checkpoint): Promise<string | null> {
    if (!this.initialized || !this.git) return null;
    const env = this.getGitEnv();
    try {
      const diff = await this.git
        .env(env)
        .diff([checkpoint.commitHash, "--binary"]);
      const untracked = await this.git
        .env(env)
        .raw(["ls-files", "--others", "--exclude-standard", "-z"]);
      const hash = crypto.createHash("sha256");
      hash.update(checkpoint.commitHash);
      hash.update("\0");
      hash.update(diff);
      for (const relativePath of untracked.split("\0").filter(Boolean).sort()) {
        hash.update("\0");
        hash.update(relativePath);
        hash.update("\0");
        try {
          hash.update(
            fs.readFileSync(path.join(this.workspaceDir, relativePath)),
          );
        } catch {
          hash.update("unreadable");
        }
      }
      return hash.digest("hex");
    } catch (err) {
      this.log(`[checkpoint] Workspace revision failed: ${err}`);
      return null;
    }
  }

  /**
   * Revert the workspace to the state at `checkpoint`.
   * Also stashes current state as a safety net (recoverable via `git stash pop`).
   */
  async revertToCheckpoint(checkpoint: Checkpoint): Promise<boolean> {
    if (!this.initialized || !this.git) return false;

    const env = this.getGitEnv();
    try {
      this.log(
        `[checkpoint] Reverting to ${checkpoint.commitHash.slice(0, 8)}`,
      );

      // Stash current state as safety net
      await this.git
        .env(env)
        .add(this.workspaceDir)
        .catch(() => undefined);

      try {
        await this.git
          .env(env)
          .stash(["push", "--include-untracked", "-m", "pre-revert-stash"]);
      } catch {
        // Nothing to stash — that's fine
      }

      // Remove untracked files (clean -f -d -f is double-force for nested dirs)
      await this.git
        .env(env)
        .clean(["-f", "-d", "-f"])
        .catch(() => undefined);

      // Hard reset to the checkpoint commit
      await this.git.env(env).reset(["--hard", checkpoint.commitHash]);

      this.log(`[checkpoint] Reverted successfully`);
      return true;
    } catch (err) {
      this.log(`[checkpoint] Revert failed: ${err}`);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Diff
  // ---------------------------------------------------------------------------

  /** Return regular-file blobs only from checkpoints that captured new content. */
  async getChangedFileSnapshots(
    commitHashes: readonly string[],
    relativePath: string,
    signal: AbortSignal,
  ): Promise<Map<string, CheckpointFileSnapshot>> {
    const snapshots = new Map<string, CheckpointFileSnapshot>();
    const hashes = [...new Set(commitHashes.slice(0, 32))].filter((hash) =>
      /^[a-f0-9]{4,64}$/i.test(hash),
    );
    if (
      !hashes.length ||
      path.posix.isAbsolute(relativePath) ||
      relativePath.includes("\0") ||
      relativePath
        .split("/")
        .some((part) =>
          ["", ".", "..", ".git", ".agentlink"].includes(part.toLowerCase()),
        )
    )
      return snapshots;

    // No history walk, worktree diff, text conversion, or signature hooks.
    // Git resolves both abbreviated legacy IDs and complete SHA-1/SHA-256 IDs.
    const delta = await this.readTimelineGit(
      [
        "--literal-pathspecs",
        "log",
        "--no-walk=unsorted",
        "--ignore-missing",
        "--format=%H",
        "--root",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--no-notes",
        "--no-show-signature",
        "--no-ext-diff",
        "--no-textconv",
        "--no-decorate",
        "--no-color",
        "-z",
        ...hashes,
        "--",
        relativePath,
      ],
      signal,
      128 * 1024,
    );
    const fields = delta?.toString("utf8").split("\0") ?? [];
    let commit: string | undefined;
    for (let index = 0; index < fields.length; index++) {
      const field = fields[index].trimStart();
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(field)) {
        commit = field;
      } else if (field.startsWith(":")) {
        const fileName = fields[++index];
        if (!commit || fileName !== relativePath) continue;
        const match =
          /^:[0-7]{6} (?:100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) ([a-f0-9]{40}|[a-f0-9]{64}) [AMT]$/.exec(
            field,
          );
        if (!match || match[1] === match[2]) continue;
        const blob = match[2];
        for (const hash of hashes) {
          if (commit.startsWith(hash.toLowerCase())) {
            snapshots.set(hash, {
              read: (readSignal) => this.readTimelineBlob(blob, readSignal),
            });
          }
        }
      }
    }
    return snapshots;
  }

  private async readTimelineBlob(
    blob: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const data = await this.readTimelineGit(
      ["cat-file", "blob", blob],
      signal,
      MAX_TIMELINE_BLOB_BYTES,
    );
    if (!data || data.includes(0)) return undefined;
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        data,
      );
    } catch {
      return undefined;
    }
  }

  /** Timeline reads never initialize a repo, follow shadow-directory aliases, or invoke Git filters. */
  private async readTimelineGit(
    args: string[],
    signal: AbortSignal,
    maxBuffer: number,
  ): Promise<Buffer | undefined> {
    if (signal.aborted) return undefined;
    try {
      const [workspaceDir, gitDir] = await Promise.all([
        fs.promises.realpath(this.workspaceDir),
        fs.promises.realpath(this.gitDir),
      ]);
      if (
        gitDir !==
          path.join(
            workspaceDir,
            path.relative(this.workspaceDir, this.gitDir),
          ) ||
        !(await fs.promises.stat(gitDir)).isDirectory()
      ) {
        return undefined;
      }
      const { stdout } = await execFileAsync(
        "git",
        ["-c", "core.fsmonitor=false", ...args],
        {
          cwd: workspaceDir,
          env: {
            ...this.getSanitizedBaseEnv(),
            GIT_DIR: gitDir,
            GIT_WORK_TREE: workspaceDir,
            GIT_OPTIONAL_LOCKS: "0",
            GIT_NO_REPLACE_OBJECTS: "1",
            GIT_NO_LAZY_FETCH: "1",
          },
          encoding: "buffer",
          signal,
          timeout: 2000,
          maxBuffer,
          windowsHide: true,
        },
      );
      return stdout;
    } catch {
      return undefined;
    }
  }

  /**
   * Get a unified diff of all workspace changes since a given commit hash.
   * Useful for providing review agents with the exact file changes.
   * Returns empty string if checkpoints are not initialized or the diff fails.
   */
  async getDiffSince(commitHash: string): Promise<string> {
    if (!this.initialized || !this.git) return "";
    const env = this.getGitEnv();
    try {
      return await this.git.env(env).diff([commitHash, "--unified=3"]);
    } catch (err) {
      this.log(`[checkpoint] getDiffSince failed: ${err}`);
      return "";
    }
  }

  /**
   * Get a unified diff between two commits in the shadow repo.
   * Returns empty string if checkpoints are not initialized or the diff fails.
   */
  async getDiffBetween(fromHash: string, toHash: string): Promise<string> {
    if (!this.initialized || !this.git) return "";
    const env = this.getGitEnv();
    try {
      return await this.git.env(env).diff([fromHash, toHash, "--unified=3"]);
    } catch (err) {
      this.log(`[checkpoint] getDiffBetween failed: ${err}`);
      return "";
    }
  }

  /**
   * Get the commit hash of the most recent checkpoint commit (HEAD of shadow repo).
   * Returns null if not initialized.
   */
  async getHeadCommit(): Promise<string | null> {
    if (!this.initialized || !this.git) return null;
    const env = this.getGitEnv();
    try {
      const head = await this.git.env(env).revparse(["HEAD"]);
      return head.trim() || null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * Check whether the shadow repo's own .git directory exists.
   * Uses a filesystem check instead of `git status` to avoid git's
   * parent-directory traversal which could find the main project's repo.
   */
  private isShadowGitRepo(): boolean {
    try {
      return fs.existsSync(path.join(this.gitDir, "HEAD"));
    } catch {
      return false;
    }
  }

  /**
   * Return a sanitized base env (no git env vars that could leak to parent repos).
   * Used for `git init` before the shadow .git directory exists.
   */
  private getSanitizedBaseEnv(): Record<string, string> {
    const env: Record<string, string> = { ...process.env } as Record<
      string,
      string
    >;
    // Drop every inherited GIT_* variable (repository location, config
    // overrides, askpass, ssh, pager, ...) plus the editor/pager variables git
    // would honour. Checkpoints never need them, they could redirect the
    // shadow repo, and simple-git rejects many of them outright when passed
    // explicitly via env().
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      if (upper.startsWith("GIT_") || INHERITED_ENV_DENYLIST.has(upper)) {
        delete env[key];
      }
    }
    return env;
  }

  /**
   * Return a git env that explicitly points at the shadow repo.
   * Sets GIT_DIR and GIT_WORK_TREE so git never walks up to a parent repo.
   */
  private getGitEnv(): Record<string, string> {
    const env = this.getSanitizedBaseEnv();
    env.GIT_DIR = this.gitDir;
    env.GIT_WORK_TREE = this.workspaceDir;
    return env;
  }

  /** The commit hash of the initial (base) commit in the shadow repo. */
  get baseCommit(): string | null {
    return this.baseCommitHash;
  }

  get isReady(): boolean {
    return this.initialized && this.git !== null;
  }
}
