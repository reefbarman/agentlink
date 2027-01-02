// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TasksPanel } from "./AssistantTasks";

const API = "/api/improvements";
const ID = "11111111-1111-4111-8111-111111111111";
const CANDIDATE_API = `${API}/${ID}`;
const TITLE = "Better task checks";
const DECISION = { decision: "build", reason: "Useful for owners", at: 2 };
const candidate = {
  id: ID,
  title: TITLE,
  evidence: [
    {
      kind: "feedback",
      id: "f1",
      tool: "execute_command",
      category: "improvement",
      summary: "Make skipped checks easier to see",
      at: 1,
    },
    {
      kind: "feature",
      jobId: "j1",
      runId: "run-1",
      title: "Feature idea",
      detail: "<img src=x onerror=alert(1)>",
      url: "javascript:alert(1)",
      at: 2,
    },
  ],
};

function stubFetch(routes: Record<string, (body: unknown) => unknown>) {
  const calls: Array<{ route: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      const route = `${options?.method ?? "GET"} ${url}`;
      const body = options?.body ? JSON.parse(String(options.body)) : undefined;
      calls.push({ route, body });
      if (route === "GET /api/tasks") {
        return Response.json({ tasks: [], enabled: true });
      }
      const handler = routes[route];
      if (!handler)
        return Response.json({ error: "not_found" }, { status: 404 });
      const result = handler(body);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return calls;
}

async function showBacklog() {
  render(<TasksPanel revision={0} onClose={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Improvement backlog" }));
  return screen.findByRole("dialog", { name: "Improvement backlog" });
}

async function showCandidate() {
  const title = await screen.findByText(TITLE);
  fireEvent.click(title.closest("summary")!);
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function backlog(decisions: (typeof DECISION)[] = [], tasksEnabled = true) {
  return {
    candidates: [{ ...candidate, decisions }],
    jobs: [],
    jobIds: [],
    tasksEnabled,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Assistant improvements in Tasks", () => {
  it("chooses several idea jobs and one code review job, and can refresh", async () => {
    // The deleted job is dropped by the next save.
    let sources: { jobIds: string[]; reviewJobId?: string | null } = {
      jobIds: ["gone"],
    };
    let candidates: unknown[] = [];
    const calls = stubFetch({
      [`GET ${API}`]: () => ({
        candidates,
        jobs: [
          { id: "j1", name: "Scan release notes" },
          { id: "j2", name: "Read the forum" },
          { id: "j3", name: "Review the code" },
        ],
        jobIds: sources.jobIds,
        ...(sources.reviewJobId ? { reviewJobId: sources.reviewJobId } : {}),
        tasksEnabled: true,
      }),
      [`PUT ${API}/source`]: (body) => {
        sources = { ...sources, ...(body as typeof sources) };
        return {};
      },
    });
    await showBacklog();
    await screen.findByText("No improvements to review yet.");
    expect(screen.getByText(/AGENTLINK_IDEA:/)).toBeTruthy();
    expect(screen.getByText(/AGENTLINK_FINDING:/)).toBeTruthy();
    const job = (name: string) =>
      screen.getByRole<HTMLInputElement>("checkbox", { name });
    const review = () =>
      screen.getByRole<HTMLSelectElement>("combobox", {
        name: /Code review job/,
      });
    const save = async () => {
      fireEvent.click(button("Save jobs"));
      await waitFor(() => expect(review().disabled).toBe(false));
    };
    fireEvent.click(job("Scan release notes"));
    fireEvent.click(job("Read the forum"));
    fireEvent.change(review(), { target: { value: "j3" } });
    await save();
    expect(job("Scan release notes").checked).toBe(true);
    expect(job("Review the code").checked).toBe(false);
    expect(review().value).toBe("j3");
    expect(button("Save jobs").disabled).toBe(true);
    fireEvent.click(job("Scan release notes"));
    await save();
    fireEvent.change(review(), { target: { value: "" } });
    await save();
    // Each save sends only what changed, so it cannot undo another tab's.
    expect(
      calls
        .filter(({ route }) => route.startsWith("PUT"))
        .map(({ body }) => body),
    ).toEqual([
      { jobIds: ["j1", "j2"], reviewJobId: "j3" },
      { jobIds: ["j2"] },
      { reviewJobId: null },
    ]);

    candidates = [
      {
        ...candidate,
        decisions: [],
        evidence: [
          {
            kind: "finding",
            type: "test",
            jobId: "j3",
            runId: "run-9",
            title: "Restart is untested",
            detail: "<b>No test</b>",
            files: ["src/a.ts", "src/b.ts"],
            at: 3,
          },
        ],
      },
    ];
    fireEvent.click(button("Refresh"));
    await showCandidate();
    expect(screen.getByText(/Code review · test · Run run-9/)).toBeTruthy();
    expect(screen.getByText("<b>No test</b>")).toBeTruthy();
    expect(screen.getByText("src/a.ts, src/b.ts")).toBeTruthy();
    fireEvent.click(button("All tasks"));
    expect(screen.getByRole("dialog", { name: "Tasks" })).toBeTruthy();
  });

  it("renders untrusted evidence as text and requires a separate owner-written approval after Build", async () => {
    let decisions = [{ decision: "defer", reason: "Not needed yet", at: 1 }];
    let task: { taskId?: string; objective?: string } = {};
    const calls = stubFetch({
      [`GET ${API}`]: () => ({
        ...backlog(decisions),
        candidates: [{ ...candidate, decisions, ...task }],
      }),
      [`POST ${CANDIDATE_API}/decision`]: () => {
        decisions = [...decisions, DECISION];
        return {};
      },
      [`POST ${CANDIDATE_API}/approve`]: (body) => {
        task = {
          taskId: "t1",
          objective: (body as { objective: string }).objective,
        };
        return {};
      },
    });
    const dialog = await showBacklog();
    await showCandidate();
    expect(screen.getByText("Make skipped checks easier to see")).toBeTruthy();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(screen.getByText("javascript:alert(1)")).toBeTruthy();
    expect(dialog.querySelector("img, a")).toBeNull();
    expect(screen.getByText("Not needed yet")).toBeTruthy();
    expect(screen.queryByText("Approve coding task")).toBeNull();

    fireEvent.change(screen.getByLabelText("Decision"), {
      target: { value: "build" },
    });
    const reason = screen.getByLabelText<HTMLTextAreaElement>("Reason");
    expect(reason.maxLength).toBe(1_000);
    fireEvent.input(reason, { target: { value: " \n " } });
    expect(button("Record decision").disabled).toBe(true);
    fireEvent.input(reason, { target: { value: " Useful for owners " } });
    fireEvent.click(button("Record decision"));
    await screen.findByText("Useful for owners");
    expect(calls.at(-2)).toEqual({
      route: `POST ${CANDIDATE_API}/decision`,
      body: { decision: "build", reason: "Useful for owners" },
    });
    expect(calls.at(-1)?.route).toBe(`GET ${API}`);

    const objective =
      screen.getByLabelText<HTMLTextAreaElement>(/Task objective/);
    expect(objective.maxLength).toBe(2_000);
    expect(objective.value).toBe("");
    expect(button("Approve coding task").disabled).toBe(true);
    expect(
      screen.getByText(
        /default branch of https:\/\/github.com\/reefbarman\/agentlink/,
      ),
    ).toBeTruthy();
    fireEvent.input(objective, {
      target: { value: " Explain skipped checks in Tasks. " },
    });
    fireEvent.click(button("Approve coding task"));
    await screen.findByText("Explain skipped checks in Tasks.");
    expect(calls.at(-2)).toEqual({
      route: `POST ${CANDIDATE_API}/approve`,
      body: { approved: true, objective: "Explain skipped checks in Tasks." },
    });
    expect(calls.at(-1)?.route).toBe(`GET ${API}`);
    expect(screen.queryByText("Approve coding task")).toBeNull();
    expect(calls.some(({ route }) => route.includes("/publish"))).toBe(false);
    fireEvent.click(button("Open task"));
    await waitFor(() => expect(calls.at(-1)?.route).toBe("GET /api/tasks/t1"));
  });

  it.each([
    "latest decision is not Build",
    "tasks are disabled",
    "task is missing",
  ])("does not offer approval when %s", async (scenario) => {
    stubFetch({
      [`GET ${API}`]: () => ({
        ...backlog([], scenario !== "tasks are disabled"),
        candidates: [
          {
            ...candidate,
            decisions:
              scenario === "latest decision is not Build"
                ? [
                    DECISION,
                    { decision: "defer", reason: "Not this cycle", at: 1 },
                  ]
                : [DECISION],
            ...(scenario === "task is missing"
              ? { taskId: "t1", taskMissing: true }
              : {}),
          },
        ],
      }),
    });
    await showBacklog();
    await showCandidate();
    expect(screen.queryByText("Approve coding task")).toBeNull();
    expect(screen.queryByText("Open task")).toBeNull();
    if (scenario === "task is missing") {
      expect(screen.getByText(/task ID t1 is reserved/)).toBeTruthy();
    }
  });

  it("shows the full report as text and reopens a settled decision with a reason", async () => {
    let reopened = false;
    const covered = { decision: "covered", reason: "Fixed already", at: 2 };
    const calls = stubFetch({
      [`GET ${API}`]: () => ({
        ...backlog(),
        candidates: [
          {
            ...candidate,
            evidence: [
              {
                ...candidate.evidence[0],
                detail: "<b>It broke</b>",
                suggestion: "Try this",
                version: "1.135.0",
              },
            ],
            decisions: reopened
              ? [covered, { decision: "reopen", reason: "Still broken", at: 3 }]
              : [covered],
            ...(reopened ? {} : { taskId: "t1", canReopen: true }),
          },
        ],
      }),
      [`POST ${CANDIDATE_API}/reopen`]: () => {
        reopened = true;
        return {};
      },
    });
    await showBacklog();
    await showCandidate();
    expect(screen.getByText(/<b>It broke<\/b>/)).toBeTruthy();
    expect(screen.getByText(/Try this/)).toBeTruthy();
    expect(screen.getByText(/improvement · 1\.135\.0/)).toBeTruthy();
    expect(button("Reopen").disabled).toBe(true);
    fireEvent.input(screen.getByLabelText(/Why reopen this/), {
      target: { value: " Still broken " },
    });
    fireEvent.click(button("Reopen"));
    await screen.findByText("Still broken");
    expect(calls.at(-2)).toEqual({
      route: `POST ${CANDIDATE_API}/reopen`,
      body: { reason: "Still broken" },
    });
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(screen.queryByText("Open task")).toBeNull();
    expect(screen.getAllByText(/Reopened/)).toHaveLength(2);
  });

  it("says that a finding is held for related work", async () => {
    stubFetch({
      [`GET ${API}`]: () => ({
        ...backlog(),
        candidates: [
          {
            ...candidate,
            held: true,
            decisions: [{ decision: "hold", reason: "Too small", at: 2 }],
          },
        ],
      }),
    });
    await showBacklog();
    await screen.findByText("Held for related work");
    expect(screen.getByText("Held")).toBeTruthy();
    expect(screen.getByText("Too small")).toBeTruthy();
  });

  it("shows the question and proposals of an item left to the owner", async () => {
    const calls = stubFetch({
      [`GET ${API}`]: () => ({
        ...backlog(),
        candidates: [
          {
            ...candidate,
            taskId: "t1",
            canReopen: true,
            needsAnswer: true,
            decisions: [
              {
                decision: "defer",
                reason: "Needs a product decision",
                question: "Which one?",
                options: ["Do this", "Leave it"],
                at: 2,
              },
            ],
          },
        ],
      }),
      [`POST ${CANDIDATE_API}/reopen`]: () => ({}),
    });
    await showBacklog();
    await showCandidate();
    expect(screen.getByText(/^Needs your decision/)).toBeTruthy();
    expect(screen.getByText("Which one?")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("radio", { name: "Do this (recommended)" }),
    );
    fireEvent.click(button("Send answer"));
    await waitFor(() =>
      expect(calls).toContainEqual({
        route: `POST ${CANDIDATE_API}/reopen`,
        body: { reason: "Do this" },
      }),
    );
  });

  it("pauses automatic work, stops what is running and resumes", async () => {
    let state: { pausedAt?: number; running: number } = { running: 1 };
    const calls = stubFetch({
      [`GET ${API}`]: () => ({ ...backlog(), ...state }),
      [`PUT ${API}/pause`]: (body) => {
        const next = body as { paused: boolean; stopRunning?: boolean };
        state = {
          ...(next.paused ? { pausedAt: 5 } : {}),
          running: next.stopRunning ? 0 : state.running,
        };
        return {};
      },
    });
    await showBacklog();
    await screen.findByText(/1 running now/);
    expect(button("Pause and stop running work")).toBeTruthy();
    fireEvent.click(button("Pause automatic work"));
    await screen.findByText(/Paused since/);
    fireEvent.click(button("Stop running work"));
    await waitFor(() => expect(screen.queryByText(/running now/)).toBeNull());
    await waitFor(() =>
      expect(button("Resume automatic work").disabled).toBe(false),
    );
    fireEvent.click(button("Resume automatic work"));
    await screen.findByRole("button", { name: "Pause automatic work" });
    expect(
      calls.filter(({ route }) => route.startsWith("PUT")).map((c) => c.body),
    ).toEqual([
      { paused: true },
      { paused: true, stopRunning: true },
      { paused: false },
    ]);
  });

  it("requires a successful refresh after saving when the follow-up read fails", async () => {
    let decisions = [DECISION];
    let fail = false;
    const calls = stubFetch({
      [`GET ${API}`]: () =>
        fail ? Response.json({}, { status: 503 }) : backlog(decisions),
      [`POST ${CANDIDATE_API}/decision`]: () => {
        fail = true;
        decisions = [
          ...decisions,
          { decision: "defer", reason: "Wait for feedback", at: 3 },
        ];
        return {};
      },
    });
    await showBacklog();
    await showCandidate();
    fireEvent.input(screen.getByLabelText(/Task objective/), {
      target: { value: "Draft written before refresh" },
    });
    fireEvent.change(screen.getByLabelText("Decision"), {
      target: { value: "defer" },
    });
    fireEvent.input(screen.getByLabelText("Reason"), {
      target: { value: "Wait for feedback" },
    });
    fireEvent.click(button("Record decision"));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Saved, but/,
    );
    expect(button("Approve coding task").disabled).toBe(true);
    expect(calls.filter(({ route }) => route.startsWith("POST")).length).toBe(
      1,
    );
    fail = false;
    fireEvent.click(button("Refresh"));
    await screen.findByText("Wait for feedback");
    expect(screen.queryByText("Approve coding task")).toBeNull();
  });
});
