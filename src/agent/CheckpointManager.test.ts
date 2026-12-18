import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CheckpointManager } from "./CheckpointManager.js";

// Exercises the real git binary so dependency upgrades that change how
// simple-git spawns git (for example environment filtering of GIT_DIR and
// GIT_WORK_TREE) fail here instead of silently disabling checkpoints.
describe("CheckpointManager with real git", () => {
  const roots: string[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function makeWorkspace(): string {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-checkpoint-")),
    );
    roots.push(root);
    fs.writeFileSync(path.join(root, "kept.txt"), "original\n");
    fs.writeFileSync(path.join(root, "removed-later.txt"), "will be deleted\n");
    return root;
  }

  it("creates, previews, and reverts checkpoints in a shadow repo", async () => {
    // Typical extension-host environment: simple-git refuses these when they
    // are passed through explicitly, and GIT_DIR would redirect the shadow repo.
    vi.stubEnv("EDITOR", "vim");
    vi.stubEnv("PAGER", "less");
    vi.stubEnv("GIT_ASKPASS", "/usr/bin/false");
    vi.stubEnv("GIT_DIR", "/nonexistent/should-be-ignored");
    const workspaceDir = makeWorkspace();
    const logs: string[] = [];
    const manager = new CheckpointManager({
      workspaceDir,
      taskId: "task-1",
      log: (msg) => logs.push(msg),
    });

    expect(await manager.initialize(), logs.join("\n")).toBe(true);
    const checkpoint = await manager.createCheckpoint(0);
    expect(checkpoint, logs.join("\n")).not.toBeNull();
    // simple-git may report an abbreviated object ID.
    expect(checkpoint?.commitHash).toMatch(/^[0-9a-f]{7,64}$/);
    expect(
      (await manager.getHeadCommit())?.startsWith(checkpoint!.commitHash),
    ).toBe(true);

    fs.writeFileSync(path.join(workspaceDir, "kept.txt"), "changed\n");
    fs.rmSync(path.join(workspaceDir, "removed-later.txt"));
    fs.writeFileSync(path.join(workspaceDir, "added.txt"), "new\n");
    await manager.createCheckpoint(1);

    const preview = await manager.previewRevert(checkpoint!);
    expect(preview, logs.join("\n")).toEqual({
      modified: ["kept.txt"],
      deleted: ["added.txt"],
      restored: ["removed-later.txt"],
    });
    expect(await manager.getDiffSince(checkpoint!.commitHash)).toContain(
      "+changed",
    );

    expect(await manager.revertToCheckpoint(checkpoint!), logs.join("\n")).toBe(
      true,
    );
    expect(fs.readFileSync(path.join(workspaceDir, "kept.txt"), "utf8")).toBe(
      "original\n",
    );
    expect(fs.existsSync(path.join(workspaceDir, "removed-later.txt"))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(workspaceDir, "added.txt"))).toBe(false);
  });

  it("restores a SHA-256 checkpoint without touching the SHA-256 project history", async () => {
    const workspaceDir = makeWorkspace();
    const manager = new CheckpointManager({ workspaceDir, taskId: "sha256" });
    // Explicit init also works on Git versions without init.defaultObjectFormat.
    const shadow = manager["shadowDir"];
    for (const cwd of [workspaceDir, shadow]) {
      fs.mkdirSync(cwd, { recursive: true });
      const git = (...args: string[]) => execFileSync("git", args, { cwd });
      git("init", "--quiet", "--template=", "--object-format=sha256");
      git("config", "user.name", "AgentLink");
      git("config", "user.email", "agent@agentlink.local");
      git("commit", "--allow-empty", "-qm", "initial");
    }
    const projectHead = () =>
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: workspaceDir,
        encoding: "utf8",
      }).trim();
    const originalHead = projectHead();
    expect(originalHead).toHaveLength(64);
    expect(await manager.initialize()).toBe(true);
    const checkpoint = await manager.createCheckpoint(0);
    const head = await manager.getHeadCommit();
    expect(head).toHaveLength(64);
    expect(head?.startsWith(checkpoint!.commitHash)).toBe(true);
    const file = path.join(workspaceDir, "kept.txt");
    fs.writeFileSync(file, "changed\n");
    const { signal } = new AbortController();
    const snapshots = await manager.getChangedFileSnapshots(
      [head!],
      "kept.txt",
      signal,
    );
    expect(await snapshots.get(head!)?.read(signal)).toBe("original\n");
    expect(
      await manager.revertToCheckpoint({ ...checkpoint!, commitHash: head! }),
    ).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("original\n");
    expect(projectHead()).toBe(originalHead);
  });

  it("never writes checkpoint commits into the workspace's own git repo", async () => {
    const workspaceDir = makeWorkspace();
    fs.mkdirSync(path.join(workspaceDir, ".git"));
    const logs: string[] = [];
    const manager = new CheckpointManager({
      workspaceDir,
      taskId: "task-2",
      log: (msg) => logs.push(msg),
    });

    expect(await manager.initialize(), logs.join("\n")).toBe(true);
    expect(await manager.createCheckpoint(0), logs.join("\n")).not.toBeNull();
    expect(fs.readdirSync(path.join(workspaceDir, ".git"))).toEqual([]);
  });
});
