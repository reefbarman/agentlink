import type { McpSkill } from "@agentlink/node-host";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Memento, QuickPickItem } from "vscode";
import type { McpClientHub } from "../agent/McpClientHub.js";
import {
  approvedMcpSkills,
  manageMcpSkills,
  refreshApprovedMcpSkills,
} from "./mcpSkillConsent.js";

const vscode = vi.hoisted(() => ({
  workspace: { isTrusted: true },
  window: {
    showQuickPick: vi.fn(),
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
  },
}));
vi.mock("vscode", () => vscode);

const one: McpSkill = {
  uri: "skill://server/one",
  name: "One",
  description: "Description one",
  revision: "rev-one",
  paths: ["references/private.md"],
};
const two: McpSkill = {
  ...one,
  uri: "skill://server/two",
  name: "Two",
};

function memory() {
  const data = new Map<string, unknown>();
  const state = {
    keys: () => [...data.keys()],
    get: (key: string, fallback?: unknown) => data.get(key) ?? fallback,
    update: vi.fn(async (key: string, value: unknown) => {
      data.set(key, value);
    }),
  };
  return { data, state: state as Memento, update: state.update };
}

function host(skills: McpSkill[] = [one, two]) {
  const identities = new Map([
    ["server", "opaque-server-identity"],
    ["other", "opaque-other-identity"],
  ]);
  const listSkills = vi.fn(async (_name: string) => skills);
  const hub = {
    getServerInfos: () => [
      ...[...identities.keys()].map((name) => ({ name, status: "connected" })),
      { name: "unsupported", status: "connected" },
      { name: "offline", status: "disconnected" },
    ],
    getSkillServerIdentity: (name: string) => identities.get(name),
    listSkills,
  } as unknown as McpClientHub;
  return { hub, identities, listSkills };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pickOneSkill() {
  vscode.window.showQuickPick
    .mockImplementationOnce((items: QuickPickItem[]) => items[0])
    .mockImplementationOnce((items: QuickPickItem[]) => items.slice(0, 1));
}

beforeEach(() => {
  vi.resetAllMocks();
  vscode.workspace.isTrusted = true;
  vscode.window.showWarningMessage.mockImplementation(
    (_message, _options, action) => action,
  );
});

describe("MCP workspace skill consent", () => {
  it("offers only connected skill-capable servers and persists only exact approval hashes", async () => {
    const { hub, listSkills } = host();
    const { data, state, update } = memory();
    pickOneSkill();
    expect(await manageMcpSkills(hub, state)).toBe(true);
    expect(
      vscode.window.showQuickPick.mock.calls[0][0].map(
        (row: QuickPickItem) => row.label,
      ),
    ).toEqual(["server", "other"]);
    expect(vscode.window.showQuickPick).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        expect.objectContaining({
          label: "One",
          description: expect.stringContaining(
            `MCP server: server · ${one.uri}`,
          ),
          detail: "Description one",
          picked: false,
        }),
      ]),
      expect.objectContaining({ canPickMany: true }),
    );
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("MCP server server"),
      expect.objectContaining({
        modal: true,
        detail: expect.stringMatching(/names and descriptions.*on demand/),
      }),
      "Save Skill Approvals",
    );
    expect(listSkills.mock.calls).toEqual([["server"], ["server"]]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...data.values()])).toMatch(
      /^\[\{"[a-f0-9]{64}":\["[a-f0-9]{64}"\]\}\]$/,
    );
    expect(approvedMcpSkills(hub, state)).toEqual([
      { server: "server", skill: one },
    ]);
  });

  it("keeps Quick Pick metadata plain, single-line, and bounded", async () => {
    const { hub } = host([
      {
        ...one,
        name: "$(verified)\u202e\nOne",
        description: `\u001b[31mtext\u001b[0m\u2066\n${"a".repeat(400)}`,
      },
    ]);
    const { state, update } = memory();
    vscode.window.showQuickPick
      .mockImplementationOnce((items: QuickPickItem[]) => items[0])
      .mockResolvedValueOnce(undefined);
    expect(await manageMcpSkills(hub, state)).toBe(false);
    expect(vscode.window.showQuickPick.mock.calls[1][0][0]).toMatchObject({
      label: "＄(verified) One",
      detail: `text ${"a".repeat(194)}…`,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation and refuses trust loss or a changed revision", async () => {
    const { hub, listSkills } = host();
    const { state, update } = memory();
    pickOneSkill();
    vscode.window.showWarningMessage.mockResolvedValueOnce(undefined);
    expect(await manageMcpSkills(hub, state)).toBe(false);
    pickOneSkill();
    vscode.window.showWarningMessage.mockImplementationOnce(() => {
      vscode.workspace.isTrusted = false;
      return "Save Skill Approvals";
    });
    expect(await manageMcpSkills(hub, state)).toBe(false);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(false);
    expect(await manageMcpSkills(hub, state)).toBe(false);
    expect(listSkills).toHaveBeenCalledTimes(2);
    vscode.workspace.isTrusted = true;
    pickOneSkill();
    listSkills
      .mockResolvedValueOnce([one])
      .mockResolvedValueOnce([{ ...one, revision: "revised" }]);
    expect(await manageMcpSkills(hub, state)).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the approved snapshot visible during an unchanged refresh", async () => {
    const { hub } = host();
    const { state } = memory();
    pickOneSkill();
    await manageMcpSkills(hub, state);
    await refreshApprovedMcpSkills(hub, state);
    const pending = refreshApprovedMcpSkills(hub, state);
    expect(approvedMcpSkills(hub, state)).toEqual([
      { server: "server", skill: one },
    ]);
    expect(await pending).toBe(false);
  });

  it("preselects saved revisions and revokes a server when all its skills are unchecked", async () => {
    const { hub, listSkills } = host();
    const { state } = memory();
    pickOneSkill();
    await manageMcpSkills(hub, state);
    vscode.window.showQuickPick
      .mockImplementationOnce((items: QuickPickItem[]) => items[0])
      .mockImplementationOnce((items: QuickPickItem[]) => {
        expect(items.map((row) => row.picked)).toEqual([true, false]);
        return [];
      });
    expect(await manageMcpSkills(hub, state)).toBe(true);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    listSkills.mockClear();
    await refreshApprovedMcpSkills(hub, state);
    expect(listSkills).not.toHaveBeenCalled();
  });

  it("offers to revoke saved approvals even in a fresh hub with no connected servers", async () => {
    const { state } = memory();
    pickOneSkill();
    await manageMcpSkills(host().hub, state);
    const offline = host();
    offline.identities.clear();
    vscode.window.showQuickPick.mockImplementationOnce(
      (items: QuickPickItem[]) => {
        expect(items).toEqual([
          expect.objectContaining({ label: "Revoke all MCP skill approvals" }),
        ]);
        return items[0];
      },
    );
    expect(await manageMcpSkills(offline.hub, state)).toBe(true);
    expect(offline.listSkills).not.toHaveBeenCalled();
    expect(await refreshApprovedMcpSkills(host().hub, state)).toBe(false);
  });

  it("refreshes only remembered servers and repopulates only exact, unambiguous revisions", async () => {
    const { state } = memory();
    pickOneSkill();
    await manageMcpSkills(host().hub, state);
    const { hub, identities, listSkills } = host([one, one, two]);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    expect(listSkills.mock.calls).toEqual([["server"]]);
    expect(approvedMcpSkills(hub, state)).toEqual([
      { server: "server", skill: one },
    ]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(false);

    const original = identities.get("server")!;
    identities.delete("server");
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    identities.set("server", "changed-identity");
    listSkills.mockClear();
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(false);
    expect(listSkills).not.toHaveBeenCalled();
    identities.set("server", original);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    listSkills.mockResolvedValueOnce([
      { ...one, revision: "new-revision" },
      one,
    ]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    listSkills.mockResolvedValueOnce([{ ...one, revision: "new-revision" }]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(false);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
  });

  it("drops a stale in-flight result and coalesces overlapping refreshes", async () => {
    const { hub, identities, listSkills } = host();
    const { state } = memory();
    pickOneSkill();
    await manageMcpSkills(hub, state);
    listSkills.mockClear();
    const catalog = deferred<McpSkill[]>();
    const started = deferred<void>();
    listSkills.mockImplementationOnce(() => {
      started.resolve();
      return catalog.promise;
    });
    const a = refreshApprovedMcpSkills(hub, state);
    const b = refreshApprovedMcpSkills(hub, state);
    await started.promise;
    expect(listSkills).toHaveBeenCalledExactlyOnceWith("server");
    const original = identities.get("server")!;
    identities.delete("server");
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    identities.set("server", original);
    catalog.resolve([one]);
    await Promise.all([a, b]);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    expect(approvedMcpSkills(hub, state)).toEqual([
      { server: "server", skill: one },
    ]);
  });

  it("fails closed when listing fails, trust is lost, or persisted approvals are revoked", async () => {
    const { hub, listSkills } = host();
    const { data, state } = memory();
    pickOneSkill();
    await manageMcpSkills(hub, state);
    await refreshApprovedMcpSkills(hub, state);
    listSkills.mockRejectedValueOnce(new Error("untrusted server error"));
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    vscode.workspace.isTrusted = false;
    expect(approvedMcpSkills(hub, state)).toEqual([]);
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    vscode.workspace.isTrusted = true;
    expect(await refreshApprovedMcpSkills(hub, state)).toBe(true);
    data.clear();
    expect(approvedMcpSkills(hub, state)).toEqual([]);
  });
});
