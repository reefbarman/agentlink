import {
  CODEX_DEFAULT_MODEL,
  CODEX_MODELS,
  CODEX_OAUTH_CHEAP_MODEL,
  CODEX_ROUTING_TIER_GROUPS,
  getCodexModelCapabilities,
  getCodexModelMigration,
  getCodexResponsesRequestHeaders,
  getCodexUnavailableModelFallback,
  getEndpointCaps,
  listCodexModels,
  resolveCodexEffectiveModel,
  resolveCodexReasoningEffort,
  resolveCodexTextVerbosity,
  usesCodexAlignedCondense,
} from "./models.js";
import { describe, expect, it } from "vitest";

describe("Codex routing tiers", () => {
  it("prefers the strongest current model first in each tier", () => {
    expect(CODEX_ROUTING_TIER_GROUPS.deep_reasoning.slice(0, 3)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-astra",
      "gpt-6-astra",
    ]);
    expect(CODEX_ROUTING_TIER_GROUPS.balanced.slice(0, 3)).toEqual([
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "gpt-6-sol",
    ]);
    expect(CODEX_ROUTING_TIER_GROUPS.cheap.slice(0, 2)).toEqual([
      "gpt-6-luna",
      "gpt-5.6-luna",
    ]);
  });

  it("keeps Terra models balanced and behind every Sol", () => {
    const balanced = CODEX_ROUTING_TIER_GROUPS.balanced;
    const lastSol = Math.max(
      ...balanced
        .filter((id) => id.endsWith("-sol"))
        .map((id) => balanced.indexOf(id)),
    );
    for (const terra of ["gpt-6.1-terra", "gpt-5.6-terra"]) {
      expect(balanced.indexOf(terra)).toBeGreaterThan(lastSol);
    }
  });
});

describe("Codex-aligned condense", () => {
  it("matches flagged models and their dated snapshots only", () => {
    expect(usesCodexAlignedCondense("gpt-6.1-terra")).toBe(true);
    expect(usesCodexAlignedCondense("gpt-6.2-astra")).toBe(true);
    expect(usesCodexAlignedCondense("gpt-6.3-astra")).toBe(true);
    expect(usesCodexAlignedCondense("gpt-6.2-sol")).toBe(true);
    expect(usesCodexAlignedCondense("GPT-5.6-Sol-2026-06-25")).toBe(true);
    expect(usesCodexAlignedCondense("gpt-6-luna")).toBe(false);
    expect(usesCodexAlignedCondense("gpt-6-astra")).toBe(false);
    expect(usesCodexAlignedCondense("custom-gpt-5.6-sol")).toBe(false);
  });
});

describe("Codex condense target", () => {
  it("declares the 500K default window for GPT-6.1 Sol only on ChatGPT sign-in", () => {
    expect(
      getCodexModelCapabilities("gpt-6.1-sol", "oauth")
        .condenseTargetInputTokens,
    ).toBe(500_000);
    expect(
      getCodexModelCapabilities("gpt-6.1-sol", "apiKey")
        .condenseTargetInputTokens,
    ).toBeUndefined();
    expect(
      getCodexModelCapabilities("gpt-5.6-sol", "oauth")
        .condenseTargetInputTokens,
    ).toBeUndefined();
  });
});

describe("Codex text verbosity", () => {
  it("defaults GPT-5.6 chat models to low and leaves others unset", () => {
    expect(resolveCodexTextVerbosity("gpt-5.6-sol")).toBe("low");
    expect(resolveCodexTextVerbosity("gpt-5.6-terra")).toBe("low");
    expect(resolveCodexTextVerbosity("gpt-5.6-luna")).toBe("low");
    expect(resolveCodexTextVerbosity("gpt-6-sol")).toBeUndefined();
    expect(resolveCodexTextVerbosity("gpt-6-luna")).toBeUndefined();
    expect(resolveCodexTextVerbosity("gpt-5.5")).toBeUndefined();
    expect(resolveCodexTextVerbosity("unknown-model")).toBeUndefined();
  });

  it("honors the user setting over per-model defaults", () => {
    expect(resolveCodexTextVerbosity("gpt-5.6-terra", "off")).toBeUndefined();
    expect(resolveCodexTextVerbosity("gpt-5.6-terra", "high")).toBe("high");
    expect(resolveCodexTextVerbosity("gpt-5.5", "medium")).toBe("medium");
    expect(resolveCodexTextVerbosity("gpt-5.6-terra", "default")).toBe("low");
    expect(resolveCodexTextVerbosity("gpt-5.6-terra", "bogus")).toBe("low");
    expect(resolveCodexTextVerbosity("gpt-5.5", "off")).toBeUndefined();
  });

  it("is enabled for both endpoint auth surfaces", () => {
    expect(getEndpointCaps({ method: "apiKey" }).supportsTextVerbosity).toBe(
      true,
    );
    expect(getEndpointCaps({ method: "oauth" }).supportsTextVerbosity).toBe(
      true,
    );
  });
});

describe("Codex model resolution", () => {
  it("keeps API-key models unchanged", () => {
    expect(resolveCodexEffectiveModel("gpt-5.4-pro", "apiKey")).toEqual({
      model: "gpt-5.4-pro",
      remapped: false,
    });
  });

  it("keeps OAuth-served models unchanged", () => {
    for (const model of ["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"]) {
      expect(resolveCodexEffectiveModel(model, "oauth")).toEqual({
        model,
        remapped: false,
      });
    }
    expect(resolveCodexEffectiveModel("gpt-5.6-sol", "oauth")).toEqual({
      model: "gpt-5.6-sol",
      remapped: false,
    });
  });

  it("lists GPT-6 and GPT-5.6 models without preview labels", () => {
    const models = listCodexModels("codex");
    expect(models.find(({ id }) => id === "gpt-6-astra")?.displayName).toBe(
      "GPT-6 Astra",
    );
    expect(models.find(({ id }) => id === "gpt-6.1-sol")?.displayName).toBe(
      "GPT-6.1 Sol",
    );
    expect(models.some(({ id }) => id === "gpt-6-sol")).toBe(false);
    expect(models.find(({ id }) => id === "gpt-6-luna")?.displayName).toBe(
      "GPT-6 Luna",
    );
    expect(models.find(({ id }) => id === "gpt-5.6-sol")?.displayName).toBe(
      "GPT-5.6 Sol",
    );
    expect(models.find(({ id }) => id === "gpt-5.6-terra")?.displayName).toBe(
      "GPT-5.6 Terra",
    );
    expect(models.find(({ id }) => id === "gpt-5.6-luna")?.displayName).toBe(
      "GPT-5.6 Luna",
    );
  });

  it("migrates superseded GPT-6 Sol selections to GPT-6.1 Sol", () => {
    expect(getCodexModelMigration("gpt-6-sol")).toBe("gpt-6.1-sol");
    expect(resolveCodexEffectiveModel("gpt-6-sol", "oauth")).toEqual({
      model: "gpt-6.1-sol",
      remapped: true,
    });
    expect(getCodexUnavailableModelFallback("gpt-6.1-sol")).toBeUndefined();
  });

  it("uses GPT-6.1 Sol's documented API limits and Codex catalog OAuth shape", () => {
    expect(getCodexModelCapabilities("gpt-6.1-sol", "apiKey")).toMatchObject({
      contextWindow: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
      reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "medium",
    });
    const oauth = getCodexModelCapabilities("gpt-6.1-sol", "oauth");
    expect(oauth).toMatchObject({
      contextWindow: 872_000,
      maxOutputTokens: 128_000,
      reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      defaultReasoningEffort: "low",
    });
    expect(oauth.maxInputTokens).toBeUndefined();
    expect(
      getCodexResponsesRequestHeaders("gpt-6.1-sol", "oauth"),
    ).toBeUndefined();
    expect(
      getCodexResponsesRequestHeaders("gpt-6.1-sol", "apiKey"),
    ).toBeUndefined();
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-6.1-sol",
        authMethod: "oauth",
        requestedEffort: "ultra",
      }),
    ).toBe("xhigh");
    expect(resolveCodexTextVerbosity("gpt-6.1-sol")).toBe("low");
  });

  it("uses GPT-6.1 Terra's documented limits on both auth methods", () => {
    for (const auth of ["apiKey", "oauth"] as const) {
      const caps = getCodexModelCapabilities("gpt-6.1-terra", auth);
      expect(caps).toMatchObject({
        contextWindow: 1_050_000,
        maxOutputTokens: 128_000,
        reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultReasoningEffort: "medium",
        serviceTiers: ["fast"],
      });
      expect(caps.maxInputTokens).toBeUndefined();
      expect(resolveCodexEffectiveModel("gpt-6.1-terra", auth)).toEqual({
        model: "gpt-6.1-terra",
        remapped: false,
      });
    }
    expect(
      listCodexModels("codex").find(({ id }) => id === "gpt-6.1-terra")
        ?.displayName,
    ).toBe("GPT-6.1 Terra");
    expect(resolveCodexTextVerbosity("gpt-6.1-terra")).toBe("low");
    expect(getCodexUnavailableModelFallback("gpt-6.1-terra")).toBeUndefined();
  });

  it("uses GPT-6.3 Astra's API limits and Codex sign-in capabilities", () => {
    const model = "gpt-6.3-astra";
    const reasoningEfforts = ["low", "medium", "high", "xhigh", "max"];
    const shared = {
      maxOutputTokens: 128_000,
      defaultReasoningEffort: "low",
      serviceTiers: ["fast"],
    };
    expect(getCodexModelCapabilities(model, "apiKey")).toMatchObject({
      ...shared,
      contextWindow: 1_050_000,
      maxInputTokens: 922_000,
      reasoningEfforts,
    });
    const oauth = getCodexModelCapabilities(model, "oauth");
    expect(oauth).toMatchObject({
      ...shared,
      contextWindow: 872_000,
      reasoningEfforts: [...reasoningEfforts, "ultra"],
    });
    expect(oauth.maxInputTokens).toBeUndefined();
    expect(oauth.condenseTargetInputTokens).toBeUndefined();
    expect(resolveCodexTextVerbosity(model)).toBe("low");
    expect(getCodexModelMigration(model)).toBeUndefined();
  });

  it("uses GPT-6.2's documented API limits and Codex catalog OAuth shape", () => {
    for (const model of ["gpt-6.2-astra", "gpt-6.2-sol"]) {
      expect(getCodexModelCapabilities(model, "apiKey")).toMatchObject({
        contextWindow: 1_050_000,
        maxInputTokens: 922_000,
        maxOutputTokens: 128_000,
        reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
        defaultReasoningEffort: "medium",
        serviceTiers: ["fast", "ultrafast"],
      });
      const oauth = getCodexModelCapabilities(model, "oauth");
      expect(oauth).toMatchObject({
        contextWindow: 872_000,
        reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
        defaultReasoningEffort: "low",
      });
      expect(oauth.maxInputTokens).toBeUndefined();
      expect(getCodexResponsesRequestHeaders(model, "oauth")).toBeUndefined();
      expect(getCodexResponsesRequestHeaders(model, "apiKey")).toBeUndefined();
      expect(
        resolveCodexReasoningEffort({
          modelId: model,
          authMethod: "oauth",
          requestedEffort: "ultra",
        }),
      ).toBe("xhigh");
      expect(
        resolveCodexReasoningEffort({
          modelId: model,
          authMethod: "apiKey",
          requestedEffort: "none",
        }),
      ).toBeUndefined();
      expect(resolveCodexTextVerbosity(model)).toBe("low");
      expect(resolveCodexEffectiveModel(model, "oauth")).toEqual({
        model,
        remapped: false,
      });
      expect(getCodexModelMigration(model)).toBeUndefined();
    }
    // Codex defaults Sol to a 500K window; Astra keeps the host default target.
    expect(
      getCodexModelCapabilities("gpt-6.2-sol", "oauth")
        .condenseTargetInputTokens,
    ).toBe(500_000);
    expect(
      getCodexModelCapabilities("gpt-6.2-astra", "oauth")
        .condenseTargetInputTokens,
    ).toBeUndefined();
    const names = listCodexModels("codex");
    expect(names.find(({ id }) => id === "gpt-6.2-astra")?.displayName).toBe(
      "GPT-6.2 Astra",
    );
    expect(names.find(({ id }) => id === "gpt-6.2-sol")?.displayName).toBe(
      "GPT-6.2 Sol",
    );
  });

  it("advertises the service tiers the Codex catalog lists per model", () => {
    for (const auth of ["apiKey", "oauth"] as const) {
      expect(
        getCodexModelCapabilities("gpt-6-astra", auth).serviceTiers,
      ).toEqual(["fast", "ultrafast"]);
      expect(
        getCodexModelCapabilities("gpt-6.1-sol", auth).serviceTiers,
      ).toEqual(["fast"]);
      expect(getCodexModelCapabilities("gpt-5.5", auth).serviceTiers).toEqual([
        "fast",
      ]);
      expect(
        getCodexModelCapabilities("gpt-5.4", auth).serviceTiers,
      ).toBeUndefined();
    }
  });

  it("does not silently fall back from Astra", () => {
    expect(getCodexUnavailableModelFallback("gpt-6-astra")).toBeUndefined();
    expect(getCodexModelMigration("gpt-6-astra")).toBeUndefined();
  });

  it("maps unavailable GPT-5.6 models to gpt-5.5, the last older backend model", () => {
    expect(getCodexUnavailableModelFallback("gpt-5.6-sol")).toBe("gpt-5.5");
    expect(getCodexUnavailableModelFallback("gpt-5.6-terra")).toBe("gpt-5.5");
    expect(getCodexUnavailableModelFallback("gpt-5.6-luna")).toBe("gpt-5.5");
  });

  it("follows upstream migrations for rotated-out OAuth models", () => {
    expect(resolveCodexEffectiveModel("gpt-5.4", "oauth")).toEqual({
      model: "gpt-5.6-terra",
      remapped: true,
    });
    expect(resolveCodexEffectiveModel("gpt-5.4-mini", "oauth")).toEqual({
      model: "gpt-5.6-luna",
      remapped: true,
    });
  });

  it("remaps unavailable OAuth mini/nano models to the cheap OAuth model", () => {
    expect(resolveCodexEffectiveModel("gpt-5.4-nano", "oauth")).toEqual({
      model: CODEX_OAUTH_CHEAP_MODEL,
      remapped: true,
    });
  });

  it("remaps unavailable OAuth non-mini models to the default OAuth model", () => {
    expect(resolveCodexEffectiveModel("gpt-5.4-pro", "oauth")).toEqual({
      model: CODEX_DEFAULT_MODEL,
      remapped: true,
    });
  });

  it("omits reasoning when requested effort is none", () => {
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-5.5",
        requestedEffort: "none",
      }),
    ).toBeUndefined();
  });

  it("uses requested reasoning effort when provided", () => {
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-5.5",
        requestedEffort: "high",
      }),
    ).toBe("high");
  });

  it("clamps requested reasoning to the nearest auth-supported effort", () => {
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-6-astra",
        authMethod: "oauth",
        requestedEffort: "ultra",
      }),
    ).toBe("xhigh");
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-6-astra",
        authMethod: "apiKey",
        requestedEffort: "ultra",
      }),
    ).toBe("max");
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-5.5",
        authMethod: "apiKey",
        requestedEffort: "max",
      }),
    ).toBe("xhigh");
    expect(
      resolveCodexReasoningEffort({
        modelId: "gpt-5.6-sol",
        authMethod: "apiKey",
        requestedEffort: "minimal",
      }),
    ).toBe("medium");
  });

  it("uses the effective model default reasoning effort", () => {
    expect(
      resolveCodexReasoningEffort({ modelId: "gpt-5.3-codex-spark" }),
    ).toBe("high");
    expect(resolveCodexReasoningEffort({ modelId: "gpt-5.4-pro" })).toBe(
      "high",
    );
  });

  it("shows the same maintained models in order for both auth methods", () => {
    const expected = [
      "gpt-6.3-astra",
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6-astra",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5",
    ];
    expect(listCodexModels("codex", "oauth").map(({ id }) => id)).toEqual(
      expected,
    );
    expect(listCodexModels("codex", "apiKey").map(({ id }) => id)).toEqual(
      expected,
    );
    expect(getCodexUnavailableModelFallback("gpt-5.3-codex-spark")).toBe(
      "gpt-5.6-luna",
    );
    expect(getCodexModelMigration("gpt-5.3-codex-spark")).toBe("gpt-5.6-luna");
    // Official upstream migration, independent of AgentLink's default model.
    expect(getCodexModelMigration("gpt-5.3-codex")).toBe("gpt-5.6-sol");
  });

  it("maps API-retired codex models to their published replacements", () => {
    expect(getCodexUnavailableModelFallback("gpt-5.2-codex")).toBe("gpt-5.5");
    expect(getCodexUnavailableModelFallback("gpt-5.1-codex-max")).toBe(
      "gpt-5.5",
    );
    expect(getCodexUnavailableModelFallback("gpt-5.1-codex-mini")).toBe(
      "gpt-5.4-mini",
    );
  });

  it("uses the remapped effective model default reasoning effort", () => {
    const resolution = resolveCodexEffectiveModel("gpt-5.1-codex-max", "oauth");
    expect(resolution).toEqual({ model: CODEX_DEFAULT_MODEL, remapped: true });
    expect(resolveCodexReasoningEffort({ modelId: resolution.model })).toBe(
      "medium",
    );
  });

  it("falls back to medium reasoning for unknown models", () => {
    expect(resolveCodexReasoningEffort({ modelId: "unknown-model" })).toBe(
      "medium",
    );
  });
});

describe("Codex hosted web capabilities", () => {
  it("advertises cited hosted search for API-key and OAuth Responses", () => {
    expect(getCodexModelCapabilities("gpt-5.5", "apiKey").hostedWeb).toEqual({
      search: {
        supported: true,
        supportsDomainRestrictions: true,
        supportsCitations: true,
        supportsPageAccess: true,
      },
      fetch: { supported: false },
    });
    expect(getCodexModelCapabilities("gpt-5.5", "oauth").hostedWeb).toEqual({
      search: {
        supported: true,
        supportsDomainRestrictions: false,
        supportsCitations: true,
        supportsPageAccess: true,
      },
      fetch: { supported: false },
    });
  });
});

describe("Codex auth-adjusted context windows", () => {
  it("sends full Responses (no Lite header) for every current model", () => {
    // Lite forces parallel_tool_calls off, so it is reserved for models the
    // backend rejects on full Responses. No current model needs it.
    for (const model of CODEX_MODELS.map(({ id }) => id)) {
      for (const auth of ["oauth", "apiKey"] as const) {
        expect(getCodexResponsesRequestHeaders(model, auth)).toBeUndefined();
      }
    }
  });

  it("uses distinct Astra capabilities for API key and OAuth", () => {
    const api = getCodexModelCapabilities("gpt-6-astra", "apiKey");
    expect(api).toMatchObject({
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "low",
    });

    const oauth = getCodexModelCapabilities("gpt-6-astra", "oauth");
    expect(oauth).toMatchObject({
      contextWindow: 872_000,
      maxOutputTokens: 128_000,
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ],
      defaultReasoningEffort: "low",
    });
  });

  it("clamps gpt-5.5 to the enforced 400k/272k window over OAuth", () => {
    const caps = getCodexModelCapabilities("gpt-5.5", "oauth");
    expect(caps.contextWindow).toBe(400_000);
    expect(caps.maxInputTokens).toBe(272_000);
  });

  it("uses the full advertised GPT-6 Sol/Luna and GPT-5.6 windows over OAuth", () => {
    for (const model of [
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
    ]) {
      const caps = getCodexModelCapabilities(model, "oauth");
      expect(caps.contextWindow).toBe(1_050_000);
      expect(caps.maxInputTokens).toBeUndefined();
      expect(caps.maxOutputTokens).toBe(128_000);
      expect(caps.reasoningEfforts).not.toContain("ultra");
      expect(caps.reasoningEfforts).toEqual([
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ]);
    }
  });

  it("keeps the full advertised window over API-key auth", () => {
    for (const model of ["gpt-5.4", "gpt-5.5", "gpt-6-sol", "gpt-6-luna"]) {
      const caps = getCodexModelCapabilities(model, "apiKey");
      expect(caps.contextWindow).toBe(1_050_000);
      expect(caps.maxInputTokens).toBeUndefined();
    }
  });
});
