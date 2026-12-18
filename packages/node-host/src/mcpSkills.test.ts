import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { listMcpSkills, readMcpSkillFile } from "./mcpSkills.js";

// Same entry and manifest as AICP's mcpskills TestEntryWireMatchesSpecShape;
// the supporting-file example uses AICP SkillFileURI's segment escaping.
const uri = "skill://default/git-workflow/SKILL.md";
const skillText = `---
name: git-workflow
description: Follow this team's Git conventions for branching and commits
license: Apache-2.0
---

# Git workflow
`;
const path = "references/Guide français.md";
const fileUri =
  "skill://default/git-workflow/references/Guide%20fran%C3%A7ais.md";
const fileText = "Référence\r\n";
const resource = (uri: string, text: string) => ({
  uri,
  digest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
  size: Buffer.byteLength(text, "utf8"),
});
const fixture = {
  uri,
  frontmatter: {
    name: "git-workflow",
    description: "Follow this team's Git conventions for branching and commits",
    license: "Apache-2.0",
  },
  resources: [resource(uri, skillText), resource(fileUri, fileText)],
};
const content = { uri: fileUri, text: fileText, mimeType: "text/markdown" };

function wirePeer(
  get: unknown = fixture,
  read: unknown = { contents: [content] },
  listed: unknown = fixture,
) {
  return vi.fn(async (method: string, _params: Record<string, string>) => {
    if (method === "skills/list") return { skills: [listed] };
    if (method === "skills/get") return { skill: get };
    return read;
  });
}

describe("MCP skills verification", () => {
  it("uses the exact wire URI and counts text by its original UTF-8 bytes", async () => {
    const request = wirePeer();
    const [skill] = await listMcpSkills(request);
    expect(skill).toEqual({
      uri,
      name: fixture.frontmatter.name,
      description: fixture.frontmatter.description,
      revision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      paths: ["SKILL.md", path],
    });
    expect(request.mock.calls).toEqual([["skills/list", {}]]);
    await expect(readMcpSkillFile(request, skill, path)).resolves.toBe(
      fileText,
    );
    expect(request.mock.calls.slice(1)).toEqual([
      ["skills/get", { uri }],
      ["resources/read", { uri: fileUri }],
    ]);
  });

  it("hashes order-independent frontmatter and resource sets, including supporting-file digests", async () => {
    const reordered = {
      ...fixture,
      frontmatter: Object.fromEntries(
        Object.entries(fixture.frontmatter).reverse(),
      ),
      resources: [...fixture.resources].reverse(),
    };
    const request = wirePeer(reordered, {
      contents: [{ uri, text: skillText }],
    });
    const [skill] = await listMcpSkills(request);
    await expect(readMcpSkillFile(request, skill, "SKILL.md")).resolves.toBe(
      skillText,
    );
    const stale = wirePeer({
      ...fixture,
      resources: [fixture.resources[0], resource(fileUri, "changed")],
    });
    await expect(readMcpSkillFile(stale, skill, "SKILL.md")).rejects.toThrow(
      "manifest changed",
    );
    expect(stale.mock.calls).toEqual([["skills/get", { uri }]]);
    const binary = wirePeer({ ...fixture, resources: "dynamic" });
    await expect(readMcpSkillFile(binary, skill, "SKILL.md")).rejects.toThrow(
      "unverifiable",
    );
    expect(binary.mock.calls).toEqual([["skills/get", { uri }]]);
  });

  it("compares every YAML field, not only the skill name and description", async () => {
    const tampered = {
      ...fixture,
      frontmatter: { ...fixture.frontmatter, license: "MIT" },
    };
    const request = wirePeer(
      tampered,
      { contents: [{ uri, text: skillText }] },
      tampered,
    );
    const [skill] = await listMcpSkills(request);
    await expect(readMcpSkillFile(request, skill, "SKILL.md")).rejects.toThrow(
      "YAML frontmatter",
    );
  });

  it.each([
    ["wrong URI", [{ ...content, uri }], "different resource URI"],
    ["multiple contents", [content, content], "exactly one"],
    [
      "binary",
      [{ uri: fileUri, blob: Buffer.from(fileText).toString("base64") }],
      "text resource",
    ],
    ["mixed text and binary", [{ ...content, blob: "" }], "text resource"],
    ["wrong byte size", [{ ...content, text: fileText.slice(1) }], "file size"],
    [
      "different bytes of same length",
      [{ ...content, text: fileText.replace("R", "r") }],
      "file digest",
    ],
  ])("rejects %s", async (_case, contents, reason) => {
    const request = wirePeer(fixture, { contents });
    const [skill] = await listMcpSkills(request);
    await expect(readMcpSkillFile(request, skill, path)).rejects.toThrow(
      reason,
    );
  });

  it.each(["../secret", "/SKILL.md", "a\\b", "a//b", "%2e%2e/file", "C:/file"])(
    "does not send a request for unsafe path %s",
    async (badPath) => {
      const request = wirePeer();
      const [skill] = await listMcpSkills(request);
      request.mockClear();
      await expect(readMcpSkillFile(request, skill, badPath)).rejects.toThrow(
        "Invalid MCP skill path",
      );
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("does not read an unlisted path and rejects unsafe, incomplete and dynamic manifests", async () => {
    const request = wirePeer();
    const [skill] = await listMcpSkills(request);
    await expect(
      readMcpSkillFile(request, skill, "unlisted.md"),
    ).rejects.toThrow("not listed");
    expect(request.mock.calls).toEqual([
      ["skills/list", {}],
      ["skills/get", { uri }],
    ]);
    for (const resources of [
      undefined,
      "dynamic",
      [],
      fixture.resources.slice(1),
      [
        ...fixture.resources,
        resource(fileUri.replace("Guide", "%47uide"), fileText),
      ],
      [
        fixture.resources[0],
        resource(
          fileUri.replace("Guide%20fran%C3%A7ais.md", "%2e%2e/other.md"),
          fileText,
        ),
      ],
      [
        fixture.resources[0],
        resource(fileUri.replace("references/", "references%2F"), fileText),
      ],
      [
        fixture.resources[0],
        resource(fileUri.replace("git-workflow", "another"), fileText),
      ],
      [
        fixture.resources[0],
        { ...fixture.resources[1], size: 16 * 1024 * 1024 },
      ],
      [fixture.resources[0], { ...fixture.resources[1], digest: "sha1:abc" }],
    ]) {
      await expect(
        listMcpSkills(wirePeer(fixture, undefined, { ...fixture, resources })),
      ).resolves.toEqual([]);
    }
  });

  it("terminates cyclic or indefinitely growing pagination and bounds entry count", async () => {
    const loop = vi.fn().mockResolvedValue({ skills: [], nextCursor: "same" });
    await expect(listMcpSkills(loop)).rejects.toThrow("repeated");
    expect(loop.mock.calls).toEqual([
      ["skills/list", {}],
      ["skills/list", { cursor: "same" }],
    ]);
    const more = vi.fn(
      async (_method: string, { cursor }: Record<string, string>) => ({
        skills: [],
        nextCursor: String(Number(cursor ?? 0) + 1),
      }),
    );
    await expect(listMcpSkills(more)).rejects.toThrow("page limit");
    expect(more).toHaveBeenCalledTimes(16);
    const many = vi.fn().mockResolvedValue({ skills: Array(257).fill(null) });
    await expect(listMcpSkills(many)).rejects.toThrow("item limit");
  });
});
