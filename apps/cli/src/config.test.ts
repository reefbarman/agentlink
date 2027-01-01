import {
  DEFAULT_CODEX_MODELS,
  DEFAULT_OPENAI_MODELS,
  compatibleCredentialAccount,
  parseCliConfig,
  resolveSharedCodeModel,
} from "./config.js";
import { describe, expect, it } from "vitest";

import {
  CODEX_PICKER_MODEL_IDS,
  resolveCodexModelReplacement,
} from "@agentlink/core/codex";

const base = {
  schemaVersion: 1,
  defaultModel: { providerId: "codex", modelId: "gpt-5.6-sol" },
  openAiModels: ["gpt-5.6-sol"],
  codexModels: ["gpt-5.6-sol"],
  compatibleProviders: [],
};

describe("resolveSharedCodeModel", () => {
  const retired = "gpt-6.2-astra";
  const replacement = resolveCodexModelReplacement(retired);
  it.each([
    {
      name: "prefers Codex over OpenAI for a shared ID",
      saved: replacement,
      compatible: replacement,
      expected: { providerId: "codex", modelId: replacement },
    },
    {
      name: "uses OpenAI when only it offers the replacement",
      saved: retired,
      compatible: "other",
      codex: "gpt-5.6-sol",
      expected: { providerId: "openai", modelId: replacement },
    },
    {
      name: "keeps an exact compatible ID ahead of a replacement",
      saved: retired,
      compatible: retired,
      expected: { providerId: "custom", modelId: retired },
    },
    {
      name: "resolves a retired ID to its first-party replacement",
      saved: retired,
      compatible: replacement,
      expected: { providerId: "codex", modelId: replacement },
    },
    {
      name: "ignores a replacement available only on a compatible provider",
      saved: retired,
      compatible: replacement,
      codex: "gpt-5.6-sol",
      openai: "gpt-5.6-sol",
      expected: undefined,
    },
    {
      name: "returns no override for an unknown ID",
      saved: "unknown",
      compatible: replacement,
      expected: undefined,
    },
  ])("$name", ({ saved, compatible, codex, openai, expected }) => {
    const config = parseCliConfig({
      ...base,
      codexModels: [codex ?? replacement],
      openAiModels: [openai ?? replacement],
      compatibleProviders: [
        {
          id: "custom",
          baseURL: "https://example.invalid/v1",
          models: [
            {
              id: compatible,
              contextWindow: 8_192,
              maxOutputTokens: 1_024,
              supportsToolUse: true,
            },
          ],
        },
      ],
    });
    expect(resolveSharedCodeModel(config, saved)).toEqual(expected);
  });
});

describe("parseCliConfig", () => {
  it("defaults sockets on and validates the explicit rollback", () => {
    expect(parseCliConfig(base).codexUseWebSocket).toBe(true);
    expect(parseCliConfig(base).updateAutomaticChecks).toBe(true);
    expect(
      parseCliConfig({ ...base, updateAutomaticChecks: false })
        .updateAutomaticChecks,
    ).toBe(false);
    expect(() =>
      parseCliConfig({ ...base, updateAutomaticChecks: "false" }),
    ).toThrow("updateAutomaticChecks must be a boolean");
    expect(
      parseCliConfig({ ...base, codexUseWebSocket: true }).codexUseWebSocket,
    ).toBe(true);
    expect(
      parseCliConfig({ ...base, codexUseWebSocket: false }).codexUseWebSocket,
    ).toBe(false);
    expect(() =>
      parseCliConfig({ ...base, codexUseWebSocket: "false" }),
    ).toThrow("must be a boolean");
  });
  it("keeps and validates the .mcp.json opt-out", () => {
    expect(parseCliConfig(base).readProjectMcpConfig).not.toBe(false);
    expect(
      parseCliConfig({ ...base, readProjectMcpConfig: false })
        .readProjectMcpConfig,
    ).toBe(false);
    expect(() =>
      parseCliConfig({ ...base, readProjectMcpConfig: "false" }),
    ).toThrow("readProjectMcpConfig must be a boolean");
  });
  it.each(["codex", "openai"])(
    "migrates the saved Astra selection for %s",
    (providerId) => {
      const config = parseCliConfig({
        ...base,
        defaultModel: { providerId, modelId: "gpt-6.2-astra" },
        codexModels: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"],
        openAiModels: ["gpt-6.2-astra"],
      });
      expect(config.defaultModel).toEqual({
        providerId,
        modelId: "gpt-6.3-astra",
      });
      expect(config.codexModels).toEqual(["gpt-6.3-astra", "gpt-6.2-sol"]);
      expect(config.openAiModels).toEqual(["gpt-6.3-astra"]);
    },
  );

  it("uses the maintained extension model catalogues for fresh CLI config", () => {
    expect(DEFAULT_CODEX_MODELS).toEqual(
      expect.arrayContaining(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]),
    );
    expect(DEFAULT_CODEX_MODELS).toEqual(CODEX_PICKER_MODEL_IDS);
    expect(DEFAULT_OPENAI_MODELS).toEqual(DEFAULT_CODEX_MODELS);
  });

  it("rejects secret-account overrides and unsafe compatible endpoints", () => {
    const provider = {
      id: "custom",
      baseURL: "https://example.invalid/v1",
      credentialAccount: "codex-oauth-credentials",
      models: [
        {
          id: "model",
          contextWindow: 8_192,
          maxOutputTokens: 1_024,
          supportsToolUse: true,
        },
      ],
    };
    const parsed = parseCliConfig({
      ...base,
      compatibleProviders: [provider],
    });

    expect(parsed.compatibleProviders[0]).not.toHaveProperty(
      "credentialAccount",
    );
    expect(compatibleCredentialAccount(parsed.compatibleProviders[0]!)).toBe(
      "openai-compatible-api-key:custom",
    );
    expect(() =>
      parseCliConfig({
        ...base,
        compatibleProviders: [
          { ...provider, baseURL: "http://attacker.invalid/v1" },
        ],
      }),
    ).toThrow("must use HTTPS or loopback HTTP");
  });

  it.each([undefined, "compatibility", "reasoning"])(
    "retains the compatible model instruction profile: %s",
    (promptProfile) => {
      const parsed = parseCliConfig({
        ...base,
        compatibleProviders: [
          {
            id: "custom",
            baseURL: "https://example.invalid/v1",
            noAuth: true,
            models: [
              {
                id: "local-model",
                contextWindow: 8192,
                maxOutputTokens: 1024,
                supportsToolUse: true,
                promptProfile,
              },
            ],
          },
        ],
      });
      expect(parsed.compatibleProviders[0]?.models[0]?.promptProfile).toBe(
        promptProfile,
      );
    },
  );

  it("rejects an invalid model instruction profile at the exact JSON path", () => {
    expect(() =>
      parseCliConfig({
        ...base,
        compatibleProviders: [
          {
            id: "custom",
            baseURL: "https://example.invalid/v1",
            noAuth: true,
            models: [
              {
                id: "local-model",
                contextWindow: 8192,
                maxOutputTokens: 1024,
                promptProfile: "auto",
              },
            ],
          },
        ],
      }),
    ).toThrow("compatibleProviders[0].models[0].promptProfile");
  });

  it("accepts explicit loopback HTTP metadata with no secret override", () => {
    const parsed = parseCliConfig({
      ...base,
      compatibleProviders: [
        {
          id: "local",
          baseURL: "http://127.0.0.1:1234/v1",
          noAuth: true,
          allowInsecureHttp: true,
          models: [
            {
              id: "local-model",
              contextWindow: 8_192,
              maxOutputTokens: 1_024,
              supportsToolUse: true,
            },
          ],
        },
      ],
    });

    expect(parsed.compatibleProviders[0]).toMatchObject({
      id: "local",
      noAuth: true,
      allowInsecureHttp: true,
    });
  });
});
