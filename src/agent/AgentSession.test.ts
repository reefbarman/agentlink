import type { AgentConfig, AgentMessage } from "./types.js";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildModeInstructionBlock,
  buildPromptArtifacts,
  buildSystemPrompt,
} from "./systemPrompt.js";

import { AgentSession } from "./AgentSession.js";
import { buildContextLedger } from "@agentlink/protocol/context-ledger";
import type { ContentBlock } from "./providers/types.js";
import type { PersistedActiveSkillState } from "./persistenceContracts.js";
import type { SkillDiagnostic, SkillEntry } from "./skillLoader.js";
import type { SkillCatalogProjection } from "./skillCatalogProjection.js";
import {
  createProjectlessSessionScope,
  type SessionProjectScope,
} from "@agentlink/protocol/workspace-project";
import type { PromptProfileResolution } from "@agentlink/protocol/prompt-profile";

function makeSkillCatalogProjection(
  revision: string,
  omissions: SkillCatalogProjection["omissions"] = [],
): SkillCatalogProjection {
  return {
    schemaVersion: 1,
    revision,
    budgetChars: 1_024,
    renderedChars: 0,
    discoveredCount: omissions.length,
    enabledCount: omissions.length,
    advertisedCount: 0,
    truncatedCount: 0,
    omittedCount: omissions.length,
    sourceChars: 0,
    deferredChars: 0,
    retrievalFallbackRequired: omissions.length > 0,
    advertised: [],
    omissions,
    catalogXml: "",
  };
}

function makePromptArtifacts(
  systemPrompt: string,
  promptProfile: PromptProfileResolution = {
    profile: "compatibility" as const,
    source: "compatibility-default" as const,
    policyRevision: "prompt-profile-policy-v2" as const,
    providerId: "test",
    modelId: "test-model",
  },
  skillDiagnostics: SkillDiagnostic[] = [],
) {
  return {
    systemPrompt,
    promptProfile,
    skills: [],
    skillDiagnostics,
    advertisedRules: [],
    promptBreakdown: {
      sections: [
        { label: "test", chars: systemPrompt.length, estimatedTokens: 1 },
      ],
      totalChars: systemPrompt.length,
      estimatedTokens: 1,
    },
  };
}

// Mock prompt builders so create() doesn't hit the filesystem
vi.mock("./systemPrompt.js", () => {
  const buildSystemPromptMock = vi.fn().mockResolvedValue("mock system prompt");
  const buildPromptArtifactsMock = vi
    .fn()
    .mockResolvedValue(makePromptArtifacts("mock system prompt"));
  const buildModeInstructionBlockMock = vi
    .fn()
    .mockImplementation((mode: string) =>
      Promise.resolve(`<current_mode mode="${mode}">mock block</current_mode>`),
    );
  return {
    buildSystemPrompt: buildSystemPromptMock,
    buildPromptArtifacts: buildPromptArtifactsMock,
    buildModeInstructionBlock: buildModeInstructionBlockMock,
  };
});

const mockedBuildSystemPrompt = vi.mocked(buildSystemPrompt);
const mockedBuildPromptArtifacts = vi.mocked(buildPromptArtifacts);
const mockedBuildModeInstructionBlock = vi.mocked(buildModeInstructionBlock);

const testProjectScope: SessionProjectScope = {
  schemaVersion: 1,
  kind: "project",
  projectId: "project-test",
  workspaceFolderUri: "file:///test",
  displayName: "test",
  rootPath: "/test",
};

const testConfig: AgentConfig = {
  model: "claude-sonnet-4-6",
  maxTokens: 8192,
  thinkingBudget: 0,
  showThinking: false,
  autoCondense: true,
  autoCondenseThreshold: 0.9,
};

async function makeSession(
  opts: Partial<Parameters<typeof AgentSession.createForLegacyCwd>[0]> = {},
): Promise<AgentSession> {
  return AgentSession.createForLegacyCwd({
    mode: "code",
    config: testConfig,
    cwd: "/test",
    ...opts,
  });
}

function makeSkillEntry(
  name: string,
  revision: string,
  allowedTools?: string[],
): SkillEntry {
  const skillDirectory = `/test/.agentlink/skills/${name}`;
  const skillPath = `${skillDirectory}/SKILL.md`;
  return {
    id: `project:agentlink:.agentlink/skills/${name}`,
    name,
    description: `${name} skill`,
    revision,
    sourceChars: 128,
    provenance: {
      scope: "project",
      namespace: "agentlink",
      sourceRoot: "/test/.agentlink/skills",
      skillDirectory,
      realSkillPath: skillPath,
      priority: 1,
    },
    skillPath,
    allowedTools,
    restrictions: { allowedTools },
    permissions: { requestedTools: [] },
    dependencies: [],
    recommendations: [],
    resolvedDependencies: [],
    enabled: true,
  };
}

describe("AgentSession", () => {
  beforeEach(() => {
    mockedBuildSystemPrompt.mockClear();
    mockedBuildPromptArtifacts.mockClear();
    mockedBuildModeInstructionBlock.mockClear();
    mockedBuildSystemPrompt.mockResolvedValue("mock system prompt");
    mockedBuildPromptArtifacts.mockResolvedValue(
      makePromptArtifacts("mock system prompt"),
    );
  });

  describe("creation", () => {
    it("starts with no messages", async () => {
      const session = await makeSession();
      expect(session.getMessages()).toHaveLength(0);
      expect(session.messageCount).toBe(0);
    });

    it("assigns a unique id", async () => {
      const a = await makeSession();
      const b = await makeSession();
      expect(a.id).not.toBe(b.id);
      expect(a.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it("owns an immutable project scope and derives its root from that scope", async () => {
      const session = await AgentSession.create({
        mode: "code",
        config: testConfig,
        projectScope: testProjectScope,
      });

      expect(session.projectScope).toEqual(testProjectScope);
      expect(session.requireProjectRoot()).toBe("/test");
      expect(Object.isFrozen(session.projectScope)).toBe(true);
      expect(() => {
        (session.projectScope as { displayName: string }).displayName =
          "changed";
      }).toThrow();
    });

    it("restores unavailable transcripts without assembling a prompt or inventing a root", () => {
      const unavailableScope: SessionProjectScope = {
        ...testProjectScope,
        rootPath: undefined,
      };
      const session = AgentSession.createTranscriptOnly({
        mode: "code",
        config: testConfig,
        projectScope: unavailableScope,
        projectAvailability: "missing",
      });

      expect(session.systemPrompt).toBe("");
      expect(session.contextBreakdown.prompt.sections).toEqual([]);
      expect(mockedBuildPromptArtifacts).not.toHaveBeenCalled();
      expect(() => session.requireProjectRoot()).toThrow(
        "Project 'test' is unavailable for local execution.",
      );
    });

    it("creates a chat-only Ask session for the reserved projectless scope", async () => {
      const session = await AgentSession.create({
        mode: "ask",
        config: testConfig,
        projectScope: createProjectlessSessionScope(),
      });

      expect(session.mode).toBe("ask");
      expect(session.agentMode.slug).toBe("ask");
      expect(session.projectAvailability).toBe("unavailable");
      expect(session.systemPrompt).toContain(
        "without an open workspace folder",
      );
      expect(mockedBuildPromptArtifacts).not.toHaveBeenCalled();
      expect(() => session.requireProjectRoot()).toThrow(
        "Project 'No folder' is unavailable for local execution.",
      );
    });

    it("refuses non-Ask construction for the reserved projectless scope", async () => {
      await expect(
        AgentSession.create({
          mode: "code",
          config: testConfig,
          projectScope: createProjectlessSessionScope(),
        }),
      ).rejects.toThrow("Projectless sessions are available only in Ask mode.");
    });

    it("refuses executable construction for a scope without an available root", async () => {
      await expect(
        AgentSession.create({
          mode: "code",
          config: testConfig,
          projectScope: { ...testProjectScope, rootPath: undefined },
        }),
      ).rejects.toThrow("Project 'test' is unavailable for local execution.");
      expect(mockedBuildPromptArtifacts).not.toHaveBeenCalled();
    });

    it("stores the mode and model", async () => {
      const session = await makeSession({ mode: "ask" });
      expect(session.mode).toBe("ask");
      expect(session.model).toBe("claude-sonnet-4-6");
    });

    it("uses the system prompt from buildSystemPrompt", async () => {
      const session = await makeSession();
      expect(session.systemPrompt).toBe("mock system prompt");
    });

    it("defaults background to false", async () => {
      const session = await makeSession();
      expect(session.background).toBe(false);
    });

    it("sets background flag when specified", async () => {
      const session = await makeSession({ background: true });
      expect(session.background).toBe(true);
    });

    it("starts with idle status", async () => {
      const session = await makeSession();
      expect(session.status).toBe("idle");
    });

    it("starts with New Chat title", async () => {
      const session = await makeSession();
      expect(session.title).toBe("New Chat");
    });

    it("stores providerId when specified", async () => {
      const session = await makeSession({ providerId: "codex" });
      expect(session.providerId).toBe("codex");
    });

    it("providerId is undefined when not specified", async () => {
      const session = await makeSession();
      expect(session.providerId).toBeUndefined();
    });

    it("passes MCP disclosure catalog to buildPromptArtifacts and stores the snapshot", async () => {
      const mcpToolDisclosure = {
        inlineTools: [],
        deferredTools: [],
        catalog: [
          {
            serverName: "linear",
            toolCount: 46,
            estimatedTokens: 10_214,
            representativeTools: ["list_issues"],
          },
        ],
      };

      const session = await makeSession({ mcpToolDisclosure });

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({
          mcpToolCatalog: mcpToolDisclosure.catalog,
        }),
      );
      expect(session.mcpToolDisclosure).toBe(mcpToolDisclosure);
    });

    it("passes providerId to buildPromptArtifacts on create", async () => {
      await makeSession({ providerId: "codex" });
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ providerId: "codex" }),
      );
    });

    it("passes disabled skill IDs to buildPromptArtifacts on create", async () => {
      const disabledSkillIds = [
        "project:agentlink:.agentlink/skills/private-helper",
      ];
      const session = await makeSession({
        config: { ...testConfig, disabledSkillIds },
      });

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ disabledSkillIds }),
      );
      expect(session.disabledSkillIds).toEqual(disabledSkillIds);
      expect(session.disabledSkillIds).not.toBe(disabledSkillIds);
    });

    it("freezes the resolved skill catalog budget across prompt rebuilds", async () => {
      const budgetChars = 2_345;
      mockedBuildPromptArtifacts.mockResolvedValueOnce({
        ...makePromptArtifacts("initial prompt"),
        skillCatalog: {
          schemaVersion: 1,
          revision: "catalog-revision",
          budgetChars,
          renderedChars: 0,
          discoveredCount: 0,
          enabledCount: 0,
          advertisedCount: 0,
          truncatedCount: 0,
          omittedCount: 0,
          sourceChars: 0,
          deferredChars: 0,
          retrievalFallbackRequired: false,
          advertised: [],
          omissions: [],
          catalogXml: "",
        },
      });
      const session = await makeSession();

      expect(session.skillCatalogBudgetChars).toBe(budgetChars);

      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("rebuilt prompt"),
      );
      await session.rebuildSystemPrompt();
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ skillCatalogBudgetChars: budgetChars }),
      );

      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("ask prompt"),
      );
      await session.setMode("ask");
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "ask",
        "/test",
        expect.objectContaining({ skillCatalogBudgetChars: budgetChars }),
      );
    });

    it("refreshes and clears copied skill diagnostics after lightweight prompt rebuilds", async () => {
      const initialDiagnostic: SkillDiagnostic = {
        code: "invalid-metadata",
        severity: "warning",
        message: "DISTINCTIVE_INVALID_SKILL_METADATA",
        sourcePath: "/test/.agentlink/skills/broken/SKILL.md",
        skillId: "project:agentlink:.agentlink/skills/broken",
      };
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("lightweight prompt", undefined, [
          initialDiagnostic,
        ]),
      );
      const session = await AgentSession.create({
        mode: "review",
        config: testConfig,
        projectScope: testProjectScope,
        background: true,
        isBackground: true,
        lightweight: true,
      });
      const snapshot = session.getSkillDiagnostics();
      expect(snapshot).toEqual([initialDiagnostic]);
      expect(snapshot[0]).not.toBe(initialDiagnostic);
      expect(session.getLoadedSkills()).toEqual([]);

      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("rebuilt lightweight prompt"),
      );
      await session.rebuildSystemPrompt();
      expect(session.getSkillDiagnostics()).toEqual([]);
    });

    it("keeps the committed skill catalog projection in sync across prompt changes", async () => {
      const initial = makeSkillCatalogProjection("initial", [
        {
          id: "project:agentlink:.agentlink/skills/omitted",
          name: "omitted",
          revision: "skill-revision",
          reason: "budget",
        },
      ]);
      mockedBuildPromptArtifacts.mockResolvedValueOnce({
        ...makePromptArtifacts("initial prompt"),
        skillCatalog: initial,
      });
      const session = await makeSession();
      expect(session.getSkillCatalogProjection()).toBe(initial);

      const rebuilt = makeSkillCatalogProjection("rebuilt");
      mockedBuildPromptArtifacts.mockResolvedValueOnce({
        ...makePromptArtifacts("rebuilt prompt"),
        skillCatalog: rebuilt,
      });
      await session.rebuildSystemPrompt();
      expect(session.getSkillCatalogProjection()).toBe(rebuilt);

      const switched = makeSkillCatalogProjection("switched");
      mockedBuildPromptArtifacts.mockResolvedValueOnce({
        ...makePromptArtifacts("ask prompt"),
        skillCatalog: switched,
      });
      await session.setMode("ask");
      expect(session.getSkillCatalogProjection()).toBe(switched);
    });

    it("defaults autoCondenseThreshold to 0.9 when not provided", async () => {
      const configWithoutThreshold: AgentConfig = {
        ...testConfig,
        autoCondenseThreshold: undefined as unknown as number,
      };
      const session = await AgentSession.createForLegacyCwd({
        mode: "code",
        config: configWithoutThreshold,
        cwd: "/test",
      });
      expect(session.autoCondenseThreshold).toBe(0.9);
    });

    it("defaults codexStatefulResponses to true when not provided", async () => {
      const session = await makeSession();
      expect(session.codexStatefulResponses).toBe(true);
    });

    it("defaults codexStoreResponses to false when not provided", async () => {
      const session = await makeSession();
      expect(session.codexStoreResponses).toBe(false);
    });

    it("stores codexStoreResponses when configured", async () => {
      const session = await makeSession({
        config: { ...testConfig, codexStoreResponses: true },
      });
      expect(session.codexStoreResponses).toBe(true);
    });
  });

  describe("messages", () => {
    it("clears active skill tool restrictions when a new user message starts", async () => {
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [makeSkillEntry("safe-review", "a".repeat(64), ["read_file"])],
      });
      const session = await makeSession();

      session.trackLoadedSkill({
        id: "project:agentlink:.agentlink/skills/safe-review",
        name: "safe-review",
        revision: "a".repeat(64),
        skillPath: "/test/.agentlink/skills/safe-review/SKILL.md",
      });
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);

      session.addUserMessage("new task");
      expect(session.getActiveSkillAllowedTools()).toBeUndefined();
      expect(session.getLoadedSkills()).toEqual(["safe-review"]);
    });

    it("rejects stale canonical skill activations without changing policy", async () => {
      const skill = makeSkillEntry("safe-review", "a".repeat(64), [
        "read_file",
      ]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [skill],
      });
      const session = await makeSession();

      expect(
        session.trackLoadedSkill({
          id: skill.id,
          name: skill.name,
          revision: "b".repeat(64),
          skillPath: skill.skillPath,
        }),
      ).toBe(false);
      expect(session.getActiveSkillAllowedTools()).toBeUndefined();
      expect(session.getLoadedSkills()).toEqual([]);
    });

    it("commits a directly loaded skill entry absent from the catalog with its restrictions", async () => {
      const session = await makeSession();
      const entry = {
        ...makeSkillEntry("fresh-skill", "c".repeat(64), ["read_file"]),
        id: "file:/other-root/.agents/skills/fresh-skill/SKILL.md",
      };
      const activation = {
        id: entry.id,
        name: entry.name,
        revision: entry.revision,
        skillPath: entry.skillPath,
      };

      // Without a parsed entry the catalog remains the only authority.
      expect(session.trackLoadedSkill(activation)).toBe(false);
      expect(
        session.trackLoadedSkill({
          ...activation,
          entry: { ...entry, revision: "d".repeat(64) },
        }),
      ).toBe(false);

      expect(session.trackLoadedSkill({ ...activation, entry })).toBe(true);
      expect(session.isSkillActive(entry.id)).toBe(true);
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);
    });

    it("keeps an active catalog snapshot pinned when changed bytes are loaded directly", async () => {
      const original = makeSkillEntry("safe-review", "a".repeat(64), [
        "read_file",
      ]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [original],
      });
      const session = await makeSession();
      expect(session.trackLoadedSkill(original)).toBe(true);

      const changed = makeSkillEntry("safe-review", "b".repeat(64), [
        "read_file",
        "execute_command",
      ]);
      expect(
        session.trackLoadedSkill({
          id: changed.id,
          name: changed.name,
          revision: changed.revision,
          skillPath: changed.skillPath,
          entry: changed,
        }),
      ).toBe(true);
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);
    });

    it("rejects direct loads of skills disabled by configuration or catalog state", async () => {
      const disabled = makeSkillEntry("disabled-skill", "a".repeat(64));
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        disabledSkillPaths: [disabled.provenance.realSkillPath],
      });
      const session = await makeSession();
      const viaAlias = {
        ...disabled,
        id: "file:/alias/disabled-skill/SKILL.md",
        skillPath: "/alias/disabled-skill/SKILL.md",
      };
      expect(
        session.trackLoadedSkill({
          id: viaAlias.id,
          name: viaAlias.name,
          revision: viaAlias.revision,
          skillPath: viaAlias.skillPath,
          entry: viaAlias,
        }),
      ).toBe(false);

      session.disabledSkillIds = ["file:/configured/off/SKILL.md"];
      const configured = {
        ...makeSkillEntry("off", "b".repeat(64)),
        id: "file:/configured/off/SKILL.md",
        provenance: {
          ...makeSkillEntry("off", "b".repeat(64)).provenance,
          realSkillPath: "/configured/off/SKILL.md",
        },
      };
      expect(
        session.trackLoadedSkill({
          id: configured.id,
          name: configured.name,
          revision: configured.revision,
          skillPath: configured.skillPath,
          entry: configured,
        }),
      ).toBe(false);
      expect(session.getLoadedSkills()).toEqual([]);
    });

    it("intersects active skill restrictions independent of load order", async () => {
      const broad = makeSkillEntry("broad", "a".repeat(64), [
        "read_file",
        "search_files",
      ]);
      const narrow = makeSkillEntry("narrow", "b".repeat(64), ["read_file"]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [broad, narrow],
      });

      const activate = (session: AgentSession, skill: SkillEntry) =>
        session.trackLoadedSkill({
          id: skill.id,
          name: skill.name,
          revision: skill.revision,
          skillPath: skill.skillPath,
        });

      const broadThenNarrow = await makeSession();
      expect(activate(broadThenNarrow, broad)).toBe(true);
      expect(activate(broadThenNarrow, narrow)).toBe(true);
      expect(broadThenNarrow.getActiveSkillAllowedTools()).toEqual([
        "read_file",
      ]);

      const narrowThenBroad = await makeSession();
      expect(activate(narrowThenBroad, narrow)).toBe(true);
      expect(narrowThenBroad.getActiveSkillAllowedTools()).toEqual([
        "read_file",
      ]);
      expect(activate(narrowThenBroad, broad)).toBe(true);
      expect(narrowThenBroad.getActiveSkillAllowedTools()).toEqual([
        "read_file",
      ]);
      expect(narrowThenBroad.getActiveSkillPolicy().revision).toBe(
        broadThenNarrow.getActiveSkillPolicy().revision,
      );
    });

    it("snapshots and restores exact active skill authority", async () => {
      const broad = makeSkillEntry("broad", "a".repeat(64), [
        "read_file",
        "search_files",
      ]);
      const narrow = makeSkillEntry("narrow", "b".repeat(64), ["read_file"]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [broad, narrow],
        skillCatalog: makeSkillCatalogProjection("catalog-before"),
      });
      const source = await makeSession();
      for (const skill of [broad, narrow]) {
        expect(
          source.trackLoadedSkill({
            id: skill.id,
            name: skill.name,
            revision: skill.revision,
            skillPath: skill.skillPath,
          }),
        ).toBe(true);
      }

      const snapshot = source.getActiveSkillState();
      expect(snapshot).toEqual({
        schemaVersion: 1,
        catalogRevision: "catalog-before",
        activations: [broad, narrow]
          .sort((left, right) => left.id.localeCompare(right.id))
          .map(({ id, name, revision }) => ({ id, name, revision })),
        policy: source.getActiveSkillPolicy(),
      });

      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("restored prompt"),
        skills: [broad, narrow],
        // Catalog revision is audit provenance. Unrelated catalog changes do not
        // revoke an exact active batch whose skills and recomputed policy match.
        skillCatalog: makeSkillCatalogProjection("catalog-after"),
      });
      const restored = await makeSession();
      restored.restoreFromStore({
        id: "restored",
        title: "Restored",
        createdAt: 1,
        lastActiveAt: 2,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        loadedSkills: ["legacy-display-only"],
        activeSkillState: snapshot,
        messages: [],
      });

      expect(restored.getActiveSkillAllowedTools()).toEqual(["read_file"]);
      expect(restored.getLoadedSkills()).toEqual([
        "legacy-display-only",
        "broad",
        "narrow",
      ]);
      expect(restored.getActiveSkillState()).toMatchObject({
        catalogRevision: "catalog-after",
        activations: snapshot?.activations,
      });
    });

    it.each([
      {
        declarations: [["Bash"]],
        legacyAllowedTools: ["Bash"],
        expected: ["execute_command"],
      },
      {
        declarations: [["Bash"], ["execute_command"]],
        legacyAllowedTools: [],
        expected: ["execute_command"],
      },
      {
        declarations: [["Bash"], ["read_file"]],
        legacyAllowedTools: [],
        expected: [],
      },
      { declarations: [["Bash"], []], legacyAllowedTools: [], expected: [] },
      {
        declarations: [["Bash", "Bash(git:*)"]],
        legacyAllowedTools: ["Bash", "Bash(git:*)"],
        expected: ["Bash(git:*)", "execute_command"],
      },
    ])(
      "restores verified legacy restrictions $declarations",
      async ({ declarations, legacyAllowedTools, expected }) => {
        const skills = declarations.map((tools, index) =>
          makeSkillEntry(`legacy-${index}`, "a".repeat(64), tools),
        );
        mockedBuildPromptArtifacts.mockResolvedValue({
          ...makePromptArtifacts("mock system prompt"),
          skills,
          skillCatalog: makeSkillCatalogProjection("catalog"),
        });
        const source = await makeSession();
        for (const skill of skills) source.trackLoadedSkill(skill);
        const snapshot = source.getActiveSkillState()!;
        const legacyPolicy = {
          allowedTools: legacyAllowedTools,
          dependencies: snapshot.policy.dependencies,
          recommendations: snapshot.policy.recommendations,
          requestedTools: snapshot.policy.requestedTools,
          schemaVersion: 1 as const,
          skillIds: snapshot.policy.skillIds,
        };
        snapshot.policy = {
          ...legacyPolicy,
          revision: createHash("sha256")
            .update(JSON.stringify(legacyPolicy))
            .digest("hex"),
        };
        const restore = async (state: PersistedActiveSkillState) => {
          const session = await makeSession();
          session.restoreFromStore({
            id: "restored",
            title: "Restored",
            createdAt: 1,
            lastActiveAt: 2,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            activeSkillState: JSON.parse(JSON.stringify(state)),
            messages: [],
          });
          return session;
        };
        const restored = await restore(snapshot);
        expect(restored.getActiveSkillAllowedTools()).toEqual(expected);
        expect(restored.getActiveSkillState()?.activations).toEqual(
          snapshot.activations,
        );
        expect(restored.getActiveSkillPolicy()).toEqual(
          source.getActiveSkillPolicy(),
        );
        expect(
          (
            await restore(restored.getActiveSkillState()!)
          ).getActiveSkillAllowedTools(),
        ).toEqual(expected);
        const badPolicyRevision = {
          ...snapshot,
          policy: { ...snapshot.policy, revision: "f".repeat(64) },
        };
        const expandedPolicy = {
          ...snapshot,
          policy: { ...snapshot.policy, allowedTools: ["write_file"] },
        };
        const staleActivations = {
          ...snapshot,
          activations: snapshot.activations.map((activation) => ({
            ...activation,
            revision: "f".repeat(64),
          })),
        };
        expect(
          (await restore(badPolicyRevision)).getActiveSkillState(),
        ).toEqual(badPolicyRevision);
        expect((await restore(expandedPolicy)).getActiveSkillState()).toEqual(
          expandedPolicy,
        );
        expect((await restore(staleActivations)).getActiveSkillState()).toEqual(
          staleActivations,
        );
      },
    );

    it.each([
      [
        "a stale activation revision",
        (state: PersistedActiveSkillState) => ({
          ...state,
          activations: state.activations.map((activation, index) =>
            index === 0
              ? { ...activation, revision: "f".repeat(64) }
              : activation,
          ),
        }),
      ],
      [
        "a mismatched policy revision",
        (state: PersistedActiveSkillState) => ({
          ...state,
          policy: { ...state.policy, revision: "f".repeat(64) },
        }),
      ],
      [
        "duplicate canonical activations",
        (state: PersistedActiveSkillState) => ({
          ...state,
          activations: [state.activations[0]!, state.activations[0]!],
        }),
      ],
    ])(
      "rejects the entire restored skill batch for %s",
      async (label, mutate) => {
        const skill = makeSkillEntry("safe-review", "a".repeat(64), [
          "read_file",
        ]);
        mockedBuildPromptArtifacts.mockResolvedValue({
          ...makePromptArtifacts("mock system prompt"),
          skills: [skill],
          skillCatalog: makeSkillCatalogProjection("catalog"),
        });
        const source = await makeSession();
        source.trackLoadedSkill({
          id: skill.id,
          name: skill.name,
          revision: skill.revision,
          skillPath: skill.skillPath,
        });
        const snapshot = source.getActiveSkillState();
        expect(snapshot).toBeDefined();

        const invalidState = mutate(snapshot!);
        const restored = await makeSession();
        restored.restoreFromStore({
          id: "restored",
          title: "Restored",
          createdAt: 1,
          lastActiveAt: 2,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          loadedSkills: [skill.name],
          activeSkillState: invalidState,
          messages: [],
        });

        expect(restored.getLoadedSkills()).toEqual([skill.name]);
        expect(restored.getActiveSkillAllowedTools()).toBeUndefined();
        expect(restored.isSkillActive(skill.id)).toBe(false);
        if (String(label).includes("duplicate")) {
          expect(restored.getActiveSkillState()).toBeUndefined();
          expect(restored.takeActiveSkillCatalogDrift()).toBeUndefined();
          return;
        }
        expect(restored.getActiveSkillState()).toEqual(invalidState);
        expect(restored.takeActiveSkillCatalogDrift()).toBe(skill.name);
        expect(restored.takeActiveSkillCatalogDrift()).toBe(skill.name);

        restored.addUserMessage("start a new task");
        expect(restored.getActiveSkillState()).toBeUndefined();
        expect(restored.takeActiveSkillCatalogDrift()).toBeUndefined();
      },
    );

    it("keeps enforcing the committed skill policy without interrupting when the catalogue changes mid-turn", async () => {
      const original = makeSkillEntry("safe-review", "a".repeat(64), [
        "read_file",
      ]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [original],
        skillCatalog: makeSkillCatalogProjection("catalog-before"),
      });
      const session = await makeSession();
      session.trackLoadedSkill({
        id: original.id,
        name: original.name,
        revision: original.revision,
        skillPath: original.skillPath,
      });
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);

      const changed = makeSkillEntry("safe-review", "b".repeat(64), [
        "read_file",
        "write_file",
      ]);
      session.setAdvertisedSkills([changed]);

      expect(session.getLoadedSkills()).toEqual([original.name]);
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);
      expect(session.isSkillActive(original.id)).toBe(true);
      expect(session.takeActiveSkillCatalogDrift()).toBeUndefined();

      // Reloading the changed revision mid-turn must not broaden the snapshot.
      expect(
        session.trackLoadedSkill({
          id: changed.id,
          name: changed.name,
          revision: changed.revision,
          skillPath: changed.skillPath,
        }),
      ).toBe(true);
      expect(session.getActiveSkillAllowedTools()).toEqual(["read_file"]);

      session.addUserMessage("continue under the current catalogue");
      expect(session.takeActiveSkillCatalogDrift()).toBeUndefined();
      expect(session.getActiveSkillAllowedTools()).toBeUndefined();
    });

    it("does not authorize legacy loaded skill names", async () => {
      const skill = makeSkillEntry("safe-review", "a".repeat(64), [
        "read_file",
      ]);
      mockedBuildPromptArtifacts.mockResolvedValue({
        ...makePromptArtifacts("mock system prompt"),
        skills: [skill],
        skillCatalog: makeSkillCatalogProjection("catalog"),
      });
      const restored = await makeSession();
      restored.restoreFromStore({
        id: "legacy",
        title: "Legacy",
        createdAt: 1,
        lastActiveAt: 2,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        loadedSkills: [skill.name],
        messages: [],
      });

      expect(restored.getLoadedSkills()).toEqual([skill.name]);
      expect(restored.getActiveSkillAllowedTools()).toBeUndefined();
      expect(restored.getActiveSkillState()).toBeUndefined();
    });

    it("addUserMessage appends a user message", async () => {
      const session = await makeSession();
      session.addUserMessage("hello");
      const messages = session.getMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toEqual({ role: "user", content: "hello" });
    });

    it("bumps transcriptRevision on every transcript mutation and holds it steady on reads", async () => {
      const session = await makeSession();
      // Creation seeds the mode instruction anchor, which counts as revision 1.
      const base = session.transcriptRevision;

      session.addUserMessage("hello");
      expect(session.transcriptRevision).toBe(base + 1);

      session.appendAssistantTurn([{ type: "text", text: "hi" }]);
      expect(session.transcriptRevision).toBe(base + 2);

      session.appendToolResults([
        { type: "tool_result", tool_use_id: "t1", content: "ok" },
      ]);
      expect(session.transcriptRevision).toBe(base + 3);

      expect(
        session.applyFinalMarker({ status: "completed", source: "engine" }),
      ).toBe(true);
      expect(session.transcriptRevision).toBe(base + 4);

      session.appendRuntimeError({ message: "boom", retryable: false });
      expect(session.transcriptRevision).toBe(base + 5);
      // In-place update of the matching runtime error still counts as a mutation.
      session.appendRuntimeError({ message: "boom", retryable: true });
      expect(session.transcriptRevision).toBe(base + 6);

      expect(session.popLastMessage("assistant")).toBeDefined();
      expect(session.transcriptRevision).toBe(base + 7);
      // A non-matching pop leaves the transcript (and revision) untouched.
      expect(session.popLastMessage("assistant")).toBeUndefined();
      expect(session.transcriptRevision).toBe(base + 7);

      session.replaceMessages([{ role: "user", content: "condensed" }]);
      expect(session.transcriptRevision).toBe(base + 8);

      // Reads never bump the revision.
      session.getAllMessages();
      session.getMessages();
      expect(session.transcriptRevision).toBe(base + 8);
    });

    it("persists user-message origin metadata in uiHint", async () => {
      const session = await makeSession();
      session.addUserMessage("hello from phone", { origin: "browser" });
      const messages = session.getMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toEqual({
        role: "user",
        content: "hello from phone",
        humanInputId: expect.any(String),
        uiHint: {
          userMessage: {
            origin: "browser",
          },
        },
      });
    });

    it("persists hidden user-message metadata without removing provider context", async () => {
      const session = await makeSession();
      session.addUserMessage("internal continuation", { hidden: true });

      expect(session.getMessages()).toEqual([
        {
          role: "user",
          content: "internal continuation",
          uiHint: { userMessage: { hidden: true } },
        },
      ]);
    });

    it("persists fresh-session handoff metadata on an ordinary user turn", async () => {
      const session = await makeSession();
      session.addUserMessage("continue the handoff", {
        handoff: {
          schemaVersion: 1,
          sourceSessionId: "source-session",
          sourceTitle: "Source work",
          handoffId: "handoff-1",
        },
      });

      expect(session.getMessages()[0]).toEqual({
        role: "user",
        content: "continue the handoff",
        uiHint: {
          handoff: {
            schemaVersion: 1,
            sourceSessionId: "source-session",
            sourceTitle: "Source work",
            handoffId: "handoff-1",
          },
        },
      });
    });

    it("appendAssistantTurn appends an assistant message", async () => {
      const session = await makeSession();
      const blocks: ContentBlock[] = [{ type: "text", text: "response" }];
      session.appendAssistantTurn(blocks);
      const messages = session.getMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toEqual({ role: "assistant", content: blocks });
    });

    it("appendAssistantMessage preserves provider-private replay", async () => {
      const session = await makeSession();
      const message: AgentMessage = {
        role: "assistant",
        content: [{ type: "text", text: "response" }],
        providerReplay: {
          providerId: "anthropic",
          codecVersion: 1,
          payload: {
            content: [
              {
                type: "server_tool_use",
                id: "srvtoolu_1",
                name: "web_search",
                input: { query: "AgentLink" },
              },
            ],
          },
          serializedBytes: 1,
        },
      };

      session.appendAssistantMessage(message);

      expect(session.getMessages()).toEqual([message]);
      expect(session.getMessages()[0]).toBe(message);
    });

    it("appendToolResults appends tool results as a user message", async () => {
      const session = await makeSession();
      session.appendAssistantTurn([
        { type: "tool_use", id: "tu_123", name: "read_file", input: {} },
      ]);
      const results: Parameters<typeof session.appendToolResults>[0] = [
        {
          type: "tool_result" as const,
          tool_use_id: "tu_123",
          content: "file contents",
          mcpApprovalPromotion: {
            serverName: "linear",
            bareToolName: "list_issues",
            scopes: ["session", "project", "global"] as const,
          },
        },
      ];
      session.appendToolResults(results);
      const messages = session.getMessages();
      expect(messages).toHaveLength(2);
      expect(messages[1]).toEqual({ role: "user", content: results });
    });

    it("getMessages drops tool results whose tool_use is missing from the prior assistant turn", async () => {
      const session = await makeSession();
      session.appendToolResults([
        {
          type: "tool_result" as const,
          tool_use_id: "tu_orphan",
          content: "stale",
        },
      ]);
      expect(session.getMessages()).toHaveLength(0);
      // Raw history is untouched — only the API view is sanitized.
      expect(session.getAllMessages()).toHaveLength(1);
    });

    it("messageCount reflects added messages", async () => {
      const session = await makeSession();
      expect(session.messageCount).toBe(0);
      session.addUserMessage("one");
      expect(session.messageCount).toBe(1);
      session.appendAssistantTurn([{ type: "text", text: "two" }]);
      expect(session.messageCount).toBe(2);
    });

    it("getMessages returns all messages in order", async () => {
      const session = await makeSession();
      session.addUserMessage("user msg");
      session.appendAssistantTurn([{ type: "text", text: "assistant msg" }]);
      const msgs = session.getMessages();
      expect(msgs[0].role).toBe("user");
      expect(msgs[1].role).toBe("assistant");
    });

    it("keeps diagnostics in full history but excludes them from provider history", async () => {
      const session = await makeSession();
      session.addUserMessage("user msg");
      const diagnostic: AgentMessage = {
        role: "assistant",
        content: [{ type: "text", text: "# Context Doctor" }],
        diagnosticOnly: true,
      };
      session.appendAssistantMessage(diagnostic);

      expect(session.getAllMessages()).toEqual([
        { role: "user", content: "user msg" },
        diagnostic,
      ]);
      expect(session.getMessages()).toEqual([
        { role: "user", content: "user msg" },
      ]);
    });

    it("keeps runtime errors in full history but excludes them from provider history", async () => {
      const session = await makeSession();
      session.addUserMessage("user msg");
      session.appendRuntimeError({
        message:
          "Codex API error: An error occurred while processing your request.",
        retryable: true,
      });

      expect(session.getAllMessages()).toHaveLength(2);
      expect(session.getAllMessages()[1]?.runtimeError).toEqual({
        message:
          "Codex API error: An error occurred while processing your request.",
        retryable: true,
      });

      const msgs = session.getMessages();
      expect(msgs).toHaveLength(1);
      expect(msgs[0]).toEqual({ role: "user", content: "user msg" });
    });

    it("dedupes consecutive identical runtime errors", async () => {
      const session = await makeSession();
      session.appendRuntimeError({ message: "same error", retryable: false });
      session.appendRuntimeError({ message: "same error", retryable: true });

      expect(session.getAllMessages()).toHaveLength(1);
      expect(session.getAllMessages()[0]?.runtimeError).toEqual({
        message: "same error",
        retryable: true,
      });
    });

    it("injects canonical resume context into provider history after a condense summary", async () => {
      const session = await makeSession();
      session.replaceMessages([
        { role: "user", content: "Fix issue" },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "todo-before-condense",
              name: "todo_write",
              input: {
                todos: [
                  {
                    id: "fix",
                    content: "Fix the issue",
                    activeForm: "Fixing the issue",
                    status: "in_progress",
                  },
                ],
              },
            },
          ],
        },
        {
          role: "user",
          isSummary: true,
          condenseId: "condense-1",
          preservedContext: {
            toolNames: ["read_file"],
            mcpServerNames: ["linear"],
          },
          content: [
            {
              type: "text",
              text: '<system-reminder>\n## Resume Anchor (deterministic)\n- Latest user message: "Fix issue"\n- Continue from this task: "Fix issue"\n\n## Canonical User Messages (deterministic)\n1. "Fix issue"\n\n## Pending Tasks (deterministic heuristic)\n- Fix issue\n\n## Preserved Runtime Context (reattached outside transcript)\n### Available tool names\n- read_file\n\n### MCP servers with exposed tools\n- linear\n</system-reminder>',
            },
            { type: "text", text: "## Conversation Summary\n\nSummary body" },
          ],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Need a bit more context." }],
        },
        { role: "user", content: "Continue fixing the issue." },
      ]);

      const msgs = session.getMessages();
      expect(msgs).toHaveLength(5);
      expect(msgs[0]).toEqual({ role: "user", content: "Fix issue" });
      expect(msgs[1]?.isSummary).toBe(true);
      expect(msgs[2]?.role).toBe("user");
      expect(msgs[2]?.isResumeContext).toBe(true);
      expect(msgs[3]?.role).toBe("assistant");
      expect(Array.isArray(msgs[2]?.content)).toBe(true);
      const injected = msgs[2]?.content as Array<{
        type: string;
        text?: string;
      }>;
      expect(injected[0]?.text).toContain("## Resume Anchor (deterministic)");
      expect(injected[0]?.text).toContain(
        "### Current structured TODO state (authoritative)",
      );
      expect(injected[0]?.text).toContain('"content": "Fix the issue"');
      expect(injected[0]?.text).toContain('"status": "in_progress"');
      expect(msgs[4]).toEqual({
        role: "user",
        content: "Continue fixing the issue.",
      });
      session.addUserMessage("Now verify the fix.");
      expect(session.getMessages().slice(0, msgs.length)).toEqual(msgs);
    });
  });

  describe("autoTitle", () => {
    it("sets title from first user message text", async () => {
      const session = await makeSession();
      session.addUserMessage("Fix the login bug");
      session.autoTitle();
      expect(session.title).toBe("Fix the login bug");
    });

    it("truncates long messages to 80 chars", async () => {
      const session = await makeSession();
      const longMsg = "x".repeat(100);
      session.addUserMessage(longMsg);
      session.autoTitle();
      expect(session.title).toHaveLength(80);
    });

    it("omits attachment markers from generated title", async () => {
      const session = await makeSession();
      session.addUserMessage(
        "Fix this regression\n[Attached: src/app.ts]\n[Attached: README.md]",
      );
      session.autoTitle();
      expect(session.title).toBe("Fix this regression");
    });

    it("omits injected file blocks and file contents from generated title", async () => {
      const session = await makeSession();
      session.addUserMessage(
        `<file path="src/secret.ts">\n\`\`\`ts\nconst token = "abc123";\n\`\`\`\n</file>\n\nSummarize the bug and propose a fix`,
      );
      session.autoTitle();
      expect(session.title).toBe("Summarize the bug and propose a fix");
    });

    it("keeps default title when sanitized text is empty", async () => {
      const session = await makeSession();
      session.addUserMessage(
        `<file path="src/only.ts">\n\`\`\`ts\nexport const x = 1;\n\`\`\`\n</file>`,
      );
      session.autoTitle();
      expect(session.title).toBe("New Chat");
    });

    it("does nothing when there are no messages", async () => {
      const session = await makeSession();
      session.autoTitle();
      expect(session.title).toBe("New Chat");
    });

    it("does nothing when first message has non-string content", async () => {
      const session = await makeSession();
      session.appendAssistantTurn([{ type: "text", text: "hello" }]);
      session.autoTitle();
      expect(session.title).toBe("New Chat");
    });
  });

  describe("token tracking", () => {
    it("starts at zero", async () => {
      const session = await makeSession();
      expect(session.totalInputTokens).toBe(0);
      expect(session.totalOutputTokens).toBe(0);
    });

    it("accumulates across multiple calls", async () => {
      const session = await makeSession();
      session.addUsage(100, 50);
      session.addUsage(200, 75);
      expect(session.totalInputTokens).toBe(300);
      expect(session.totalOutputTokens).toBe(125);
    });

    it("lastInputTokens includes cache tokens for context window tracking", async () => {
      const session = await makeSession();
      // Simulate an API response where most tokens were cache reads:
      // input_tokens=50 (uncached), cache_read=9000, cache_creation=1000
      session.addUsage(50, 200, 9000, 1000);
      // lastInputTokens should be the TOTAL context window usage
      expect(session.lastInputTokens).toBe(50 + 9000 + 1000);
      // totalInputTokens accumulates just the raw API input_tokens (uncached)
      expect(session.totalInputTokens).toBe(50);
      expect(session.lastCacheReadTokens).toBe(9000);
    });

    it("tracks projected input separately from output-inclusive total usage", async () => {
      const session = await makeSession();
      session.addUsage(1000, 500, 200, 300);
      session.addEstimatedTokens(400);

      expect(session.estimatedInputUsed).toBe(1600);
      expect(session.estimatedTotalUsed).toBe(2100);
    });

    it("attributes estimated accumulation per source and resets on fresh usage", async () => {
      const session = await makeSession();
      // Clear the creation-time mode block estimate so the assertions below
      // cover only this test's contributions.
      session.addUsage(0, 0);
      session.addEstimatedTokens(400, "tool:read_file");
      session.addEstimatedTokens(800, "tool:read_file");
      session.addEstimatedTokens(400);

      // 4 chars ≈ 1 token
      expect(session.estimatedAccumulationBySource).toEqual({
        "tool:read_file": 300,
        other: 100,
      });
      expect(session.estimatedAccumulatedTokens).toBe(400);

      session.addUsage(1000, 500);
      expect(session.estimatedAccumulatedTokens).toBe(0);
      expect(session.estimatedAccumulationBySource).toEqual({});
    });

    it("tracks bounded per-tool-result byte and token attribution", async () => {
      const session = await makeSession();
      session.addUsage(0, 0);

      session.addToolResultContextAttribution(
        "call-1",
        "read_file",
        "é".repeat(400),
      );
      for (let index = 0; index < 64; index += 1) {
        session.addToolResultContextAttribution(
          `call-${index + 2}`,
          "search_files",
          "x".repeat(4),
        );
      }

      expect(session.toolResultContextAttributions).toHaveLength(64);
      expect(session.toolResultContextAttributions[0]).toEqual({
        toolCallId: "call-1",
        toolName: "read_file",
        chars: 400,
        bytes: 800,
        estimatedTokens: 100,
      });
      expect(session.omittedToolResultContextAttributions).toBe(1);
      expect(session.estimatedAccumulationBySource).toEqual({
        "tool:read_file": 100,
        "tool:search_files": 64,
      });

      session.addUsage(1_000, 500);
      expect(session.toolResultContextAttributions).toEqual([]);
      expect(session.omittedToolResultContextAttributions).toBe(0);
    });

    it("counts large media attribution without materialising a character array", async () => {
      const session = await makeSession();
      session.addUsage(0, 0);
      const retainedContent = "a".repeat(8 * 1024 * 1024) + "é😀\ud800x\udc00";
      const iterator = vi
        .spyOn(String.prototype, Symbol.iterator)
        .mockImplementation(() => {
          throw new Error("Media attribution must not iterate into an array");
        });
      try {
        session.addToolResultContextAttribution(
          "call-large-image",
          "generate_image",
          retainedContent,
        );
      } finally {
        iterator.mockRestore();
      }

      const chars = 8 * 1024 * 1024 + 5;
      const estimatedTokens = Math.ceil(chars / 4);
      expect(session.toolResultContextAttributions).toEqual([
        {
          toolCallId: "call-large-image",
          toolName: "generate_image",
          chars,
          bytes: Buffer.byteLength(retainedContent, "utf8"),
          estimatedTokens,
        },
      ]);
      expect(session.estimatedAccumulationBySource).toEqual({
        "tool:generate_image": estimatedTokens,
      });
      expect(retainedContent.endsWith("é😀\ud800x\udc00")).toBe(true);
    });

    it("preserves explicit media token estimates while counting Unicode attribution", async () => {
      const session = await makeSession();
      session.addUsage(0, 0);
      session.addToolResultContextAttribution(
        "call-media",
        "read_file",
        "é😀",
        262,
      );
      expect(session.toolResultContextAttributions[0]).toMatchObject({
        chars: 2,
        bytes: 6,
        estimatedTokens: 262,
      });
      expect(session.estimatedAccumulationBySource["tool:read_file"]).toBe(262);
    });

    it("attributes user messages and attachments to the accumulator", async () => {
      const session = await makeSession();
      session.addUserMessage("x".repeat(400), {
        images: [{ name: "a.png", mimeType: "image/png", base64: "aaaa" }],
        documents: [
          {
            name: "d.pdf",
            mimeType: "application/pdf",
            base64: "b".repeat(4000),
          },
        ],
      });

      expect(session.estimatedAccumulationBySource["user_message"]).toBe(100);
      expect(session.estimatedAccumulationBySource["attachment:image"]).toBe(
        1_500,
      );
      // 4000 base64 chars → 3000 decoded bytes → 750 estimated tokens
      expect(session.estimatedAccumulationBySource["attachment:document"]).toBe(
        750,
      );
    });

    it("seeds a mode instruction anchor at creation and repins it on setMode", async () => {
      const session = await makeSession();
      expect(session.modeInstructionPlacement).toBe("conversation");
      expect(session.modeInstructionAnchors).toEqual([
        {
          userTurnOrdinal: 0,
          mode: "code",
          blockText: '<current_mode mode="code">mock block</current_mode>',
        },
      ]);

      // Switching with no new turns replaces the anchor instead of stacking.
      await session.setMode("architect");
      expect(session.modeInstructionAnchors).toEqual([
        {
          userTurnOrdinal: 0,
          mode: "architect",
          blockText: '<current_mode mode="architect">mock block</current_mode>',
        },
      ]);

      // After a turn, a switch pins a new anchor at the current boundary.
      session.addUserMessage("hello");
      session.appendAssistantTurn([{ type: "text", text: "hi" }]);
      await session.setMode("code");
      expect(session.modeInstructionAnchors).toHaveLength(2);
      expect(session.modeInstructionAnchors[1]).toMatchObject({
        userTurnOrdinal: 1,
        mode: "code",
      });
    });

    it("keeps background sessions on inline mode placement without anchors", async () => {
      const session = await makeSession({ background: true });
      expect(session.modeInstructionPlacement).toBe("system");
      expect(session.modeInstructionAnchors).toEqual([]);
      expect(session.buildModeInstructionInsertions([])).toEqual([]);
    });

    it("maps anchors to effective-history insertion points at turn boundaries", async () => {
      const session = await makeSession();
      session.addUserMessage("first");
      session.appendAssistantTurn([{ type: "text", text: "a" }]);
      await session.setMode("architect");
      session.addUserMessage("second");

      const effective = session.getMessages();
      expect(session.buildModeInstructionInsertions(effective)).toEqual([
        {
          beforeIndex: 0,
          blockText: '<current_mode mode="code">mock block</current_mode>',
        },
        {
          beforeIndex: 2,
          blockText: '<current_mode mode="architect">mock block</current_mode>',
        },
      ]);
    });

    it("keeps completed turns unchanged when switching modes before the next user turn", async () => {
      const session = await makeSession();
      session.addUserMessage("first");
      session.appendAssistantTurn([{ type: "text", text: "answer" }]);
      const beforeSwitch = session.buildModeInstructionInsertions(
        session.getMessages(),
      );
      await session.setMode("architect");
      session.addUserMessage("second");
      const afterSwitch = session.buildModeInstructionInsertions(
        session.getMessages(),
      );

      expect(afterSwitch[0]).toEqual(beforeSwitch[0]);
      expect(afterSwitch[1]).toEqual({
        beforeIndex: 2,
        blockText: '<current_mode mode="architect">mock block</current_mode>',
      });
    });

    it("keeps a fallback anchor on its first user turn after another user turn arrives", async () => {
      const session = await makeSession();
      session.addUserMessage("first");
      session.appendAssistantTurn([{ type: "text", text: "tool call" }]);
      await session.setMode("architect");

      expect(
        session.buildModeInstructionInsertions(session.getMessages()),
      ).toEqual([
        {
          beforeIndex: 0,
          blockText: '<current_mode mode="architect">mock block</current_mode>',
        },
      ]);
      session.pinModeInstructionToUserTurn(session.getMessages());
      session.addUserMessage("second");
      expect(
        session.buildModeInstructionInsertions(session.getMessages()),
      ).toEqual([
        {
          beforeIndex: 0,
          blockText: '<current_mode mode="architect">mock block</current_mode>',
        },
      ]);
    });

    it("re-seeds a single top anchor when history is replaced", async () => {
      const session = await makeSession();
      session.addUserMessage("first");
      await session.setMode("architect");
      session.addUserMessage("second");
      expect(session.modeInstructionAnchors).toHaveLength(2);

      session.replaceMessages([{ role: "user", content: "condensed" }]);
      expect(session.modeInstructionAnchors).toEqual([
        {
          userTurnOrdinal: 0,
          mode: "architect",
          blockText: '<current_mode mode="architect">mock block</current_mode>',
        },
      ]);
    });

    it("restoreFromStore restores cache totals and last token snapshot", async () => {
      const session = await makeSession();
      session.restoreFromStore({
        id: "session-1",
        title: "Restored",
        createdAt: 1,
        lastActiveAt: 2,
        totalInputTokens: 100,
        totalOutputTokens: 200,
        totalCacheReadTokens: 300,
        totalCacheCreationTokens: 400,
        lastInputTokens: 500,
        lastCacheReadTokens: 600,
        messages: [{ role: "user", content: "hello" }],
      });

      expect(session.totalInputTokens).toBe(100);
      expect(session.totalOutputTokens).toBe(200);
      expect(session.totalCacheReadTokens).toBe(300);
      expect(session.totalCacheCreationTokens).toBe(400);
      expect(session.lastInputTokens).toBe(500);
      expect(session.lastCacheReadTokens).toBe(600);
    });

    it("restoreFromStore defaults cache and last-token fields for older data", async () => {
      const session = await makeSession();
      session.restoreFromStore({
        id: "session-2",
        title: "Restored",
        createdAt: 1,
        lastActiveAt: 2,
        totalInputTokens: 10,
        totalOutputTokens: 20,
        messages: [{ role: "user", content: "hello" }],
      });

      expect(session.totalCacheReadTokens).toBe(0);
      expect(session.totalCacheCreationTokens).toBe(0);
      expect(session.lastInputTokens).toBe(0);
      expect(session.lastCacheReadTokens).toBe(0);
    });

    it("marks background coordination messages so resume anchors skip them", async () => {
      const coordination = {
        requestId: "request-1",
        backgroundSessionId: "child-1",
        task: "Stubs",
        kind: "question" as const,
        context: "",
        questions: [],
      };
      const live = await makeSession();
      live.addUserMessage("question prompt", { coordination });
      live.addUserMessage("typed", { origin: "vscode" });
      expect(live.getAllMessages().map((m) => m.hostCoordination)).toEqual([
        true,
        undefined,
      ]);

      // Sessions saved before the flag existed only carry the UI hint.
      const restored = await makeSession();
      restored.restoreFromStore({
        id: "session-3",
        title: "Restored",
        createdAt: 1,
        lastActiveAt: 2,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        messages: [
          { role: "user", content: "hello" },
          {
            role: "user",
            content: "question prompt",
            uiHint: { userMessage: { coordination } },
          },
        ],
      });
      expect(restored.getAllMessages().map((m) => m.hostCoordination)).toEqual([
        undefined,
        true,
      ]);
    });
  });

  describe("mode switching", () => {
    it("setMode updates mode metadata and preserves message history", async () => {
      const session = await makeSession({ mode: "code" });
      session.addUserMessage("keep this context");
      const priorMessageCount = session.messageCount;

      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("mock ask prompt"),
      );
      await session.setMode("ask");

      expect(session.mode).toBe("ask");
      expect(session.agentMode.slug).toBe("ask");
      expect(session.systemPrompt).toBe("mock ask prompt");
      expect(session.messageCount).toBe(priorMessageCount);
      expect(session.getMessages()[0]).toEqual({
        role: "user",
        content: "keep this context",
      });
    });

    it("setMode preserves pinned active-file context and its diagnostic", async () => {
      const activeFilePath = "/test/src/index.ts";
      const session = await makeSession({ activeFilePath });
      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockResolvedValueOnce({
        ...makePromptArtifacts("mock ask prompt"),
        activeFileContext: {
          status: "accepted",
          activeFilePath,
        },
      });

      await session.setMode("ask");

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "ask",
        "/test",
        expect.objectContaining({ activeFilePath }),
      );
      expect(session.activeFileContext).toEqual({
        status: "accepted",
        activeFilePath,
      });
    });

    it("setMode passes stored providerId to buildPromptArtifacts", async () => {
      const session = await makeSession({ providerId: "codex" });
      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("mock ask prompt"),
      );
      await session.setMode("ask");
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "ask",
        "/test",
        expect.objectContaining({ providerId: "codex" }),
      );
    });

    it("setMode preserves disabled skill IDs", async () => {
      const disabledSkillIds = [
        "project:agentlink:.agentlink/skills/private-helper",
      ];
      const session = await makeSession({
        config: { ...testConfig, disabledSkillIds },
      });
      mockedBuildPromptArtifacts.mockClear();

      await session.setMode("ask");

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "ask",
        "/test",
        expect.objectContaining({ disabledSkillIds }),
      );
    });

    it("setMode preserves background prompt identity", async () => {
      const session = await makeSession({
        background: true,
        isBackground: true,
      });
      mockedBuildPromptArtifacts.mockClear();

      await session.setMode("debug");

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "debug",
        "/test",
        expect.objectContaining({ isBackground: true }),
      );
    });
  });

  describe("updateModelSelection", () => {
    it("publishes a cross-provider selection after its prompt rebuild completes", async () => {
      const session = await makeSession({ providerId: "anthropic" });
      let resolveArtifacts!: (
        artifacts: ReturnType<typeof makePromptArtifacts>,
      ) => void;
      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveArtifacts = resolve;
          }),
      );

      const update = session.updateModelSelection("codex-model", "codex");
      await Promise.resolve();

      expect(session.model).toBe(testConfig.model);
      expect(session.providerId).toBe("anthropic");
      expect(session.modelSelectionRevision).toBe(1);

      resolveArtifacts(makePromptArtifacts("codex prompt"));
      await update;
      await session.waitForModelSelectionUpdate();

      expect(session.model).toBe("codex-model");
      expect(session.providerId).toBe("codex");
      expect(session.systemPrompt).toBe("codex prompt");
    });
  });

  describe("rebuildSystemPrompt", () => {
    it("preserves completed request measurements only across same-identity prompt rebuilds", async () => {
      const session = await makeSession({ providerId: "test" });
      const contextLedger = buildContextLedger({
        capabilities: {
          contextWindow: 200_000,
          maxInputTokens: 180_000,
          maxOutputTokens: 20_000,
        },
        layers: [{ layer: "system_prompt", requestedTokens: 123 }],
      });
      session.contextBreakdown = {
        ...session.contextBreakdown,
        contextLedger,
      };

      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("rebuilt prompt"),
      );
      await session.rebuildSystemPrompt();
      expect(session.contextBreakdown).toMatchObject({
        prompt: { totalChars: "rebuilt prompt".length },
        contextLedger,
      });

      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("mode prompt"),
      );
      await session.setMode("ask");
      expect(session.contextBreakdown).toEqual({
        prompt: expect.objectContaining({ totalChars: "mode prompt".length }),
      });

      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("provider prompt"),
      );
      await session.updateModelSelection("provider-model", "other-provider");
      expect(session.contextBreakdown).toEqual({
        prompt: expect.objectContaining({
          totalChars: "provider prompt".length,
        }),
      });
    });

    it("updates profile state and refreshes conversation mode instructions", async () => {
      const session = await makeSession({ providerId: "codex" });
      const reasoningProfile = {
        profile: "reasoning" as const,
        source: "exact-model-override" as const,
        policyRevision: "prompt-profile-policy-v2" as const,
        providerId: "codex",
        modelId: session.model,
      };
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("reasoning prompt", reasoningProfile),
      );
      mockedBuildModeInstructionBlock.mockClear();

      await session.rebuildSystemPrompt({
        promptProfileOverrides: { [session.model]: "reasoning" },
      });

      expect(session.promptProfile).toBe(reasoningProfile);
      expect(session.systemPrompt).toBe("reasoning prompt");
      expect(mockedBuildModeInstructionBlock).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ promptProfile: "reasoning" }),
      );
      expect(session.buildModeInstructionInsertions([])).toEqual([]);
      expect(
        session.buildModeInstructionInsertions([
          { role: "user", content: "hello" },
        ]),
      ).toEqual([
        {
          beforeIndex: 0,
          blockText: expect.stringContaining('mode="code"'),
        },
      ]);
    });

    it("does not commit staged profile inputs when mode instruction construction fails", async () => {
      const session = await makeSession({
        providerId: "codex",
        config: {
          ...testConfig,
          disabledSkillIds: ["previous-skill"],
        },
      });
      const previousPrompt = session.systemPrompt;
      const previousProfile = session.promptProfile;
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("uncommitted prompt", {
          profile: "reasoning",
          source: "exact-model-override",
          policyRevision: "prompt-profile-policy-v2",
          providerId: "codex",
          modelId: session.model,
        }),
      );
      mockedBuildModeInstructionBlock.mockRejectedValueOnce(
        new Error("mode block failed"),
      );

      await expect(
        session.rebuildSystemPrompt({
          disabledSkillIds: ["replacement-skill"],
          promptProfileOverrides: { [session.model]: "reasoning" },
        }),
      ).rejects.toThrow("mode block failed");

      expect(session.systemPrompt).toBe(previousPrompt);
      expect(session.promptProfile).toBe(previousProfile);
      expect(session.disabledSkillIds).toEqual(["previous-skill"]);
    });

    it("passes stored providerId to buildPromptArtifacts", async () => {
      const session = await makeSession({ providerId: "codex" });
      mockedBuildPromptArtifacts.mockClear();
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("rebuilt prompt"),
      );
      await session.rebuildSystemPrompt();
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ providerId: "codex" }),
      );
      expect(session.systemPrompt).toBe("rebuilt prompt");
    });

    it("keeps provider state and mode anchors on an identical hot-reload rebuild", async () => {
      const session = await makeSession({ providerId: "codex" });
      session.addUserMessage("keep going");
      const anchorsBefore = session.modeInstructionAnchors.length;
      const reset = vi.spyOn(session, "resetProviderResponseState");

      const changed = await session.rebuildSystemPrompt({
        preserveProviderStateWhenUnchanged: true,
      });

      expect(changed).toBe(false);
      expect(reset).not.toHaveBeenCalled();
      expect(session.modeInstructionAnchors).toHaveLength(anchorsBefore);
    });

    it("resets provider state when a hot-reload rebuild changes the prompt", async () => {
      const session = await makeSession({ providerId: "codex" });
      const reset = vi.spyOn(session, "resetProviderResponseState");
      mockedBuildPromptArtifacts.mockResolvedValueOnce(
        makePromptArtifacts("edited skill prompt"),
      );

      const changed = await session.rebuildSystemPrompt({
        preserveProviderStateWhenUnchanged: true,
      });

      expect(changed).toBe(true);
      expect(session.systemPrompt).toBe("edited skill prompt");
      expect(reset).toHaveBeenCalledTimes(1);
    });

    it("treats a changed mode block as a change even when the prompt is identical", async () => {
      const session = await makeSession({ providerId: "codex" });
      const reset = vi.spyOn(session, "resetProviderResponseState");
      mockedBuildModeInstructionBlock.mockResolvedValueOnce(
        '<current_mode mode="code">edited block</current_mode>',
      );

      const changed = await session.rebuildSystemPrompt({
        preserveProviderStateWhenUnchanged: true,
      });

      expect(changed).toBe(true);
      expect(reset).toHaveBeenCalledTimes(1);
      expect(session.modeInstructionAnchors.at(-1)?.blockText).toBe(
        '<current_mode mode="code">edited block</current_mode>',
      );
    });

    it("still resets provider state on identical rebuilds without the opt-in", async () => {
      const session = await makeSession({ providerId: "codex" });
      const reset = vi.spyOn(session, "resetProviderResponseState");

      const changed = await session.rebuildSystemPrompt();

      expect(changed).toBe(false);
      expect(reset).toHaveBeenCalledTimes(1);
    });

    it("preserves background prompt identity", async () => {
      const session = await makeSession({
        background: true,
        isBackground: true,
      });
      mockedBuildPromptArtifacts.mockClear();

      await session.rebuildSystemPrompt();

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ isBackground: true }),
      );
    });

    it("updates and forwards disabled skill IDs on rebuild", async () => {
      const session = await makeSession({
        config: {
          ...testConfig,
          disabledSkillIds: [
            "project:agentlink:.agentlink/skills/previous-helper",
          ],
        },
      });
      const disabledSkillIds = [
        "project:agentlink:.agentlink/skills/private-helper",
      ];
      mockedBuildPromptArtifacts.mockClear();

      await session.rebuildSystemPrompt({ disabledSkillIds });

      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({ disabledSkillIds }),
      );
      expect(session.disabledSkillIds).toEqual(disabledSkillIds);
      expect(session.disabledSkillIds).not.toBe(disabledSkillIds);
    });

    it("marks only new foreground Architect sessions for initial review", async () => {
      const initialArchitect = await makeSession({ mode: "architect" });
      const code = await makeSession({ mode: "code" });
      const backgroundArchitect = await makeSession({
        mode: "architect",
        background: true,
        isBackground: true,
      });

      expect(initialArchitect.initialArchitectReviewPending).toBe(true);
      expect(code.initialArchitectReviewPending).toBe(false);
      expect(backgroundArchitect.initialArchitectReviewPending).toBe(false);

      await code.setMode("architect");
      expect(code.initialArchitectReviewPending).toBe(false);
    });

    it("forwards Approve for Me and initial Architect review state", async () => {
      const session = await makeSession({ mode: "architect" });
      mockedBuildPromptArtifacts.mockClear();
      await session.rebuildSystemPrompt();
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "architect",
        "/test",
        expect.objectContaining({
          approveForMe: false,
          initialArchitectReviewPending: true,
        }),
      );

      session.approveForMe = true;
      mockedBuildPromptArtifacts.mockClear();
      await session.rebuildSystemPrompt();
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "architect",
        "/test",
        expect.objectContaining({
          approveForMe: true,
          initialArchitectReviewPending: true,
        }),
      );

      mockedBuildPromptArtifacts.mockClear();
      await session.setMode("code");
      expect(mockedBuildPromptArtifacts).toHaveBeenCalledWith(
        "code",
        "/test",
        expect.objectContaining({
          approveForMe: true,
          initialArchitectReviewPending: true,
        }),
      );
    });
  });

  describe("abort", () => {
    it("starts not aborted", async () => {
      const session = await makeSession();
      expect(session.isAborted).toBe(false);
    });

    it("abortSignal is undefined before createAbortController", async () => {
      const session = await makeSession();
      expect(session.abortSignal).toBeUndefined();
    });

    it("creates an AbortController and exposes the signal", async () => {
      const session = await makeSession();
      const ac = session.createAbortController();
      expect(ac).toBeInstanceOf(AbortController);
      expect(session.abortSignal).toBe(ac.signal);
      expect(session.isAborted).toBe(false);
    });

    it("abort() signals the controller", async () => {
      const session = await makeSession();
      session.createAbortController();
      expect(session.isAborted).toBe(false);
      session.abort();
      expect(session.isAborted).toBe(true);
    });

    it("isAborted is false after abort() when no controller was created", async () => {
      const session = await makeSession();
      session.abort(); // no-op
      expect(session.isAborted).toBe(false);
    });
  });

  describe("pending interjections", () => {
    it("peeks and atomically consumes only the unchanged pending batch", async () => {
      const session = await makeSession();
      session.setPendingInterjection("selected", "q1");
      session.setPendingInterjection("neighbour", "q2");
      const staged = session.peekPendingInterjections();

      expect(staged.map((entry) => entry.text)).toEqual([
        "selected",
        "neighbour",
      ]);
      expect(session.consumePendingInterjectionBatch(staged.slice(0, 1))).toBe(
        true,
      );
      expect(
        session.peekPendingInterjections().map((entry) => entry.queueId),
      ).toEqual(["q2"]);
      expect(session.consumePendingInterjectionBatch(staged)).toBe(false);
      expect(
        session.peekPendingInterjections().map((entry) => entry.queueId),
      ).toEqual(["q2"]);
    });

    it("does not consume a staged batch after a queued item is replaced", async () => {
      const session = await makeSession();
      session.setPendingInterjection("selected", "q1");
      session.setPendingInterjection("neighbour", "q2");
      const staged = session.peekPendingInterjections();

      session.updatePendingInterjection("q1", { text: "edited" });

      expect(session.consumePendingInterjectionBatch(staged)).toBe(false);
      expect(
        session.peekPendingInterjections().map((entry) => entry.text),
      ).toEqual(["edited", "neighbour"]);
    });

    it("accepts multiple interjections and consumes them FIFO", async () => {
      const session = await makeSession();
      expect(session.setPendingInterjection("first", "q1")).toBe(true);
      expect(session.setPendingInterjection("second", "q2")).toBe(true);
      expect(session.setPendingInterjection("third", "q3")).toBe(true);

      expect(session.consumePendingInterjection()?.text).toBe("first");
      expect(session.consumePendingInterjection()?.text).toBe("second");
      expect(session.consumePendingInterjection()?.text).toBe("third");
      expect(session.consumePendingInterjection()).toBeNull();
    });

    it("re-registering an existing queueId replaces the entry in place", async () => {
      const session = await makeSession();
      session.setPendingInterjection("first", "q1");
      session.setPendingInterjection("second", "q2");
      session.setPendingInterjection("first edited", "q1");

      const first = session.consumePendingInterjection();
      expect(first?.queueId).toBe("q1");
      expect(first?.text).toBe("first edited");
      expect(session.consumePendingInterjection()?.queueId).toBe("q2");
      expect(session.consumePendingInterjection()).toBeNull();
    });

    it("updatePendingInterjection edits only the matching entry", async () => {
      const session = await makeSession();
      session.setPendingInterjection("first", "q1");
      session.setPendingInterjection("second", "q2");

      expect(session.updatePendingInterjection("q2", { text: "edited" })).toBe(
        true,
      );
      expect(session.updatePendingInterjection("missing", { text: "x" })).toBe(
        false,
      );

      expect(session.consumePendingInterjection()?.text).toBe("first");
      expect(session.consumePendingInterjection()?.text).toBe("edited");
    });

    it("clearPendingInterjectionIf removes only the matching entry", async () => {
      const session = await makeSession();
      session.setPendingInterjection("first", "q1");
      session.setPendingInterjection("second", "q2");
      session.setPendingInterjection("third", "q3");

      expect(session.clearPendingInterjectionIf("q2")?.text).toBe("second");
      expect(session.clearPendingInterjectionIf("q2")).toBeNull();

      expect(session.consumePendingInterjection()?.queueId).toBe("q1");
      expect(session.consumePendingInterjection()?.queueId).toBe("q3");
      expect(session.consumePendingInterjection()).toBeNull();
    });

    it("tracks direct human input separately from agent-generated interjections", async () => {
      const session = await makeSession();
      const start = session.humanInputRevision;

      session.setPendingInterjection("coordinator steer", "steer-1");
      expect(session.humanInputRevision).toBe(start);
      expect(session.getPendingHumanInterjections()).toEqual([]);

      session.setPendingInterjection(
        "don't push",
        "q1",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "browser",
      );
      expect(session.humanInputRevision).toBe(start + 1);
      expect(session.getPendingHumanInterjections()).toEqual(["don't push"]);

      // Editing preserves host-assigned origin and is new human input.
      session.updatePendingInterjection("q1", { text: "don't push or tag" });
      expect(session.humanInputRevision).toBe(start + 2);
      expect(session.getPendingHumanInterjections()).toEqual([
        "don't push or tag",
      ]);
      expect(session.consumePendingInterjection()).toMatchObject({
        text: "coordinator steer",
      });
      expect(session.consumePendingInterjection()).toMatchObject({
        origin: "browser",
      });

      session.addUserMessage("hidden continuation", {
        origin: "vscode",
        hidden: true,
      });
      expect(session.humanInputRevision).toBe(start + 2);
      session.addUserMessage("typed", { origin: "vscode" });
      expect(session.humanInputRevision).toBe(start + 3);
    });

    it("keeps a private human decision record through condensation and prunes it on rewind", async () => {
      const session = await makeSession();
      session.addUserMessage("never push to main", { origin: "vscode" });
      session.addUserMessage("coordinator relay", {
        coordination: { kind: "steer" } as never,
      });
      session.appendToolResults([
        {
          type: "tool_result",
          tool_use_id: "call-1",
          content: "ok",
          humanQuestionAnswer: {
            source: "human_ui",
            binding: {
              schemaVersion: 1,
              sessionId: session.id,
              questionRequestId: "request-1",
              toolCallId: "call-1",
              context: "Release",
              questions: [{ id: "q", type: "yes_no", question: "Tag it?" }],
            },
            answers: { q: false },
            notes: {},
          },
        },
      ]);
      expect(
        session.getHumanDecisionRecord().entries.map((entry) => entry.kind),
      ).toEqual(["instruction", "question"]);

      // Condensation never discards verified human input, even if a future
      // condense strategy drops the source messages entirely.
      session.replaceMessages([{ role: "user", content: "summary" }], {
        preserveHumanDecisionRecord: true,
      });
      expect(session.getHumanDecisionRecord().entries).toHaveLength(2);

      const persisted = session.getPersistedHumanDecisionRecord();
      expect(persisted?.sessionId).toBe(session.id);

      // Rewind removes evidence along with its source history.
      session.replaceMessages([]);
      expect(session.getHumanDecisionRecord().entries).toEqual([]);

      // A different session never adopts another session's record.
      const other = await makeSession();
      other.restoreFromStore({
        id: "other-session",
        title: "copy",
        createdAt: 1,
        lastActiveAt: 1,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        messages: [],
        humanDecisionRecord: persisted,
      });
      expect(other.getHumanDecisionRecord().entries).toEqual([]);
    });

    it("hasPendingInterjections reflects the queue state", async () => {
      const session = await makeSession();
      expect(session.hasPendingInterjections).toBe(false);
      session.setPendingInterjection("first", "q1");
      expect(session.hasPendingInterjections).toBe(true);
      session.consumePendingInterjection();
      expect(session.hasPendingInterjections).toBe(false);
    });

    it("notifies queued listeners until they unsubscribe", async () => {
      const session = await makeSession();
      const seen: number[] = [];
      const unsubscribe = session.onPendingInterjectionQueued(() =>
        seen.push(seen.length + 1),
      );

      session.setPendingInterjection("first", "q1");
      session.setPendingInterjection("first edited", "q1");
      expect(seen).toEqual([1, 2]);

      unsubscribe();
      session.setPendingInterjection("second", "q2");
      expect(seen).toEqual([1, 2]);
    });

    it("waits for an interjection without consuming it", async () => {
      const session = await makeSession();
      const waiting = session.waitForPendingInterjection(1_000);

      session.setPendingInterjection("handle this first", "q1");

      await expect(waiting).resolves.toBe(true);
      expect(session.consumePendingInterjection()?.text).toBe(
        "handle this first",
      );
    });

    it("times out when no interjection arrives", async () => {
      const session = await makeSession();

      await expect(session.waitForPendingInterjection(1)).resolves.toBe(false);
      expect(session.hasPendingInterjections).toBe(false);
    });
  });

  describe("queued UI messages", () => {
    it("tracks per-surface counts and clears on zero", async () => {
      const session = await makeSession();
      expect(session.hasQueuedUiMessages).toBe(false);

      session.setQueuedUiMessageCount("vscode", 2);
      expect(session.hasQueuedUiMessages).toBe(true);

      session.setQueuedUiMessageCount("browser", 1);
      session.setQueuedUiMessageCount("vscode", 0);
      expect(session.hasQueuedUiMessages).toBe(true);

      session.setQueuedUiMessageCount("browser", 0);
      expect(session.hasQueuedUiMessages).toBe(false);
    });
  });
});

it("preserves lightweight review prompts across every rebuild path", async () => {
  const session = await AgentSession.create({
    mode: "review",
    config: testConfig,
    projectScope: testProjectScope,
    background: true,
    isBackground: true,
    lightweight: true,
  });
  mockedBuildPromptArtifacts.mockClear();
  session.approveForMe = true;
  await session.rebuildSystemPrompt();
  await session.updateModelSelection("another-model", "another-provider");
  await session.setMode("review");
  expect(mockedBuildPromptArtifacts).toHaveBeenCalledTimes(3);
  for (const call of mockedBuildPromptArtifacts.mock.calls) {
    expect(call[2]).toMatchObject({ lightweight: true, isBackground: true });
  }
});

describe("in-flight assistant snapshot", () => {
  it("accumulates the streaming response from agent events", async () => {
    const session = await makeSession();

    session.recordInFlightAgentEvent({
      type: "thinking_start",
      thinkingId: "think-1",
    });
    session.recordInFlightAgentEvent({
      type: "thinking_delta",
      thinkingId: "think-1",
      text: "reasoning",
    });
    session.recordInFlightAgentEvent({
      type: "thinking_end",
      thinkingId: "think-1",
    });
    session.recordInFlightAgentEvent({ type: "text_delta", text: "Hello" });
    session.recordInFlightAgentEvent({ type: "text_delta", text: " world" });
    session.recordInFlightAgentEvent({
      type: "tool_start",
      toolCallId: "tool-1",
      toolName: "read_file",
      input: { path: "a.ts" },
    });

    expect(session.inFlightAssistantBlocks).toEqual([
      { type: "thinking", id: "think-1", text: "reasoning", complete: true },
      { type: "text", text: "Hello world" },
      {
        type: "tool_call",
        id: "tool-1",
        name: "read_file",
        inputJson: JSON.stringify({ path: "a.ts" }),
        complete: false,
      },
    ]);
  });

  it("ignores duplicate starts and child tool calls", async () => {
    const session = await makeSession();

    session.recordInFlightAgentEvent({
      type: "thinking_start",
      thinkingId: "think-1",
    });
    session.recordInFlightAgentEvent({
      type: "thinking_start",
      thinkingId: "think-1",
    });
    session.recordInFlightAgentEvent({
      type: "tool_start",
      toolCallId: "child-1",
      toolName: "read_file",
      parentCallId: "parent-1",
      input: {},
    });

    expect(session.inFlightAssistantBlocks).toEqual([
      { type: "thinking", id: "think-1", text: "", complete: false },
    ]);
  });

  it("clears when the response is committed to the transcript", async () => {
    const session = await makeSession();
    session.recordInFlightAgentEvent({ type: "text_delta", text: "partial" });
    expect(session.inFlightAssistantBlocks).toHaveLength(1);

    session.appendAssistantMessage({
      role: "assistant",
      content: [{ type: "text", text: "partial done" }],
    } as AgentMessage);
    expect(session.inFlightAssistantBlocks).toEqual([]);
  });

  it("clears on done, error, and abort", async () => {
    const session = await makeSession();

    session.recordInFlightAgentEvent({ type: "text_delta", text: "a" });
    session.recordInFlightAgentEvent({
      type: "done",
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });
    expect(session.inFlightAssistantBlocks).toEqual([]);

    session.recordInFlightAgentEvent({ type: "text_delta", text: "b" });
    session.recordInFlightAgentEvent({
      type: "error",
      error: "boom",
      retryable: false,
    });
    expect(session.inFlightAssistantBlocks).toEqual([]);

    session.recordInFlightAgentEvent({ type: "text_delta", text: "c" });
    session.abort();
    expect(session.inFlightAssistantBlocks).toEqual([]);
  });

  it("returns copies so callers cannot mutate the snapshot", async () => {
    const session = await makeSession();
    session.recordInFlightAgentEvent({ type: "text_delta", text: "x" });

    const snapshot = session.inFlightAssistantBlocks;
    if (snapshot[0]?.type === "text") snapshot[0].text = "mutated";
    expect(session.inFlightAssistantBlocks).toEqual([
      { type: "text", text: "x" },
    ]);
  });
});
