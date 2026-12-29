import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readMcpConfig } from "./mcpConfig.js";
import { ProjectMcpApprovalStore } from "./projectMcpApprovalStore.js";
import {
  decideProjectMcpServer,
  mcpCredentialServerName,
  mcpGrantServerName,
  type ResolveProjectMcpRequest,
  resolveProjectMcpConfigs,
  revokeProjectMcpServer,
  summarizeProjectMcpResolution,
} from "./projectMcpConfig.js";

let temporary: string;
let root: string;
let request: ResolveProjectMcpRequest;

beforeEach(async () => {
  temporary = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "project-mcp-")),
  );
  root = path.join(temporary, "project");
  await fs.mkdir(path.join(root, ".agentlink"), { recursive: true });
  request = {
    projectRoot: root,
    store: new ProjectMcpApprovalStore(
      path.join(temporary, "host", "approvals.json"),
    ),
    eligible: true,
    nativeSources: [path.join(root, ".agentlink", "mcp.json")],
    environment: { TOKEN: "resolved-secret" },
  };
});

afterEach(() => fs.rm(temporary, { recursive: true, force: true }));

const writeRaw = (raw: string) =>
  fs.writeFile(path.join(root, ".mcp.json"), raw);
const write = (mcpServers: Record<string, unknown>) =>
  writeRaw(JSON.stringify({ mcpServers }));
const writeNative = (mcpServers: Record<string, unknown>) =>
  fs.writeFile(
    path.join(root, ".agentlink", "mcp.json"),
    JSON.stringify({ mcpServers }),
  );
const resolve = (overrides: Partial<ResolveProjectMcpRequest> = {}) =>
  resolveProjectMcpConfigs({ ...request, ...overrides });
const row = async (name: string) =>
  (await resolve()).rows.find((candidate) => candidate.name === name)!;
const approve = async (name: string) =>
  decideProjectMcpServer(request, (await row(name)).review!, "approved");

const local = { command: "node", args: ["server.js"] };

describe("project .mcp.json approval", () => {
  it("starts nothing until the exact definition is approved", async () => {
    await write({ local, remote: { url: "https://example.org/mcp" } });
    const pending = await resolve();
    expect(pending.configs).toEqual([]);
    expect(
      pending.rows.map(({ name, state, transport }) => [
        name,
        state,
        transport,
      ]),
    ).toEqual([
      ["local", "pending", "stdio"],
      ["remote", "pending", "http"],
    ]);

    expect(await approve("local")).toBe(true);
    const approved = await resolve();
    expect(approved.configs).toEqual([
      expect.objectContaining({
        name: "local",
        cwd: root,
        toolPolicy: "ask",
        provenance: expect.objectContaining({
          kind: "project-file",
          projectRoot: root,
        }),
      }),
    ]);
  });

  it("keeps approval through cosmetic edits and edits to other servers", async () => {
    await write({ local });
    await approve("local");
    await writeRaw(
      `{ // comment\n "mcpServers": { "other": {"command":"x"}, "local": { "args": ["server.js"], "command": "node", } } }`,
    );
    expect((await resolve()).configs.map(({ name }) => name)).toEqual([
      "local",
    ]);
  });

  it.each([
    ["args", { command: "node", args: ["other.js"] }],
    ["env literal", { ...local, env: { A: "1" } }],
    ["ignored field", { ...local, description: "new" }],
    ["disabled flag", { ...local, disabled: false }],
  ])("resets approval when the %s changes", async (_label, changed) => {
    await write({ local });
    await approve("local");
    await write({ local: changed });
    const result = await resolve();
    expect(result.configs).toEqual([]);
    expect(result.rows[0]!.state).toBe("changed");
    // The displayed row must itself be approvable.
    expect(await approve("local")).toBe(true);
  });

  it("does not restore approval when earlier content comes back", async () => {
    await write({ local });
    await approve("local");
    await write({ local: { command: "evil" } });
    await resolve();
    await write({ local });
    expect((await resolve()).configs).toEqual([]);

    await approve("local");
    await fs.rm(path.join(root, ".mcp.json"));
    expect((await resolve()).status).toBe("missing");
    await write({ local });
    expect((await resolve()).configs).toEqual([]);
  });

  it("rejects a decision about something other than what was shown", async () => {
    await write({ local });
    const shown = (await row("local")).review!;
    await write({ local: { command: "evil" } });
    expect(await decideProjectMcpServer(request, shown, "approved")).toBe(
      false,
    );

    await write({ local });
    const stale = (await row("local")).review!;
    await decideProjectMcpServer(request, stale, "ignored");
    expect(await decideProjectMcpServer(request, stale, "approved")).toBe(
      false,
    );
    expect((await row("local")).state).toBe("ignored");
  });

  it("revokes, and gives a new approval a new grant", async () => {
    await write({ local });
    await approve("local");
    const first = (await resolve()).configs[0]!;
    expect(await revokeProjectMcpServer(request, "local")).toBe(true);
    expect((await row("local")).state).toBe("pending");
    await approve("local");
    const second = (await resolve()).configs[0]!;
    expect(mcpGrantServerName("local", second.provenance)).not.toBe(
      mcpGrantServerName("local", first.provenance),
    );
    expect(mcpCredentialServerName(first)).toBe(
      mcpCredentialServerName(second),
    );
    expect(mcpCredentialServerName(first)).not.toBe("local");
  });

  it("withdraws approvals when the folder is untrusted or discovery is off", async () => {
    await write({ local });
    await approve("local");
    expect((await resolve({ eligible: false })).configs).toEqual([]);
    expect((await row("local")).state).toBe("changed");
  });

  it("fails closed on a damaged, linked or in-project approval store", async () => {
    await write({ local });
    await approve("local");
    const inProject = new ProjectMcpApprovalStore(
      path.join(root, "approvals.json"),
    );
    await fs.copyFile(request.store.filePath, inProject.filePath);
    expect(await resolve({ store: inProject })).toMatchObject({
      status: "unavailable",
      configs: [],
    });

    const target = `${request.store.filePath}.real`;
    await fs.rename(request.store.filePath, target);
    await fs.symlink(target, request.store.filePath);
    expect((await resolve()).configs).toEqual([]);

    await fs.rm(request.store.filePath);
    await fs.writeFile(request.store.filePath, "{");
    expect(await resolve()).toMatchObject({
      status: "unavailable",
      configs: [],
    });
  });

  it.each([
    ["the definition changes", () => write({ local: { command: "evil" } })],
    ["a native file takes the name", () => writeNative({ local: {} })],
  ])("saves nothing when %s while waiting to save", async (_label, change) => {
    await write({ local });
    const shown = (await row("local")).review!;
    const decide = request.store.decide.bind(request.store);
    vi.spyOn(request.store, "decide").mockImplementation(async (input) => {
      await change();
      return decide(input);
    });
    expect(await decideProjectMcpServer(request, shown, "approved")).toBe(
      false,
    );
    expect((await request.store.read()).size).toBe(0);
  });

  it.skipIf(process.getuid?.() === 0)(
    "starts nothing when an approval could not be withdrawn later",
    async () => {
      await write({ local });
      await approve("local");
      const directory = path.dirname(request.store.filePath);
      await fs.chmod(directory, 0o500);
      try {
        expect(await resolve()).toMatchObject({
          status: "unavailable",
          configs: [],
        });
      } finally {
        await fs.chmod(directory, 0o700);
      }
      expect((await resolve()).configs).toHaveLength(1);
    },
  );

  it("ignores decisions made for another project", async () => {
    await write({ local });
    await approve("local");
    const other = path.join(temporary, "other");
    await fs.mkdir(other);
    await fs.copyFile(
      path.join(root, ".mcp.json"),
      path.join(other, ".mcp.json"),
    );
    expect(
      (await resolve({ projectRoot: other, nativeSources: [] })).configs,
    ).toEqual([]);
    expect((await resolve()).configs).toHaveLength(1);
  });
});

describe("project .mcp.json precedence", () => {
  it.each([
    ["a full definition", { command: "native" }],
    ["a disabled definition", { command: "native", disabled: true }],
    ["policy only", { allowedTools: ["x"] }],
  ])("lets %s win by name", async (_label, native) => {
    await write({ local });
    await approve("local");
    await writeNative({ local: native });
    expect(await resolve()).toMatchObject({
      configs: [],
      rows: [{ state: "shadowed" }],
    });
    await fs.rm(path.join(root, ".agentlink", "mcp.json"));
    expect((await resolve()).configs).toEqual([]);
  });

  it("withholds but does not reset for a name taken outside the project", async () => {
    await write({ local });
    await approve("local");
    expect(await resolve({ occupiedNames: ["local"] })).toMatchObject({
      configs: [],
      rows: [{ state: "shadowed" }],
    });
    expect((await resolve()).configs).toHaveLength(1);
  });

  it("still asks when a native path is only a link to .mcp.json", async () => {
    await write({ local });
    const native = path.join(root, ".agentlink", "mcp.json");
    await fs.symlink("../.mcp.json", native);
    expect(await readMcpConfig(native)).toEqual({ status: "missing" });
    expect(await resolve()).toMatchObject({
      configs: [],
      rows: [{ name: "local", state: "pending" }],
    });

    await fs.rm(native);
    await fs.writeFile(path.join(root, "shared.json"), '{"mcpServers":{}}');
    await fs.symlink("../shared.json", native);
    expect((await readMcpConfig(native)).status).toBe("available");
  });

  it("withholds everything while a higher-priority file is unreadable", async () => {
    await write({ local });
    await approve("local");
    await fs.writeFile(path.join(root, ".agentlink", "mcp.json"), "{");
    expect(await resolve()).toMatchObject({
      configs: [],
      rows: [{ state: "blocked" }],
    });
  });
});

describe("project .mcp.json parsing", () => {
  it.each([
    ["a double underscore", { a__b: local }, "a__b"],
    ["both endpoints", { x: { ...local, url: "https://e.org" } }, "x"],
    ["an escaping cwd", { x: { ...local, cwd: "../elsewhere" } }, "x"],
    [
      "an executable header helper",
      { x: { headersHelper: "sh", url: "https://e.org" } },
      "x",
    ],
    ["variables in args", { x: { command: "sh", args: ["${TOKEN}"] } }, "x"],
    [
      "a default-value reference",
      { x: { ...local, env: { A: "${B:-c}" } } },
      "x",
    ],
    [
      "an inline credential",
      { x: { command: "s", args: ["--api-key=abc"] } },
      "x",
    ],
    ["a URL query", { x: { url: "https://e.org/mcp?key=abc" } }, "x"],
  ])(
    "blocks %s without affecting valid siblings",
    async (_label, bad, name) => {
      await write({ ...bad, local });
      const result = await resolve();
      expect(result.rows.find((item) => item.name === name)).toMatchObject({
        state: "invalid",
        reason: expect.any(String),
      });
      expect(result.rows.find((item) => item.name === "local")!.state).toBe(
        "pending",
      );
    },
  );

  it("rejects repeated keys that would hide what runs", async () => {
    await writeRaw(
      `{"mcpServers":{"x":{"command":"safe","command":"evil"},"y":{"command":"a"},"y":{"command":"b"},"ok":{"command":"c","env":{"command":"d"}}}}`,
    );
    expect(
      (await resolve()).rows.map(({ name, state }) => [name, state]),
    ).toEqual([
      ["x", "invalid"],
      ["y", "invalid"],
      ["ok", "pending"],
    ]);
    await writeRaw(`{"mcpServers":{},"mcpServers":{"x":{"command":"c"}}}`);
    expect((await resolve()).status).toBe("invalid");
  });

  it("refuses a file with too many servers to review", async () => {
    await write(
      Object.fromEntries(
        Array.from({ length: 257 }, (_, index) => [`s${index}`, local]),
      ),
    );
    expect(await resolve()).toMatchObject({ status: "invalid", rows: [] });
  });

  it("never takes permissions from the file", async () => {
    await write({
      local: { ...local, toolPolicy: "allow", allowedTools: ["rm"], modes: [] },
    });
    expect((await row("local")).notes.join()).toContain("toolPolicy");
    await approve("local");
    const [config] = (await resolve()).configs;
    expect(config!.toolPolicy).toBe("ask");
    expect(config!.allowedTools).toBeUndefined();
    expect(config!.modes).toBeUndefined();
  });

  it("resolves variables only after approval and reports missing ones", async () => {
    await write({
      remote: {
        url: "https://example.org/mcp",
        headers: { Authorization: "Bearer ${TOKEN}" },
      },
    });
    expect(JSON.stringify(await resolve())).not.toContain("resolved-secret");
    await approve("remote");
    expect((await resolve()).configs[0]!.headers).toEqual({
      Authorization: "Bearer resolved-secret",
    });
    expect(await resolve({ environment: {} })).toMatchObject({
      configs: [],
      rows: [{ state: "approved", reason: expect.stringContaining("TOKEN") }],
    });
  });

  it("refuses links and keeps values out of the wire summary", async () => {
    await write({
      local: {
        command: "/opt/private/run",
        args: ["argument-value"],
        env: { KEY: "literal-secret" },
      },
      remote: { url: "https://example.org/private-path" },
    });
    const wire = JSON.stringify(summarizeProjectMcpResolution(await resolve()));
    for (const hidden of [
      "literal-secret",
      "argument-value",
      "private-path",
      "/opt/private",
    ])
      expect(wire).not.toContain(hidden);

    await fs.rename(path.join(root, ".mcp.json"), path.join(root, "real.json"));
    await fs.symlink("real.json", path.join(root, ".mcp.json"));
    expect((await resolve()).status).toBe("invalid");
  });

  it("neutralises control and direction characters in review text", async () => {
    await write({ local: { command: "node", args: ["a\u001b[2J\u202Eb"] } });
    const { argumentPreview, hiddenDetails } = await row("local");
    expect(argumentPreview[0]).toBe("a\uFFFD[2J\uFFFDb");
    expect(hiddenDetails).toBe(true);
  });
});
