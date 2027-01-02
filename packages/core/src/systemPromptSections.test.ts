import { describe, expect, it } from "vitest";

import {
  buildBackgroundAgentSection,
  buildBasePrompt,
  buildModePrompt,
  buildModesOverviewSection,
  buildSessionHistoryRecallGuidance,
  buildWorkspaceFoldersSection,
  deriveSystemPromptCapabilities,
  formatModeInstructionBlock,
  FULL_SYSTEM_PROMPT_CAPABILITIES,
  getProviderPrompt,
  SESSION_HISTORY_RECALL_GUIDANCE,
  type SystemPromptCapabilities,
} from "./systemPromptSections.js";

const NO_CAPABILITIES: SystemPromptCapabilities = {
  fileEdits: false,
  commandRetryGuidance: false,
  memory: false,
  askUser: false,
  modeSwitching: false,
  richOutput: false,
  todos: false,
  finalStatus: false,
  approvalFollowUp: false,
  backgroundAgents: false,
  backgroundAgentImages: false,
  backgroundAgentModeRouting: false,
  autoContinue: false,
  sessionHistoryRecall: false,
  workspaceSessionRecall: false,
  reviewTempWrites: false,
  secretTools: false,
};

const GATED_TOOL_MENTIONS = [
  "write_file",
  "apply_diff",
  "retry_guidance",
  "manage_memory",
  "ask_user",
  "modeSwitch",
  "switch_mode",
  "rich-output",
  "todo_write",
  "set_task_status",
  "follow_up",
  "spawn_background_agent",
  "get_background_result",
];

describe("system prompt sections", () => {
  for (const profile of ["compatibility", "reasoning"] as const) {
    it(`renders every guidance section with full capabilities (${profile})`, () => {
      const prompt = buildBasePrompt(profile, {
        identity: "You are AgentLink, a test agent.",
        cwd: "/repo",
        indexedToolScope: "## Indexed tool scope\n\n- surface-owned",
      });
      expect(prompt.startsWith("You are AgentLink, a test agent.\n\n")).toBe(
        true,
      );
      expect(prompt).toContain("/repo");
      expect(prompt).toContain("## Indexed tool scope\n\n- surface-owned");
      for (const mention of GATED_TOOL_MENTIONS.filter(
        (name) =>
          profile === "compatibility" ||
          // The reasoning Core Contract is deliberately terse.
          ![
            "write_file",
            "apply_diff",
            "manage_memory",
            "modeSwitch",
            "switch_mode",
            "rich-output",
            "todo_write",
            "spawn_background_agent",
            "get_background_result",
          ].includes(name),
      )) {
        expect(prompt, mention).toContain(mention);
      }
      expect(prompt).not.toMatch(/\n{3,}/u);
      expect(prompt).toBe(prompt.trim());
    });

    it(`never advertises an absent capability (${profile})`, () => {
      const prompt = buildBasePrompt(profile, {
        identity: "You are AgentLink, a test agent.",
        cwd: "/repo",
        capabilities: NO_CAPABILITIES,
      });
      for (const mention of GATED_TOOL_MENTIONS) {
        expect(prompt, mention).not.toContain(mention);
      }
      expect(prompt).not.toContain("Indexed tool scope");
      expect(prompt).not.toMatch(/\n{3,}/u);
      expect(prompt).toBe(prompt.trim());
    });
  }

  it("keeps ask_user guidance but drops modeSwitch without mode switching", () => {
    const prompt = buildBasePrompt("compatibility", {
      identity: "You are AgentLink, a test agent.",
      cwd: "/repo",
      capabilities: {
        ...FULL_SYSTEM_PROMPT_CAPABILITIES,
        modeSwitching: false,
      },
    });
    expect(prompt).toContain("## Questions & Clarification");
    expect(prompt).toContain("Use the most appropriate question type");
    expect(prompt).not.toContain("modeSwitch");
  });

  it("drops VS Code-only spawn inputs from the background guidance", () => {
    const full = buildBasePrompt("compatibility", {
      identity: "You are AgentLink, a test agent.",
      cwd: "/repo",
    });
    expect(full).toContain("useRecentImages");
    expect(full).toContain("explicit mode `code`");
    const derived = buildBasePrompt("compatibility", {
      identity: "You are AgentLink, a test agent.",
      cwd: "/repo",
      capabilities: deriveSystemPromptCapabilities([
        "spawn_background_agent",
        "get_background_status",
        "get_background_result",
        "kill_background_agent",
      ]),
    });
    expect(derived).toContain("## Background Agent Tools — Usage Guidance");
    expect(derived).toContain(
      'Use `taskClass: "readonly-research"` for pure read-only lookup/exploration and `general` for non-conflicting writable lanes.',
    );
    for (const absent of [
      "useRecentImages",
      "imageIds",
      "explicit mode",
      "permission profile",
    ]) {
      expect(derived, absent).not.toContain(absent);
    }
    // Only the two VS Code-only passages differ.
    expect(
      buildBasePrompt("compatibility", {
        identity: "You are AgentLink, a test agent.",
        cwd: "/repo",
        capabilities: {
          ...FULL_SYSTEM_PROMPT_CAPABILITIES,
          backgroundAgentImages: false,
          backgroundAgentModeRouting: false,
        },
      }).length,
    ).toBeLessThan(full.length);
  });

  it("derives tool capabilities from registered names only", () => {
    expect(deriveSystemPromptCapabilities([])).toEqual(NO_CAPABILITIES);
    const derived = deriveSystemPromptCapabilities([
      "write_file",
      "apply_diff",
      "execute_command",
      "ask_user",
      "todo_write",
      "set_task_status",
      "search_session_history",
      "read_session_excerpt",
      "spawn_background_agent",
    ]);
    expect(derived).toEqual({
      ...NO_CAPABILITIES,
      fileEdits: true,
      askUser: true,
      todos: true,
      finalStatus: true,
      sessionHistoryRecall: true,
    });
    // Edit guidance also routes copies and moves to execute_command.
    expect(
      deriveSystemPromptCapabilities(["write_file", "apply_diff"]).fileEdits,
    ).toBe(false);
  });

  it.each(["compatibility", "reasoning"] as const)(
    "%s always asks for care with secrets, and names the tools only with them",
    (profile) => {
      const build = (secretTools: boolean) =>
        buildBasePrompt(profile, {
          identity: "You are AgentLink, a test agent.",
          cwd: "/repo",
          capabilities: { ...NO_CAPABILITIES, secretTools },
        });
      for (const prompt of [build(false), build(true)]) {
        expect(prompt).toContain("## Secrets");
        expect(prompt).toContain("never ask the user to paste one in chat");
      }
      expect(build(true)).toContain("`secret_send`");
      expect(build(false)).not.toContain("secret_send");
    },
  );

  it.each(["compatibility", "reasoning"] as const)(
    "%s reserves waiting for genuine input blockers",
    (profile) => {
      const prompt = buildBasePrompt(profile, {
        identity: "You are AgentLink, a test agent.",
        cwd: "/repo",
        capabilities: {
          ...NO_CAPABILITIES,
          finalStatus: true,
          autoContinue: true,
        },
      });
      expect(prompt).toContain("no further approved work can proceed");
      expect(prompt).toContain("continueLabel");
      expect(prompt).toContain("continuePrompt");
      expect(prompt).toContain("before waiting");
      expect(prompt).toMatch(/bypass (?:an )?approval/);
    },
  );

  it("drops Auto Continue and ask_user sentences from the final status guidance", () => {
    const prompt = buildBasePrompt("compatibility", {
      identity: "You are AgentLink, a test agent.",
      cwd: "/repo",
      capabilities: { ...NO_CAPABILITIES, finalStatus: true, todos: true },
    });
    expect(prompt).toContain("## Final Response Status");
    expect(prompt).toContain("pass `completeTodos: true`");
    expect(prompt).not.toContain("Auto Continue");
    expect(prompt).not.toContain("trigger automatic continuation");
    expect(prompt).not.toContain("ask_user");
    expect(prompt).toContain(
      "Do not call it for intermediate progress updates when you will continue working in the same turn.",
    );
    const reasoning = buildBasePrompt("reasoning", {
      identity: "You are AgentLink, a test agent.",
      cwd: "/repo",
      capabilities: { ...NO_CAPABILITIES, finalStatus: true },
    });
    expect(reasoning).toContain("never for intermediate progress. Its summary");
    expect(reasoning).not.toContain("ask_user");
  });

  it("names only the recall tools a host has", () => {
    expect(buildSessionHistoryRecallGuidance(NO_CAPABILITIES)).toBe("");
    const sessionOnly = buildSessionHistoryRecallGuidance({
      sessionHistoryRecall: true,
      workspaceSessionRecall: false,
    });
    expect(sessionOnly).toContain("`search_session_history`");
    expect(sessionOnly).not.toContain("search_workspace_sessions");
    expect(sessionOnly).not.toContain("another session");
    expect(SESSION_HISTORY_RECALL_GUIDANCE).toContain(
      "`search_workspace_sessions` then `read_workspace_session_excerpt`",
    );
  });

  it("selects provider tuning by profile and maps openai to codex", () => {
    expect(getProviderPrompt("compatibility", "openai")).toBe(
      getProviderPrompt("compatibility", "codex"),
    );
    expect(getProviderPrompt("compatibility", "anthropic")).toContain(
      "### Visible progress and rationale",
    );
    expect(getProviderPrompt("reasoning", "anthropic")).toBe("");
    expect(getProviderPrompt("reasoning", "codex")).toContain(
      "## Provider-Specific Behavior",
    );
    expect(getProviderPrompt("compatibility", "unknown")).toBe("");
    expect(getProviderPrompt("compatibility", undefined)).toBe("");
  });

  it("falls back to code mode and renders custom modes", () => {
    expect(buildModePrompt("missing")).toBe(buildModePrompt("code"));
    const custom = buildModePrompt("docs", {
      slug: "docs",
      name: "Docs",
      icon: "book",
      toolGroups: ["read"],
      roleDefinition: "Write documentation.",
      customInstructions: "Use British spelling.",
    });
    expect(custom).toContain("## Docs Mode");
    expect(custom).toContain("Write documentation.");
    expect(custom).toContain("### Project Mode Instructions");
  });

  it("formats the conversation mode block with host-supplied rules", () => {
    const block = formatModeInstructionBlock("architect", {
      promptProfile: "reasoning",
      modeRules: "Rule one.",
      plansFolderExists: true,
    });
    expect(block.startsWith('<current_mode mode="architect">\n')).toBe(true);
    expect(block).toContain("## Architect Mode");
    expect(block).toContain("### Mode Rules\n\nRule one.");
    expect(block).toContain("Plans folder (`./plans`): exists");
    expect(block.endsWith("\n</current_mode>")).toBe(true);
    expect(formatModeInstructionBlock("code")).not.toContain("Plans folder");
  });

  it("gates mode instructions to the host's capabilities", () => {
    for (const profile of ["compatibility", "reasoning"] as const) {
      for (const mode of ["code", "architect", "ask", "debug", "review"]) {
        const gated = buildModePrompt(
          mode,
          undefined,
          profile,
          false,
          false,
          NO_CAPABILITIES,
        );
        expect(gated, `${profile} ${mode}`).not.toContain("switch_mode");
        expect(gated, `${profile} ${mode}`).not.toContain(
          "spawn_background_agent",
        );
        expect(gated, `${profile} ${mode}`).not.toMatch(/Mermaid|Vega/u);
      }
    }
    expect(
      buildModePrompt("review", undefined, "compatibility", false, false, {
        ...NO_CAPABILITIES,
        reviewTempWrites: true,
      }),
    ).toContain("write_file");
    // VS Code's defaults are unchanged.
    expect(buildModePrompt("architect")).toBe(
      buildModePrompt(
        "architect",
        undefined,
        "compatibility",
        false,
        false,
        FULL_SYSTEM_PROMPT_CAPABILITIES,
      ),
    );
  });

  it("leaves out the coding-assistant rule for a general assistant", () => {
    const options = { identity: "You are AgentLink.", cwd: "/repo" };
    expect(buildBasePrompt("compatibility", options)).toContain(
      "You are primarily a coding assistant",
    );
    const general = buildBasePrompt("compatibility", {
      ...options,
      codingAssistant: false,
    });
    expect(general).not.toContain("primarily a coding assistant");
    expect(general).toContain("## General Rules");
  });

  it("describes modes with or without model-driven switching", () => {
    expect(buildModesOverviewSection()).toContain("use `switch_mode`");
    const userOnly = buildModesOverviewSection({
      builtInModes: ["code", "ask"],
      modeSwitching: false,
    });
    expect(userOnly).toContain("(built-in: code, ask,");
    expect(userOnly).toContain("You cannot change modes yourself");
    expect(userOnly).not.toContain("switch_mode");
  });

  it("lists workspace folders only for multi-root workspaces", () => {
    expect(buildWorkspaceFoldersSection([{ name: "a", path: "/a" }])).toBe("");
    expect(
      buildWorkspaceFoldersSection([
        { name: "a", path: "/a" },
        { name: "b", path: "/b" },
      ]),
    ).toContain("  - b: /b");
  });

  it("adds the bounded review loop only for review-mode children", () => {
    expect(buildBackgroundAgentSection("review")).toContain(
      "### Bounded Review Loop",
    );
    expect(buildBackgroundAgentSection("code")).not.toContain(
      "### Bounded Review Loop",
    );
  });
});
