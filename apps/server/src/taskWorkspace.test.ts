import {
  TASK_COMMIT_NAME,
  TaskWorkspaceError,
  createTaskWorkspaces,
  setWritable,
} from "./taskWorkspace.js";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createGitCommand, createProcessRunner } from "./gitCommand.js";

import { taskTemporaryFolder, type TaskRun } from "./taskStore.js";
import { createLocalWorkspaceExecutionBackend } from "@agentlink/workspace-host";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const git = (() => {
  for (const candidate of ["/usr/bin/git", "/usr/local/bin/git"]) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try the next location.
    }
  }
  return undefined;
})();

const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

const gitEnvironment = (home: string, identity: boolean) => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  // No global config (an fsmonitor daemon would outlive the test).
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  // Upstream commits name their author; a task's use its own config.
  ...(identity ? IDENTITY : {}),
});

/**
 * The upstream repository every test clones from, built once: seven git
 * processes. Each test gets its own copy, so it may still change it.
 */
let upstreamTemplate: Promise<string> | undefined;

async function buildUpstreamTemplate(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "task-upstream-"));
  const run = (...args: string[]) =>
    execFileSync(git!, args, {
      cwd: dir,
      env: gitEnvironment(dir, true),
      encoding: "utf8",
    });
  run("init", "-q", "-b", "main");
  await fs.writeFile(path.join(dir, "README.md"), "hello\n");
  run("add", "README.md");
  run("commit", "-q", "-m", "init");
  run("checkout", "-q", "-b", "develop");
  await fs.writeFile(path.join(dir, "dev.txt"), "dev\n");
  run("add", "dev.txt");
  run("commit", "-q", "-m", "dev");
  run("checkout", "-q", "main");
  return dir;
}

afterAll(async () => {
  const dir = await upstreamTemplate?.catch(() => undefined);
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

// Real git processes: slow when the whole suite runs in parallel.
describe.skipIf(!git)("task workspaces", { timeout: 30_000 }, () => {
  it("lists every changed path with its lines, both sides of a rename", async () => {
    const { workspaces, taskFor, run } = await setup();
    const task = taskFor("changes");
    const { baseCommit } = await workspaces.prepare(task);
    const at = (name: string) => path.join(task.workspace, name);
    // The clone's own attributes must not hide a change.
    await fs.writeFile(at(".gitattributes"), "*.ts -diff\n");
    await fs.writeFile(at("odd name\t\u00e9.txt"), "1\n2\n");
    await fs.writeFile(at("hidden.ts"), "1\n");
    await fs.symlink("/etc/hosts", at("link.test.js"));
    run(task.workspace, "mv", "README.md", "moved.md");
    run(task.workspace, "add", "-A");
    run(task.workspace, "commit", "-q", "-m", "change");
    const headCommit = run(task.workspace, "rev-parse", "HEAD");
    const changes = await workspaces.changes({
      ...task,
      baseCommit,
      headCommit,
    });
    expect([...changes].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: ".gitattributes", lines: 1 },
      { path: "README.md", lines: 1 },
      { path: "hidden.ts" },
      { path: "link.test.js" },
      { path: "moved.md", lines: 1 },
      { path: "odd name\t\u00e9.txt", lines: 2 },
    ]);
  });

  const setup = async () => {
    const dir = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "task-workspace-")),
    );
    cleanup.push(() =>
      fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      }),
    );
    const source = path.join(dir, "upstream", "demo");
    await fs.mkdir(path.dirname(source), { recursive: true });
    upstreamTemplate ??= buildUpstreamTemplate();
    await fs.cp(await upstreamTemplate, source, { recursive: true });
    const run = (cwd: string, ...args: string[]) =>
      execFileSync(git!, args, {
        cwd,
        env: gitEnvironment(dir, cwd === source),
        encoding: "utf8",
      }).trim();
    // A main project next to the tasks, which no task may reach.
    const projects = path.join(dir, "projects");
    await fs.mkdir(path.join(projects, "home"), { recursive: true });
    await fs.writeFile(path.join(projects, "home", "secret.txt"), "no\n");
    const tasksRoot = path.join(projects, ".tasks");
    const processOptions = {
      launcher: createLocalWorkspaceExecutionBackend(),
      environment: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      ownerId: "test",
    };
    const workspaces = createTaskWorkspaces({
      tasksRoot,
      git: createGitCommand({ ...processOptions, gitExecutable: git! }),
      run: createProcessRunner(processOptions),
      shell: "/bin/sh",
      // A stand-in for the container's own counter.
      memoryEventsFile: path.join(dir, "memory.events"),
    });
    const taskFor = (id: string, extra: Partial<TaskRun> = {}): TaskRun => ({
      id,
      projectId: `task-${id}`,
      repository: `file://${source}`,
      objective: "Fix it",
      branch: `agentlink/fix-it-${id}`,
      workspace: workspaces.workspaceFor(id, `https://example.com/x/demo.git`),
      state: "preparing",
      attempts: 0,
      evidence: [],
      effects: [],
      createdAt: 0,
      updatedAt: 0,
      ...extra,
    });
    return { dir, source, projects, tasksRoot, workspaces, taskFor, run };
  };

  it("gives commands an empty temporary folder outside the change, and deletes it with the task", async () => {
    const { dir, workspaces, taskFor } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const temporary = taskTemporaryFolder(task.workspace);
    expect(path.dirname(temporary)).toBe(path.dirname(task.workspace));

    const leaveFiles = async () => {
      await fs.mkdir(path.join(temporary, "locked"));
      await fs.writeFile(path.join(temporary, "locked", "file"), "x");
      await fs.chmod(path.join(temporary, "locked"), 0o555);
    };
    await workspaces.clearTemporaryFiles(task);
    await leaveFiles();
    expect(await workspaces.inspect(task)).toMatchObject({ clean: true });
    expect(await workspaces.changedSince(task, task.baseCommit)).toEqual([]);
    await workspaces.clearTemporaryFiles(task);
    expect(await fs.readdir(temporary)).toEqual([]);

    // Replaced by a link: the link goes, not what it points at.
    const outside = path.join(dir, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "keep"), "x");
    await fs.rmdir(temporary);
    await fs.symlink(outside, temporary);
    await workspaces.clearTemporaryFiles(task);
    expect((await fs.lstat(temporary)).isDirectory()).toBe(true);
    expect(await fs.readdir(outside)).toEqual(["keep"]);

    await leaveFiles();
    await workspaces.remove(task);
    await expect(fs.lstat(path.dirname(task.workspace))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("clones each task at its base onto its own branch", async () => {
    const { source, tasksRoot, workspaces, taskFor, run } = await setup();
    const task = taskFor("aaaaaaaaaaaa");
    expect(task.workspace).toBe(path.join(tasksRoot, "aaaaaaaaaaaa", "demo"));
    const prepared = await workspaces.prepare(task);
    expect(prepared).toEqual({
      baseCommit: run(source, "rev-parse", "main"),
      resolvedBaseBranch: "main",
    });
    expect(run(task.workspace, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      task.branch,
    );
    expect(run(task.workspace, "config", "user.name")).toBe(TASK_COMMIT_NAME);

    const develop = taskFor("bbbbbbbbbbbb", { baseBranch: "develop" });
    await expect(workspaces.prepare(develop)).resolves.toEqual({
      baseCommit: run(source, "rev-parse", "develop"),
      resolvedBaseBranch: "develop",
    });
    await expect(
      fs.readFile(path.join(develop.workspace, "dev.txt"), "utf8"),
    ).resolves.toBe("dev\n");
  });

  it("keeps tasks apart from each other and from projects", async () => {
    const { projects, workspaces, taskFor } = await setup();
    const first = taskFor("aaaaaaaaaaaa");
    const second = taskFor("bbbbbbbbbbbb");
    await workspaces.prepare(first);
    await workspaces.prepare(second);
    // Each task's project root is its own clone: none contains another.
    const roots = [
      first.workspace,
      second.workspace,
      path.join(projects, "home"),
    ];
    for (const root of roots) {
      for (const other of roots) {
        if (root === other) continue;
        expect(path.relative(root, other).startsWith("..")).toBe(true);
      }
    }
    await fs.writeFile(path.join(first.workspace, "mine.txt"), "1\n");
    await expect(
      fs.stat(path.join(second.workspace, "mine.txt")),
    ).rejects.toThrow();
    // A record pointing outside its own folder is refused, not followed.
    await expect(
      workspaces.remove({ ...first, workspace: path.join(projects, "home") }),
    ).rejects.toBeInstanceOf(TaskWorkspaceError);
    await expect(
      fs.readFile(path.join(projects, "home", "secret.txt"), "utf8"),
    ).resolves.toBe("no\n");
  });

  it("reports committed work and leftover changes", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    let inspection = await workspaces.inspect(task);
    expect(inspection).toMatchObject({
      branch: task.branch,
      head: task.baseCommit,
      clean: true,
      commits: [],
    });

    await fs.writeFile(path.join(task.workspace, "fix.txt"), "fixed\n");
    inspection = await workspaces.inspect(task);
    expect(inspection.clean).toBe(false);
    expect(inspection.status).toContain("fix.txt");

    run(task.workspace, "add", "fix.txt");
    run(task.workspace, "commit", "-q", "-m", "fix");
    inspection = await workspaces.inspect(task);
    expect(inspection.clean).toBe(true);
    expect(inspection.commits).toEqual([
      run(task.workspace, "rev-parse", "HEAD"),
    ]);
    expect(run(task.workspace, "log", "-1", "--format=%an")).toBe(
      TASK_COMMIT_NAME,
    );

    run(task.workspace, "checkout", "-q", "-b", "other");
    expect((await workspaces.inspect(task)).branch).toBe("other");
  });

  it("lists the files changed since a commit, committed or not", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const head = run(task.workspace, "rev-parse", "HEAD");
    expect(await workspaces.changedSince(task, head)).toEqual([]);
    await fs.writeFile(path.join(task.workspace, "committed.txt"), "a\n");
    run(task.workspace, "add", "committed.txt");
    run(task.workspace, "commit", "-q", "-m", "owner edit");
    await fs.writeFile(path.join(task.workspace, "untracked.txt"), "b\n");
    await fs.writeFile(path.join(task.workspace, "README.md"), "changed\n");
    expect(await workspaces.changedSince(task, head)).toEqual([
      "README.md",
      "committed.txt",
      "untracked.txt",
    ]);
    await expect(
      workspaces.changedSince(task, "--output=/tmp/x"),
    ).rejects.toThrow();
  });

  it("runs validation on the commit and puts the clone back", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const passing = await workspaces.validate(task, [
      "test -f README.md && echo checked",
      "echo build > out.txt",
    ]);
    expect(passing).toMatchObject({
      passed: true,
      commands: [
        { command: "test -f README.md && echo checked", exitCode: 0 },
        { command: "echo build > out.txt", exitCode: 0 },
      ],
    });
    expect(passing.commands[0]!.outputTail).toContain("checked");
    // What validation left behind is gone again.
    await expect(
      fs.stat(path.join(task.workspace, "out.txt")),
    ).rejects.toThrow();

    // Stops at the first failure.
    const failing = await workspaces.validate(task, [
      "echo broken >&2; exit 3",
      "echo never",
    ]);
    expect(failing.passed).toBe(false);
    expect(failing.commands).toHaveLength(1);
    expect(failing.commands[0]).toMatchObject({ exitCode: 3 });
    expect(failing.commands[0]!.outputTail).toContain("broken");

    // A command that rewrites tracked files fails, and is undone.
    const rewriting = await workspaces.validate(task, [
      "echo changed > README.md",
    ]);
    expect(rewriting.passed).toBe(false);
    expect(rewriting.changedFiles).toContain("README.md");
    await expect(
      fs.readFile(path.join(task.workspace, "README.md"), "utf8"),
    ).resolves.toBe("hello\n");
    expect((await workspaces.inspect(task)).clean).toBe(true);
    expect(run(task.workspace, "rev-parse", "HEAD")).toBe(task.baseCommit);
  });

  it("tells a check that ran out of memory from one that failed", async () => {
    const { dir, workspaces, taskFor } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const events = path.join(dir, "memory.events");
    const kill = (count: number) =>
      `printf 'oom 9\\noom_kill ${count}\\noom_group_kill 9\\n' > '${events}'`;
    const outcome = async (...commands: string[]) => {
      const { passed, commands: results } = await workspaces.validate(
        task,
        commands,
      );
      return { passed, outOfMemory: results.at(-1)!.outOfMemory };
    };
    // Not limited by a container: nothing to read.
    expect(await outcome("exit 1")).toEqual({ passed: false });

    await fs.writeFile(events, "oom 9\noom_kill 1\noom_group_kill 9\n");
    // An earlier kill, or one a passing check survived, explains nothing.
    expect(await outcome("exit 1")).toEqual({ passed: false });
    expect(await outcome(kill(2), "exit 1")).toEqual({ passed: false });
    // The build's helper was killed and the build itself exited 1.
    expect(await outcome(`${kill(3)}; exit 1`)).toEqual({
      passed: false,
      outOfMemory: true,
    });
  });

  it("reads the task's commit messages, oldest first", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await expect(workspaces.commitMessages(task)).rejects.toBeInstanceOf(
      TaskWorkspaceError,
    );
    const commit = (message: string) =>
      run(
        task.workspace,
        "commit",
        "-q",
        "--allow-empty",
        "--allow-empty-message",
        "-m",
        message,
      );
    commit("fix: one\n\nFirst line.\n\nSecond.");
    commit("");
    commit("test: three");
    const headCommit = run(task.workspace, "rev-parse", "HEAD");
    commit("not part of it");
    expect(await workspaces.commitMessages({ ...task, headCommit })).toEqual([
      "fix: one\nFirst line.\n\nSecond.",
      "",
      "test: three",
    ]);
  });

  it("clones a snapshot bundle, never keeping it or naming it as origin", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    // A repository the clone itself could never reach.
    const task = taskFor("aaaaaaaaaaaa", {
      repository: "https://github.com/octo/private-demo",
      baseBranch: "develop",
    });
    const asked: string[] = [];
    const prepared = await workspaces.prepare(task, {
      snapshot: async (destination) => {
        asked.push(destination);
        run(
          source,
          "bundle",
          "create",
          "-q",
          destination,
          "refs/heads/develop",
        );
        return { branch: "develop" };
      },
    });
    expect(prepared).toEqual({
      baseCommit: run(source, "rev-parse", "develop"),
      resolvedBaseBranch: "develop",
    });
    expect(asked).toEqual([
      path.join(path.dirname(task.workspace), "base.bundle"),
    ]);
    await expect(fs.stat(asked[0]!)).rejects.toThrow();
    expect(run(task.workspace, "remote", "get-url", "origin")).toBe(
      "https://github.com/octo/private-demo",
    );
    expect(run(task.workspace, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      task.branch,
    );

    // A failed fetch leaves nothing behind and reports its reason.
    const failing = taskFor("bbbbbbbbbbbb", {
      repository: "https://github.com/octo/private-demo",
    });
    await expect(
      workspaces.prepare(failing, {
        snapshot: async () => {
          throw new TaskWorkspaceError("connection_signed_out");
        },
      }),
    ).rejects.toMatchObject({ code: "connection_signed_out" });
    expect(await workspaces.exists(failing)).toBe(false);
  });

  describe("references", () => {
    /** A repository under `<dir>/github/octo/<name>`, with one commit. */
    const upstream = async (dir: string, name: string) => {
      const repository = path.join(dir, "github", "octo", name);
      await fs.mkdir(repository, { recursive: true });
      const run = (...args: string[]) =>
        execFileSync(git!, args, {
          cwd: repository,
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: dir,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            ...IDENTITY,
          },
          encoding: "utf8",
        }).trim();
      run("init", "-q", "-b", "main");
      await fs.writeFile(path.join(repository, "README.md"), `# ${name}\n`);
      run("add", "README.md");
      run("commit", "-q", "-m", "init");
      return { repository, run };
    };

    /** Workspaces whose git reads https://github.com/ from `<dir>/github`. */
    const referenceSetup = async () => {
      const base = await setup();
      // Runs before the folder is deleted: references are read-only.
      cleanup.push(() => setWritable(base.dir, true));
      const processOptions = {
        launcher: createLocalWorkspaceExecutionBackend(),
        environment: {
          PATH: "/usr/bin:/bin",
          HOME: base.dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: `url.file://${base.dir}/github/.insteadOf`,
          GIT_CONFIG_VALUE_0: "https://github.com/",
          GIT_CONFIG_KEY_1: "protocol.file.allow",
          GIT_CONFIG_VALUE_1: "always",
        },
        ownerId: "test",
      };
      const workspaces = createTaskWorkspaces({
        tasksRoot: base.tasksRoot,
        git: createGitCommand({ ...processOptions, gitExecutable: git! }),
        run: createProcessRunner(processOptions),
        shell: "/bin/sh",
      });
      return { ...base, workspaces };
    };

    it("clones them read-only beside the clone, where the checks never look", async () => {
      const { dir, workspaces, taskFor, run } = await referenceSetup();
      const notes = await upstream(dir, "notes");
      const secret = await upstream(dir, "secret-notes");
      const base = taskFor("aaaaaaaaaaaa", {
        references: [
          "https://github.com/octo/notes",
          "https://github.com/octo/secret-notes",
        ],
      });
      const asked: string[] = [];
      const task = {
        ...base,
        ...(await workspaces.prepare(base, {
          // Only the private one comes from the publisher, as a bundle.
          referenceSnapshot: (reference) =>
            reference.endsWith("/secret-notes")
              ? async (destination) => {
                  asked.push(destination);
                  secret.run("bundle", "create", "-q", destination, "main");
                  return { branch: "main" };
                }
              : undefined,
        })),
      };
      const folder = path.dirname(task.workspace);
      const notesClone = path.join(folder, "refs", "octo", "notes");
      const secretClone = path.join(folder, "refs", "octo", "secret-notes");
      await expect(
        fs.readFile(path.join(notesClone, "README.md"), "utf8"),
      ).resolves.toBe("# notes\n");
      await expect(
        fs.readFile(path.join(secretClone, "README.md"), "utf8"),
      ).resolves.toBe("# secret-notes\n");
      expect(run(notesClone, "rev-parse", "HEAD")).toBe(
        notes.run("rev-parse", "HEAD"),
      );
      // The bundle is gone, and origin names the repository, not the bundle.
      expect(asked).toEqual([path.join(folder, "reference-1.bundle")]);
      await expect(fs.stat(asked[0]!)).rejects.toThrow();
      expect(run(secretClone, "remote", "get-url", "origin")).toBe(
        "https://github.com/octo/secret-notes",
      );

      // Read-only (root ignores file permissions, so only check otherwise).
      if (process.getuid?.() !== 0) {
        await expect(
          fs.writeFile(path.join(notesClone, "README.md"), "changed\n"),
        ).rejects.toMatchObject({ code: "EACCES" });
        await expect(
          fs.writeFile(path.join(notesClone, "new.txt"), "x\n"),
        ).rejects.toMatchObject({ code: "EACCES" });
      }

      // The clone's checks, validation and diff see only the clone.
      await fs.writeFile(path.join(task.workspace, "fix.txt"), "fixed\n");
      run(task.workspace, "add", "fix.txt");
      run(task.workspace, "commit", "-q", "-m", "fix");
      const inspection = await workspaces.inspect(task);
      expect(inspection).toMatchObject({ clean: true, branch: task.branch });
      expect(inspection.commits).toHaveLength(1);
      const validation = await workspaces.validate(task, [
        "test ! -e refs && test -f README.md",
      ]);
      expect(validation.passed).toBe(true);
      const diff = await workspaces.diff(task);
      expect(diff.stat).toContain("fix.txt");
      expect(diff.stat).not.toContain("refs");

      // Preparing again and removing work despite the read-only files.
      await workspaces.prepare(base, {
        referenceSnapshot: (reference) =>
          reference.endsWith("/secret-notes")
            ? async (destination) => {
                secret.run("bundle", "create", "-q", destination, "main");
                return { branch: "main" };
              }
            : undefined,
      });
      await expect(
        fs.stat(path.join(task.workspace, "fix.txt")),
      ).rejects.toThrow();
      await workspaces.remove(task);
      await expect(fs.stat(folder)).rejects.toThrow();
    });

    it("keeps each task's folder, references included, apart from other tasks", async () => {
      const { dir, projects, workspaces, taskFor } = await referenceSetup();
      await upstream(dir, "notes");
      const first = taskFor("aaaaaaaaaaaa", {
        references: ["https://github.com/octo/notes"],
      });
      const second = taskFor("bbbbbbbbbbbb");
      await workspaces.prepare(first);
      await workspaces.prepare(second);
      // Each task's project root is its folder: none contains another.
      const roots = [
        path.dirname(first.workspace),
        path.dirname(second.workspace),
        path.join(projects, "home"),
      ];
      for (const root of roots) {
        for (const other of roots) {
          if (root === other) continue;
          expect(path.relative(root, other).startsWith("..")).toBe(true);
        }
      }
      const reference = path.join(roots[0]!, "refs", "octo", "notes");
      expect(path.relative(roots[0]!, reference).startsWith("..")).toBe(false);
      expect(path.relative(roots[1]!, reference).startsWith("..")).toBe(true);
    });

    it("fails with the reference's name when one cannot be cloned", async () => {
      const { workspaces, taskFor } = await referenceSetup();
      const task = taskFor("aaaaaaaaaaaa", {
        references: ["https://github.com/octo/missing"],
      });
      await expect(workspaces.prepare(task)).rejects.toMatchObject({
        code: "reference_failed",
        detail: expect.stringContaining("https://github.com/octo/missing"),
      });
      const signedOut = taskFor("bbbbbbbbbbbb", {
        references: ["https://github.com/octo/missing"],
      });
      await expect(
        workspaces.prepare(signedOut, {
          referenceSnapshot: () => async () => {
            throw new TaskWorkspaceError("connection_signed_out");
          },
        }),
      ).rejects.toMatchObject({
        code: "reference_failed",
        detail: expect.stringContaining("connection_signed_out"),
      });
      // Nothing half-made stays locked: the folder can still be removed.
      await workspaces.remove(signedOut);
      await expect(
        fs.stat(path.dirname(signedOut.workspace)),
      ).rejects.toThrow();
    });
  });

  it("copies the work onto a newer base without touching the branch until told", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const prepared = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(path.join(prepared.workspace, "fix.txt"), "fix\n");
    run(prepared.workspace, "add", "fix.txt");
    run(prepared.workspace, "commit", "-q", "-m", "fix: it");
    const headCommit = run(prepared.workspace, "rev-parse", "HEAD");
    const task = { ...prepared, headCommit };
    expect(await workspaces.rebase(task)).toBeUndefined();

    await fs.writeFile(path.join(source, "ci.yml"), "new\n");
    run(source, "add", "ci.yml");
    run(source, "commit", "-q", "-m", "ci");
    const latest = run(source, "rev-parse", "main");
    const rebased = await workspaces.rebase(task);
    if (!rebased || "conflict" in rebased) throw new Error("not rebased");
    expect(rebased).toMatchObject({
      baseCommit: latest,
      commits: [rebased.headCommit],
      samePatch: true,
    });
    // Nothing moved yet, and no second checkout is left.
    expect(run(task.workspace, "rev-parse", "HEAD")).toBe(headCommit);
    expect(run(task.workspace, "worktree", "list").split("\n")).toHaveLength(1);
    expect(await workspaces.contains(task, rebased.headCommit)).toBe(false);

    await workspaces.moveBranch(task, rebased.headCommit);
    const updated = { ...task, ...rebased };
    expect(await workspaces.contains(updated, rebased.headCommit)).toBe(true);
    expect(await workspaces.inspect(updated)).toMatchObject({
      branch: task.branch,
      head: rebased.headCommit,
      clean: true,
      commits: rebased.commits,
    });
    // The branch is no longer where the record says: refuse to move it.
    await expect(workspaces.moveBranch(task, headCommit)).rejects.toMatchObject(
      { code: "clone_moved" },
    );
  });

  it("reports a conflict with the newer base and leaves the clone alone", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(path.join(task.workspace, "README.md"), "mine\n");
    run(task.workspace, "commit", "-qam", "fix: mine");
    const head = run(task.workspace, "rev-parse", "HEAD");
    await fs.writeFile(path.join(source, "README.md"), "theirs\n");
    run(source, "commit", "-qam", "theirs");
    expect(await workspaces.rebase(task)).toMatchObject({
      conflict: expect.stringContaining("README.md"),
    });
    expect(await workspaces.inspect(task)).toMatchObject({
      branch: task.branch,
      head,
      clean: true,
    });
    expect(run(task.workspace, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("fetches a newer base for the task to merge, leaving its own change as the diff", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(path.join(task.workspace, "README.md"), "mine\n");
    run(task.workspace, "commit", "-qam", "fix: mine");
    const head = run(task.workspace, "rev-parse", "HEAD");
    expect(await workspaces.fetchBase(task)).toBe(task.baseCommit);

    await fs.writeFile(path.join(source, "README.md"), "theirs\n");
    await fs.writeFile(path.join(source, "other.txt"), "theirs\n");
    run(source, "add", ".");
    run(source, "commit", "-qm", "theirs");
    const latest = run(source, "rev-parse", "main");
    expect(await workspaces.fetchBase(task)).toBe(latest);
    expect(run(task.workspace, "rev-parse", "origin/main")).toBe(latest);
    expect(await workspaces.inspect(task)).toMatchObject({ head, clean: true });
    expect(await workspaces.mergeBase(task, latest)).toBe(task.baseCommit);

    expect(() => run(task.workspace, "merge", latest)).toThrow();
    await fs.writeFile(
      path.join(task.workspace, "README.md"),
      "mine\ntheirs\n",
    );
    run(task.workspace, "commit", "-qam", "Merge main");
    expect(await workspaces.mergeBase(task, latest)).toBe(latest);
    const merged = {
      ...task,
      baseCommit: latest,
      headCommit: run(task.workspace, "rev-parse", "HEAD"),
    };
    expect(await workspaces.changes(merged)).toEqual([
      { path: "README.md", lines: 1 },
    ]);
    expect((await workspaces.commitMessages(merged))[0]).toBe("fix: mine");
    // Undone: the branch meets the base where it did before.
    run(task.workspace, "reset", "-q", "--hard", head);
    expect(await workspaces.mergeBase(task, latest)).toBe(task.baseCommit);
  });

  it("fetches another branch beside the task's own, and only by a safe name", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const before = await workspaces.inspect(task);
    const branch = "dependabot/npm_and_yarn/x-2";
    run(source, "checkout", "-qb", branch);
    await fs.writeFile(path.join(source, "README.md"), "updated\n");
    run(source, "commit", "-qam", "build(deps): bump x");
    const head = run(source, "rev-parse", "HEAD");
    run(source, "checkout", "-q", "main");

    expect(await workspaces.fetchBranch(task, branch)).toBe(head);
    expect(run(task.workspace, "rev-parse", `origin/${branch}`)).toBe(head);
    expect(await workspaces.inspect(task)).toEqual(before);
    await expect(
      workspaces.fetchBranch(task, "--upload-pack=x"),
    ).rejects.toThrow("branch_invalid");
  });

  it("notices when the newer base changed what surrounds the change", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    const lines = (...changed: [number, string][]) => {
      const all = Array.from({ length: 12 }, (_, index) => `line ${index}`);
      for (const [index, text] of changed) all[index] = text;
      return `${all.join("\n")}\n`;
    };
    await fs.writeFile(path.join(source, "list.txt"), lines());
    run(source, "add", "list.txt");
    run(source, "commit", "-q", "-m", "list");
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(
      path.join(task.workspace, "list.txt"),
      lines([6, "mine"]),
    );
    run(task.workspace, "commit", "-qam", "fix: mine");
    await fs.writeFile(path.join(source, "list.txt"), lines([3, "theirs"]));
    run(source, "commit", "-qam", "theirs");
    expect(await workspaces.rebase(task)).toMatchObject({ samePatch: false });
  });

  it("keeps a clone named like its own scratch folder, and notices a moved heading", async () => {
    const { source, tasksRoot, workspaces, taskFor, run } = await setup();
    const code = (name: string, value: string) =>
      `function ${name}() {\n  a();\n  b();\n  c();\n  d();\n  ${value}\n}\n`;
    await fs.writeFile(path.join(source, "code.js"), code("first", "old();"));
    run(source, "add", "code.js");
    run(source, "commit", "-q", "-m", "code");
    const base = taskFor("aaaaaaaaaaaa", {
      workspace: path.join(tasksRoot, "aaaaaaaaaaaa", "base-update"),
    });
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(
      path.join(task.workspace, "code.js"),
      code("first", "mine();"),
    );
    run(task.workspace, "commit", "-qam", "fix: mine");
    const head = run(task.workspace, "rev-parse", "HEAD");
    await fs.writeFile(path.join(source, "code.js"), code("other", "old();"));
    run(source, "commit", "-qam", "rename");
    expect(await workspaces.rebase(task)).toMatchObject({ samePatch: false });
    expect(run(task.workspace, "rev-parse", "HEAD")).toBe(head);
    expect(await fs.readdir(path.dirname(task.workspace))).toEqual([
      "base-update",
    ]);
  });

  it("reads the task branch whatever is checked out, and fails when git does", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    run(task.workspace, "checkout", "-q", "-b", "elsewhere");
    await fs.writeFile(path.join(task.workspace, "README.md"), "x\n");
    run(task.workspace, "commit", "-qam", "elsewhere");
    const other = run(task.workspace, "rev-parse", "HEAD");
    expect(await workspaces.contains(task, other)).toBe(false);
    expect(await workspaces.contains(task, task.baseCommit)).toBe(true);
    await expect(
      workspaces.contains(task, "f".repeat(40)),
    ).rejects.toMatchObject({ code: "workspace_unreadable" });
  });

  it("stays on its base when the upstream branch is wound back", async () => {
    const { source, workspaces, taskFor, run } = await setup();
    await fs.writeFile(path.join(source, "later.txt"), "later\n");
    run(source, "add", "later.txt");
    run(source, "commit", "-q", "-m", "later");
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(path.join(task.workspace, "README.md"), "mine\n");
    run(task.workspace, "commit", "-qam", "fix: mine");
    run(source, "reset", "-q", "--hard", "HEAD~1");
    expect(await workspaces.rebase(task)).toBeUndefined();
  });

  it("tells checks which commit the task started from", async () => {
    const { workspaces, taskFor } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    const result = await workspaces.validate(task, [
      'echo "base=$AGENTLINK_TASK_BASE"',
    ]);
    expect(result.commands[0]).toMatchObject({
      command: 'echo "base=$AGENTLINK_TASK_BASE"',
      outputTail: expect.stringContaining(`base=${task.baseCommit}`),
    });
  });

  it("credits the connection's person on every commit", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    // A name a shell would expand, if it were ever part of a script.
    const name = 'Tris "$(touch pwned)" `id`';
    const task = {
      ...base,
      ...(await workspaces.prepare(base, {
        coAuthor: { name, email: "tristan@example.com" },
      })),
    };
    await fs.writeFile(path.join(task.workspace, "fix.txt"), "fixed\n");
    run(task.workspace, "add", "fix.txt");
    // Even `-m` with --no-verify still gets the trailer.
    run(task.workspace, "commit", "-q", "--no-verify", "-m", "Fix it");
    const message = run(task.workspace, "log", "-1", "--format=%B");
    expect(message).toContain("Fix it");
    expect(message).toContain(`Co-authored-by: ${name} <tristan@example.com>`);
    expect(run(task.workspace, "log", "-1", "--format=%an")).toBe(
      TASK_COMMIT_NAME,
    );
    await expect(fs.stat(path.join(task.workspace, "pwned"))).rejects.toThrow();
    // Committing again does not add the trailer twice.
    await fs.writeFile(path.join(task.workspace, "more.txt"), "more\n");
    run(task.workspace, "add", "more.txt");
    run(
      task.workspace,
      "commit",
      "-q",
      "-m",
      "More\n\nCo-authored-by: " + `${name} <tristan@example.com>`,
    );
    expect(
      run(task.workspace, "log", "-1", "--format=%B").split("Co-authored-by")
        .length,
    ).toBe(2);
  });

  it("gives the reviewer the diff from the base", async () => {
    const { workspaces, taskFor, run } = await setup();
    const base = taskFor("aaaaaaaaaaaa");
    const task = { ...base, ...(await workspaces.prepare(base)) };
    await fs.writeFile(path.join(task.workspace, "fix.txt"), "fixed\n");
    run(task.workspace, "add", "fix.txt");
    run(task.workspace, "commit", "-q", "-m", "fix");
    const diff = await workspaces.diff(task);
    expect(diff.stat).toContain("fix.txt");
    expect(diff.patch).toContain("+fixed");
    expect(diff.truncated).toBe(false);
  });

  it("starts again from scratch and fails with git's words", async () => {
    const { workspaces, taskFor } = await setup();
    const task = taskFor("aaaaaaaaaaaa");
    await workspaces.prepare(task);
    await fs.writeFile(path.join(task.workspace, "stale.txt"), "x\n");
    await workspaces.prepare(task);
    await expect(
      fs.stat(path.join(task.workspace, "stale.txt")),
    ).rejects.toThrow();

    const missing = taskFor("cccccccccccc", { baseBranch: "no-such-branch" });
    const error = await workspaces
      .prepare(missing)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TaskWorkspaceError);
    expect((error as TaskWorkspaceError).code).toBe("clone_failed");
    expect((error as TaskWorkspaceError).detail).toMatch(/no-such-branch/u);

    expect(await workspaces.exists(task)).toBe(true);
    await workspaces.remove(task);
    expect(await workspaces.exists(task)).toBe(false);
  });
});
