import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  JobInputError,
  MAX_RUNS_PER_JOB,
  openJobStore,
  parseJobFields,
  type JobFields,
  type JobRun,
} from "./jobStore.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await fs.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
});

async function tempDirectory() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "job-store-"));
  directories.push(directory);
  return path.join(directory, "jobs");
}

const FIELDS: JobFields = {
  name: "Morning brief",
  projectId: "home",
  prompt: "Check the news and brief me",
  schedule: { kind: "daily", time: "07:30", timeZone: "Australia/Sydney" },
  enabled: true,
  approvalMode: "autonomous",
};

const run = (overrides: Partial<JobRun> & { runId: string; jobId: string }) =>
  ({
    projectId: "home",
    trigger: "schedule",
    status: "completed",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }) satisfies JobRun;

describe("job store", () => {
  it("keeps jobs and runs across a reopen", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1_000);
    expect(job).toMatchObject({ ...FIELDS, createdAt: 1_000 });
    await store.setNextRunAt(job.id, 5_000);
    await store.saveRun(run({ runId: "r1", jobId: job.id, status: "running" }));
    await store.saveRun(
      run({
        runId: "r1",
        jobId: job.id,
        sessionMode: "fresh",
        summary: "Done",
      }),
    );

    const reopened = await openJobStore({ directory });
    expect(reopened.get(job.id)).toMatchObject({ nextRunAt: 5_000 });
    expect(reopened.runs(job.id)).toEqual([
      expect.objectContaining({
        runId: "r1",
        status: "completed",
        sessionMode: "fresh",
        summary: "Done",
      }),
    ]);
  });

  it("rejects conflicting edits parsed against the same ordinary job", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    const options = { partial: true, defaultTimeZone: "UTC" } as const;
    const watch = parseJobFields(
      { watch: { url: "https://example.com/feed" } },
      options,
    );
    const briefing = parseJobFields(
      { briefing: { topics: ["tech"] } },
      options,
    );

    const first = await store.update(job.id, watch, 2);
    await expect(store.update(job.id, briefing, 3)).rejects.toThrow(
      new JobInputError("job_kind_conflict"),
    );
    expect(store.get(job.id)).toEqual(first);
    const reopened = await openJobStore({ directory });
    expect(reopened.get(job.id)).toEqual(first);
  });

  it("persists explicit session modes without filling in the default", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const implicit = await store.create(FIELDS, 1);
    const fresh = await store.create({ ...FIELDS, sessionMode: "fresh" }, 1);
    const reopened = await openJobStore({ directory });
    expect(reopened.get(implicit.id)).not.toHaveProperty("sessionMode");
    expect(reopened.get(fresh.id)?.sessionMode).toBe("fresh");
    const renamed = await reopened.update(fresh.id, { name: "Renamed" }, 2);
    expect(renamed.sessionMode).toBe("fresh");
    await reopened.update(fresh.id, { sessionMode: "reuse" }, 3);
    expect((await openJobStore({ directory })).get(fresh.id)?.sessionMode).toBe(
      "reuse",
    );
  });

  it("refuses invalid stored session modes", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    await fs.writeFile(
      path.join(directory, "jobs.json"),
      JSON.stringify({
        schemaVersion: 1,
        jobs: [{ ...job, sessionMode: null }],
      }),
    );
    await expect(openJobStore({ directory })).rejects.toThrow(/unreadable/u);
  });

  it("does not let a session mode be combined with a watch or briefing", async () => {
    const store = await openJobStore({ directory: await tempDirectory() });
    const watch = { url: "https://example.com/news", notifyPerDay: 3 };
    const watched = await store.create({ ...FIELDS, watch }, 1);
    const ordinary = await store.create({ ...FIELDS, sessionMode: "fresh" }, 1);
    await expect(
      store.update(watched.id, { sessionMode: "reuse" }, 2),
    ).rejects.toThrow(new JobInputError("session_mode_not_supported"));
    await expect(store.update(ordinary.id, { watch }, 2)).rejects.toThrow(
      new JobInputError("session_mode_not_supported"),
    );
    await expect(
      store.create(
        {
          ...FIELDS,
          briefing: { sections: ["news"], topics: [], maxWords: 300 },
          sessionMode: "fresh",
        },
        1,
      ),
    ).rejects.toThrow(new JobInputError("session_mode_not_supported"));
    expect(store.get(watched.id)).not.toHaveProperty("sessionMode");
    expect(store.get(ordinary.id)).not.toHaveProperty("watch");
  });

  it("restarts interval counting when the schedule changes", async () => {
    const store = await openJobStore({ directory: await tempDirectory() });
    const job = await store.create(FIELDS, 1_000);
    await store.setNextRunAt(job.id, 9_000);
    const renamed = await store.update(job.id, { name: "Brief" }, 2_000);
    expect(renamed).toMatchObject({ scheduledFrom: 1_000, nextRunAt: 9_000 });
    const moved = await store.update(
      job.id,
      { schedule: { kind: "interval", everyMinutes: 30 }, model: null },
      3_000,
    );
    expect(moved.scheduledFrom).toBe(3_000);
    expect(moved.nextRunAt).toBeUndefined();
    await expect(store.update("missing", {}, 1)).rejects.toThrow(
      new JobInputError("job_not_found"),
    );
  });

  it("deletes a job with its runs", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    await store.saveRun(run({ runId: "r1", jobId: job.id }));
    expect(await store.delete(job.id)).toBe(true);
    expect(await store.delete(job.id)).toBe(false);
    // A late update from a run of the deleted job is dropped.
    await store.saveRun(run({ runId: "r2", jobId: job.id }));
    const reopened = await openJobStore({ directory });
    expect(reopened.list()).toEqual([]);
    expect(reopened.run("r1")).toBeUndefined();
    expect(reopened.run("r2")).toBeUndefined();
  });

  it("keeps the newest runs of each job, never dropping active ones", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    await store.saveRun(
      run({ runId: "live", jobId: job.id, status: "running" }),
    );
    for (let index = 0; index < MAX_RUNS_PER_JOB + 5; index += 1) {
      await store.saveRun(run({ runId: `r${index}`, jobId: job.id }));
    }
    const runs = store.runs(job.id);
    expect(runs).toHaveLength(MAX_RUNS_PER_JOB);
    expect(runs[0]!.runId).toBe(`r${MAX_RUNS_PER_JOB + 4}`);
    expect(runs.some((entry) => entry.runId === "live")).toBe(true);
    expect(runs.some((entry) => entry.runId === "r0")).toBe(false);
    const reopened = await openJobStore({ directory });
    expect(reopened.runs(job.id)).toHaveLength(MAX_RUNS_PER_JOB);
  });

  it("preserves a complete final run without a newline", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    const first = run({ runId: "r1", jobId: job.id });
    await fs.writeFile(
      path.join(directory, "runs.jsonl"),
      JSON.stringify(first),
    );
    const reopened = await openJobStore({ directory });
    await reopened.saveRun(run({ runId: "r2", jobId: job.id }));
    const recovered = await openJobStore({ directory });
    expect(recovered.runs(job.id)).toHaveLength(2);
    expect(recovered.runs(job.id)).toContainEqual(first);
  });

  it("skips a torn run line and refuses unreadable definitions", async () => {
    const directory = await tempDirectory();
    const store = await openJobStore({ directory });
    const job = await store.create(FIELDS, 1);
    const first = run({ runId: "r1", jobId: job.id });
    await store.saveRun(first);
    const history = path.join(directory, "runs.jsonl");
    await fs.appendFile(history, '{"runId":"r2"');
    const before = await fs.readFile(history, "utf8");
    const reopened = await openJobStore({ directory });
    expect(await fs.readFile(history, "utf8")).toBe(before);
    expect(reopened.runs(job.id)).toHaveLength(1);
    const skipped = run({ runId: "r3", jobId: job.id, status: "skipped" });
    await reopened.saveRun(skipped);
    const recovered = await openJobStore({ directory });
    expect(recovered.runs(job.id)).toHaveLength(2);
    expect(recovered.runs(job.id)).toContainEqual(skipped);
    expect(recovered.runs(job.id)).toContainEqual(first);

    await fs.writeFile(path.join(directory, "jobs.json"), "{ not json");
    await expect(openJobStore({ directory })).rejects.toThrow(/unreadable/u);
  });

  it.each([null, true, "", "Fresh", " reuse ", "anything"])(
    "rejects sessionMode %j for both create and patch",
    (sessionMode) => {
      expect(() =>
        parseJobFields(
          { ...FIELDS, sessionMode },
          { partial: false, defaultTimeZone: "UTC" },
        ),
      ).toThrow(new JobInputError("session_mode_invalid"));
      expect(() =>
        parseJobFields(
          { sessionMode },
          { partial: true, defaultTimeZone: "UTC" },
        ),
      ).toThrow(new JobInputError("session_mode_invalid"));
    },
  );

  it("validates job input", () => {
    const parse = (body: Record<string, unknown>) =>
      parseJobFields(body, { partial: false, defaultTimeZone: "UTC" });
    const body = {
      name: "  Brief  ",
      projectId: "home",
      prompt: "Go",
      schedule: { kind: "daily", time: "07:30" },
    };
    expect(parse(body)).toEqual({
      name: "Brief",
      projectId: "home",
      prompt: "Go",
      schedule: { kind: "daily", time: "07:30", timeZone: "UTC" },
      enabled: true,
      approvalMode: "autonomous",
    });
    const fails = (patch: Record<string, unknown>, code: string) =>
      expect(() => parse({ ...body, ...patch })).toThrow(
        new JobInputError(code),
      );
    fails({ name: " " }, "name_invalid");
    fails({ projectId: "../etc" }, "project_invalid");
    fails({ prompt: "" }, "prompt_invalid");
    fails(
      { schedule: { kind: "interval", everyMinutes: 1 } },
      "schedule_interval_invalid",
    );
    fails({ model: "no-slash" }, "model_invalid");
    fails({ reasoningEffort: "extreme" }, "reasoning_effort_invalid");
    fails({ approvalMode: "yolo" }, "approval_mode_invalid");
    fails({ enabled: "yes" }, "enabled_invalid");
    fails({ owner: "someone" }, "job_field_unknown");
    expect(parse({ ...body, sessionMode: "fresh" }).sessionMode).toBe("fresh");
    expect(
      parseJobFields(
        { sessionMode: "reuse" },
        { partial: true, defaultTimeZone: "UTC" },
      ),
    ).toEqual({ sessionMode: "reuse" });
    expect(() => parse({ name: "x" })).toThrow(
      new JobInputError("projectId_required"),
    );
    expect(
      parseJobFields(
        { enabled: false, model: null },
        { partial: true, defaultTimeZone: "UTC" },
      ),
    ).toEqual({ enabled: false, model: null });
  });
});
