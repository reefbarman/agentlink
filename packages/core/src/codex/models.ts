import {
  resolveSupportedReasoningEffort,
  type CoreModelServiceTier,
  type CoreReasoningEffort,
} from "@agentlink/protocol/model-catalog";
import type { PromptProfile } from "@agentlink/protocol/prompt-profile";
import type { CoreModelCapabilities } from "../modelRuntime.js";

export type CodexAuthMethod = "oauth" | "apiKey";

export interface CodexEffectiveModelResolution {
  model: string;
  remapped: boolean;
}

export interface CodexResolvedAuthShape {
  method: CodexAuthMethod;
}

export type CodexTextVerbosity = "low" | "medium" | "high";

export const CODEX_RESPONSES_LITE_HEADER =
  "x-openai-internal-codex-responses-lite";

export const CODEX_ROUTING_TIERS = [
  "cheap",
  "balanced",
  "deep_reasoning",
] as const;
export type CodexRoutingTier = (typeof CODEX_ROUTING_TIERS)[number];

export interface CodexModelDef {
  id: string;
  displayName: string;
  /**
   * Background-agent routing tier. Within a tier, CODEX_MODELS order is the
   * routing and review preference order (first available model wins).
   */
  routingTier: CodexRoutingTier;
  /** Automatic prompt profile on Codex/OpenAI providers. */
  promptProfile: PromptProfile;
  /**
   * Condense at the Codex-aligned 90% default, like Codex auto-compaction.
   * Set for models whose API pricing doubles above 272K input.
   */
  codexAlignedCondense?: boolean;
  contextWindow: number;
  maxInputTokens?: number;
  maxOutputTokens: number;
  /** See CoreModelCapabilities.condenseTargetInputTokens. */
  condenseTargetInputTokens?: number;
  supportsImages: boolean;
  supportsThinking: boolean;
  defaultReasoningEffort: CoreReasoningEffort;
  reasoningEfforts: CoreReasoningEffort[];
  /**
   * `text.verbosity` sent for agent-turn requests. GPT-5.x final-message
   * length is governed primarily by this parameter (default "medium"), not by
   * prompt instructions, so verbose models need it set explicitly. Absent
   * means the parameter is omitted from requests.
   */
  defaultTextVerbosity?: CodexTextVerbosity;
  /**
   * False for models the ChatGPT/Codex OAuth backend serves but the public
   * API-key endpoint does not (e.g. gpt-5.3-codex-spark). Absent means
   * available on both, even when hidden from the picker.
   */
  apiAvailable?: boolean;
  /**
   * Premium service tiers the model accepts, per the Codex model catalog.
   * Fast is sent as `service_tier: "priority"`; Ultrafast is generally
   * available on the API for GPT-6 Astra and GPT-6.2 Astra/Sol. The ChatGPT
   * backend gates both by plan.
   */
  serviceTiers?: readonly CoreModelServiceTier[];
}

const CODEX_FAST_TIER = ["fast"] as const;
const CODEX_FAST_AND_ULTRAFAST_TIERS = ["fast", "ultrafast"] as const;

const GPT_6_API_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly CoreReasoningEffort[];

/** GPT-6.1 Sol, GPT-6.2 Astra/Sol, and GPT-6.3 Astra: no `none` effort. */
const GPT_6_1_SOL_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_6_ASTRA_OAUTH_REASONING_EFFORTS = [
  ...GPT_6_API_REASONING_EFFORTS,
  "ultra",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_6_1_SOL_OAUTH_REASONING_EFFORTS = [
  ...GPT_6_1_SOL_REASONING_EFFORTS,
  "ultra",
] as const satisfies readonly CoreReasoningEffort[];

/**
 * OAuth models the ChatGPT backend only serves through Responses Lite.
 *
 * Codex's bundled catalog marks the GPT-6.x Astra and Sol models
 * `use_responses_lite`, but the backend also serves them on full Responses
 * (AgentLink already relies on that for hosted web search turns). Lite forces
 * `parallel_tool_calls: false`, so only list a model here when full Responses
 * is actually rejected for it.
 */
const CODEX_OAUTH_RESPONSES_LITE_MODELS = new Set<string>();

/**
 * OAuth models that send tools and instructions as the leading `input` items
 * (the Responses Lite layout) on full Responses.
 *
 * With the separate `tools` and `instructions` fields, the ChatGPT backend
 * reuses only about half of the fixed prompt from cache for GPT-6.2, so every
 * turn re-reads the tool definitions (~55% cached against ~92% for GPT-6.1 in
 * the model bench, checked 2026-11-18). The leading-input layout restores
 * full-prefix caching and still allows parallel tool calls.
 */
const CODEX_OAUTH_INPUT_PREFIX_MODELS = new Set<string>([
  "gpt-6.3-astra",
  "gpt-6.2-sol",
]);

/** OAuth models whose Codex catalog exposes the local `ultra` preset. */
const CODEX_OAUTH_ULTRA_PRESET_MODELS = new Set<string>([
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6-astra",
  "gpt-6.1-sol",
]);

const GPT_5_4_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_5_6_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_5_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_5_3_SPARK_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
] as const satisfies readonly CoreReasoningEffort[];

const GPT_5_CODEX_MAX_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const satisfies readonly CoreReasoningEffort[];

/**
 * Capabilities of a specific Responses API endpoint+auth surface.
 *
 * The public OpenAI API (api.openai.com/v1/responses) exposes the full
 * documented Responses feature set. The ChatGPT/Codex backend
 * (chatgpt.com/backend-api/codex/responses) supports native web search but
 * rejects some other parameters the public docs describe, so each capability
 * remains explicit.
 */
export interface ResponsesCaps {
  supportsPreviousResponseId: boolean;
  supportsPersistedReasoning: boolean;
  supportsProMode: boolean;
  supportsPromptCacheKey: boolean;
  supportsPromptCacheRetention: boolean;
  supportsMaxOutputTokens: boolean;
  supportsHostedWebSearch: boolean;
  supportsStructuredOutput?: boolean;
  /**
   * Whether the endpoint accepts `text.verbosity`. The public API supports it
   * for GPT-5-family models; the ChatGPT backend is enabled optimistically —
   * unverified by probing — and callers must fall back on a 400 rejection
   * (see isCodexTextVerbosityRejectionError).
   */
  supportsTextVerbosity: boolean;
}

/** Models shown in both Codex OAuth and OpenAI API-key pickers. */
export const CODEX_PICKER_MODEL_IDS = [
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
] as const;

/**
 * Models the ChatGPT/Codex OAuth backend (chatgpt.com/backend-api/codex)
 * actually serves. Verified by probing the endpoint — it rejects every other
 * model with "<id> is not supported when using Codex with a ChatGPT account",
 * which reaches our SDK as a bare `400 status code (no body)`. The public
 * API-key endpoint (api.openai.com) supports the maintained models except
 * those marked apiAvailable: false, so this gate only applies to OAuth auth.
 *
 * The backend only exposes roughly the current generation and rotates older
 * ones out, so keep this list in sync as models ship. The runtime remap in
 * CodexProvider is the backstop when this drifts.
 *
 * Last verified by live probe on 2026-07-19. gpt-5.4 / gpt-5.4-mini still
 * responded then but are hidden from the official roster with "no longer
 * available" migration notices (5.4 → Terra, 5.4-mini → Luna), i.e. they are
 * in a deprecation grace period — treat them as gone. GPT-6 Sol and Luna were
 * added from OpenAI's 2026-09-22 launch announcement while their gradual Codex
 * rollout was still in progress. GPT-6.1 Sol replaced GPT-6 Sol in the picker
 * on 2026-09-30 from OpenAI's DevDay announcement. GPT-6.1 Terra was added
 * on 2026-10-27 from OpenAI's launch announcement (Codex and API). GPT-6.2
 * Astra and Sol were added on 2026-11-18 from OpenAI's launch announcement and
 * Codex's bundled catalog (Plus, Pro, Enterprise and Edu at launch; OpenAI's
 * pricing page also listed Business for Sol by 2026-12-31).
 * GPT-6.3 Astra was added from OpenAI's 2026-12-11 launch announcement and
 * Codex's bundled catalog (Plus, Pro, Business, Enterprise and Edu rollout).
 */
export const CODEX_CHATGPT_BACKEND_MODEL_IDS = [
  ...CODEX_PICKER_MODEL_IDS,
  "gpt-5.3-codex-spark",
] as const;

/**
 * Upstream replacements the ChatGPT backend publishes when it rotates a model
 * out (the models cache "upgrade" entries: gpt-5.4 → Terra, gpt-5.4-mini →
 * Luna). Preferred over the generic tier remap so we follow the official
 * migration.
 */
const CHATGPT_BACKEND_MODEL_MIGRATIONS: Record<string, string> = {
  "gpt-5.4": "gpt-5.6-terra",
  "gpt-5.4-mini": "gpt-5.6-luna",
  "gpt-5.3-codex": "gpt-5.6-sol",
};

/**
 * Picker models AgentLink has replaced with a newer release. Saved selections
 * and preferences follow these on load, and OAuth requests remap to them.
 */
const SUPERSEDED_MODEL_MIGRATIONS: Record<string, string> = {
  "gpt-6-sol": "gpt-6.1-sol",
};

const CHATGPT_BACKEND_MODEL_SET = new Set<string>(
  CODEX_CHATGPT_BACKEND_MODEL_IDS,
);

/**
 * Default Codex model: the fallback agent model when no mode preference is
 * saved, the OAuth remap target for models the backend no longer serves, and
 * the model for detached helpers (standalone web, image generation). Keep it
 * on the current-generation Sol. Background routing uses CODEX_MODELS tiers.
 */
export const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

/** Cheapest OAuth-served Codex model, used for condensing and cheap-tier tasks. */
export const CODEX_OAUTH_CHEAP_MODEL = "gpt-5.6-luna";

export function isCodexModelServedOnChatgptBackend(modelId: string): boolean {
  return CHATGPT_BACKEND_MODEL_SET.has(modelId);
}

/**
 * Map an arbitrary (possibly OAuth-unavailable) Codex model id to one the
 * ChatGPT backend serves: official upstream migrations first, then a rough
 * tier remap — mini/nano collapse to the cheap model, everything else to the
 * default.
 */
export function remapToChatgptBackendModel(modelId: string): string {
  modelId = resolveCodexModelReplacement(modelId);
  if (isCodexModelServedOnChatgptBackend(modelId)) return modelId;
  const migration =
    SUPERSEDED_MODEL_MIGRATIONS[modelId] ??
    CHATGPT_BACKEND_MODEL_MIGRATIONS[modelId];
  if (migration && CHATGPT_BACKEND_MODEL_SET.has(migration)) return migration;
  if (
    /mini|nano/.test(modelId) &&
    CHATGPT_BACKEND_MODEL_SET.has(CODEX_OAUTH_CHEAP_MODEL)
  ) {
    return CODEX_OAUTH_CHEAP_MODEL;
  }
  return CODEX_DEFAULT_MODEL;
}

export function getCodexUnavailableModelFallback(
  modelId: string,
): string | undefined {
  switch (modelId) {
    case "gpt-5.6-sol":
    case "gpt-5.6-terra":
    case "gpt-5.6-luna":
      return "gpt-5.5";
    case "gpt-5.3-codex-spark":
      return "gpt-5.6-luna";
    // OpenAI-published replacements for the 2026-07-23 API shutdowns.
    case "gpt-5-codex":
    case "gpt-5.1-codex":
    case "gpt-5.1-codex-max":
    case "gpt-5.2-codex":
      return "gpt-5.5";
    case "gpt-5.1-codex-mini":
      return "gpt-5.4-mini";
    default:
      return undefined;
  }
}

/** AgentLink replacements that apply to both first-party authentication paths. */
export const CODEX_MODEL_REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ["gpt-6.2-astra", "gpt-6.3-astra"],
]);

export function resolveCodexModelReplacement(modelId: string): string {
  return CODEX_MODEL_REPLACEMENTS.get(modelId) ?? modelId;
}

export function getCodexModelMigration(modelId: string): string | undefined {
  const replacement = resolveCodexModelReplacement(modelId);
  if (replacement !== modelId) return replacement;
  return (
    SUPERSEDED_MODEL_MIGRATIONS[modelId] ??
    CHATGPT_BACKEND_MODEL_MIGRATIONS[modelId] ??
    getCodexUnavailableModelFallback(modelId)
  );
}

export function resolveCodexEffectiveModel(
  modelId: string,
  authMethod: CodexAuthMethod,
): CodexEffectiveModelResolution {
  const replacement = resolveCodexModelReplacement(modelId);
  if (replacement !== modelId) return { model: replacement, remapped: true };
  if (authMethod !== "oauth" || isCodexModelServedOnChatgptBackend(modelId)) {
    return { model: modelId, remapped: false };
  }
  return { model: remapToChatgptBackendModel(modelId), remapped: true };
}

export function usesCodexResponsesLite(
  modelId: string,
  authMethod?: CodexAuthMethod,
): boolean {
  return (
    authMethod === "oauth" && CODEX_OAUTH_RESPONSES_LITE_MODELS.has(modelId)
  );
}

/**
 * Whether full-Responses requests for this model carry tools and instructions
 * as leading `input` items instead of the `tools` and `instructions` fields.
 */
export function usesCodexInputPrefix(
  modelId: string,
  authMethod?: CodexAuthMethod,
): boolean {
  return authMethod === "oauth" && CODEX_OAUTH_INPUT_PREFIX_MODELS.has(modelId);
}

export function supportsCodexServiceTier(
  modelId: string,
  tier: CoreModelServiceTier,
): boolean {
  return CODEX_MODEL_MAP.get(modelId)?.serviceTiers?.includes(tier) === true;
}

/** Responses API `service_tier` value; Codex names the Fast tier `priority`. */
export function toCodexServiceTierWireValue(
  tier: CoreModelServiceTier,
): string {
  return tier === "fast" ? "priority" : tier;
}

export function getCodexResponsesRequestHeaders(
  modelId: string,
  authMethod?: CodexAuthMethod,
): Record<string, string> | undefined {
  return usesCodexResponsesLite(modelId, authMethod)
    ? { [CODEX_RESPONSES_LITE_HEADER]: "true" }
    : undefined;
}

export function resolveCodexReasoningEffort(params: {
  modelId: string;
  authMethod?: CodexAuthMethod;
  requestedEffort?: CoreReasoningEffort;
}): CoreReasoningEffort | undefined {
  if (params.requestedEffort === "none") return undefined;
  const modelId = resolveCodexModelReplacement(params.modelId);
  const def = getAuthAdjustedModelDef(modelId, params.authMethod);
  const defaultEffort = def?.defaultReasoningEffort ?? "medium";
  const resolvedEffort = params.requestedEffort
    ? resolveSupportedReasoningEffort(
        params.requestedEffort,
        def?.reasoningEfforts,
        defaultEffort,
      )
    : defaultEffort;
  // `ultra` is a Codex client preset. The Astra and Sol catalogs map that
  // local preset to xhigh for the actual Responses request.
  return params.authMethod === "oauth" &&
    CODEX_OAUTH_ULTRA_PRESET_MODELS.has(modelId) &&
    resolvedEffort === "ultra"
    ? "xhigh"
    : resolvedEffort;
}

/** The preferred cheap/fast model for condensing on Codex (OAuth-served). */
export const CODEX_CONDENSE_MODEL = CODEX_OAUTH_CHEAP_MODEL;

/**
 * Ordered fallback chain for condensing when account entitlements vary.
 * OAuth-served models first; gpt-5.4-mini is an API-key-only tail entry (it
 * remains on the public API and is migration-remapped to Luna over OAuth).
 */
export const CODEX_CONDENSE_MODEL_FALLBACKS = [
  CODEX_CONDENSE_MODEL,
  "gpt-5.5",
  "gpt-5.4-mini",
] as const;

const CODEX_400K_INPUT_TOKENS = 272_000;
const CODEX_1M_CONTEXT_TOKENS = 1_050_000;
const CODEX_OAUTH_GPT_6_ASTRA_CONTEXT_TOKENS = 872_000;
const CODEX_OAUTH_GPT_5_5_CONTEXT_TOKENS = 400_000;
const CODEX_OAUTH_GPT_6_1_SOL_DEFAULT_WINDOW_TOKENS = 500_000;

/**
 * Every maintained Codex model. Array order is the background routing and
 * review preference order within each `routingTier`, so keep stronger models
 * ahead of weaker ones in the same tier (Sols before Terras). The picker order
 * is CODEX_PICKER_MODEL_IDS, not this array.
 */
export const CODEX_MODELS: CodexModelDef[] = [
  // Current models, strongest first within each tier.
  {
    id: "gpt-6.3-astra",
    displayName: "GPT-6.3 Astra",
    routingTier: "deep_reasoning",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxInputTokens: 922_000,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "low",
    reasoningEfforts: [...GPT_6_1_SOL_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },

  {
    id: "gpt-6-astra",
    displayName: "GPT-6 Astra",
    routingTier: "deep_reasoning",
    promptProfile: "reasoning",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "low",
    reasoningEfforts: [...GPT_6_API_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_AND_ULTRAFAST_TIERS,
  },
  {
    // Documented 1.05M window with a 922K input cap; no none/minimal effort.
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    routingTier: "balanced",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxInputTokens: 922_000,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_6_1_SOL_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_AND_ULTRAFAST_TIERS,
  },
  {
    // Documented 1.05M window with a 922K input cap; no none/minimal effort.
    id: "gpt-6.1-sol",
    displayName: "GPT-6.1 Sol",
    routingTier: "balanced",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxInputTokens: 922_000,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_6_1_SOL_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    // Superseded by GPT-6.1 Sol; kept for API-key users and migration.
    id: "gpt-6-sol",
    displayName: "GPT-6 Sol",
    routingTier: "balanced",
    promptProfile: "compatibility",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_6_API_REASONING_EFFORTS],
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    id: "gpt-5.6-sol",
    displayName: "GPT-5.6 Sol",
    routingTier: "balanced",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_6_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    id: "gpt-5.5",
    displayName: "GPT-5.5",
    routingTier: "balanced",
    promptProfile: "reasoning",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_4_REASONING_EFFORTS],
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    id: "gpt-5.4",
    displayName: "GPT-5.4",
    routingTier: "balanced",
    promptProfile: "compatibility",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_4_REASONING_EFFORTS],
  },
  // balanced (Terra-class): after the Sols, so Sol is preferred.
  {
    // Documented 1.05M window, 128K output, `none` through `max` effort.
    id: "gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    routingTier: "balanced",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_6_API_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    id: "gpt-5.6-terra",
    displayName: "GPT-5.6 Terra",
    routingTier: "balanced",
    promptProfile: "reasoning",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_6_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },
  // cheap (Luna-class).
  {
    id: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    routingTier: "cheap",
    promptProfile: "compatibility",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_6_API_REASONING_EFFORTS],
    serviceTiers: CODEX_FAST_TIER,
  },
  {
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6 Luna",
    routingTier: "cheap",
    promptProfile: "compatibility",
    codexAlignedCondense: true,
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_6_REASONING_EFFORTS],
    defaultTextVerbosity: "low",
    serviceTiers: CODEX_FAST_TIER,
  },
  // Older models, hidden from the picker.
  {
    // API-key only; ChatGPT sign-in remaps it to a served model.
    id: "gpt-5.4-pro",
    displayName: "GPT-5.4 Pro",
    routingTier: "deep_reasoning",
    promptProfile: "compatibility",
    contextWindow: CODEX_1M_CONTEXT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "high",
    reasoningEfforts: [...GPT_5_4_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.4-mini",
    displayName: "GPT-5.4 Mini",
    routingTier: "cheap",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_4_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.4-nano",
    displayName: "GPT-5.4 Nano",
    routingTier: "cheap",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_4_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.3-codex",
    displayName: "GPT-5.3 Codex",
    routingTier: "balanced",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_REASONING_EFFORTS],
  },
  {
    // Ultra-fast coding model (~1.5k tok/s). ChatGPT/Codex OAuth backend only
    // (supported_in_api: false in the backend roster); text-only input; 128k
    // window. Output/input split is an estimate — the roster doesn't publish a
    // max output figure.
    id: "gpt-5.3-codex-spark",
    displayName: "GPT-5.3 Codex Spark",
    routingTier: "cheap",
    promptProfile: "compatibility",
    contextWindow: 128_000,
    maxInputTokens: 100_000,
    maxOutputTokens: 28_000,
    supportsImages: false,
    supportsThinking: true,
    defaultReasoningEffort: "high",
    reasoningEfforts: [...GPT_5_3_SPARK_REASONING_EFFORTS],
    apiAvailable: false,
  },
  {
    id: "gpt-5.2",
    displayName: "GPT-5.2",
    routingTier: "balanced",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.2-codex",
    displayName: "GPT-5.2 Codex",
    routingTier: "balanced",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.1-codex-mini",
    displayName: "GPT-5.1 Codex Mini",
    routingTier: "cheap",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "medium",
    reasoningEfforts: [...GPT_5_REASONING_EFFORTS],
  },
  {
    id: "gpt-5.1-codex-max",
    displayName: "GPT-5.1 Codex Max",
    routingTier: "deep_reasoning",
    promptProfile: "compatibility",
    contextWindow: 400_000,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
    maxOutputTokens: 128_000,
    supportsImages: true,
    supportsThinking: true,
    defaultReasoningEffort: "xhigh",
    reasoningEfforts: [...GPT_5_CODEX_MAX_REASONING_EFFORTS],
  },
];

export const CODEX_MODEL_MAP = new Map(
  CODEX_MODELS.map((model) => [model.id, model]),
);

/** Background routing tier lists, in CODEX_MODELS preference order. */
export const CODEX_ROUTING_TIER_GROUPS: Readonly<
  Record<CodexRoutingTier, readonly string[]>
> = Object.freeze(
  Object.fromEntries(
    CODEX_ROUTING_TIERS.map((tier) => [
      tier,
      Object.freeze(
        CODEX_MODELS.filter((model) => model.routingTier === tier).map(
          ({ id }) => id,
        ),
      ),
    ]),
  ) as Record<CodexRoutingTier, readonly string[]>,
);

/** The maintained model, or the one a dated snapshot id (`<id>-<date>`) belongs to. */
function findCodexModelFamily(modelId: string): CodexModelDef | undefined {
  const id = modelId.trim().toLowerCase();
  const exact = CODEX_MODEL_MAP.get(id);
  if (exact) return exact;
  let best: CodexModelDef | undefined;
  for (const model of CODEX_MODELS) {
    if (
      id.startsWith(`${model.id}-`) &&
      (!best || model.id.length > best.id.length)
    ) {
      best = model;
    }
  }
  return best;
}

/** Whether the model (or its snapshot) condenses at the Codex-aligned default. */
export function usesCodexAlignedCondense(modelId: string): boolean {
  return (
    findCodexModelFamily(resolveCodexModelReplacement(modelId))
      ?.codexAlignedCondense === true
  );
}

export function getEndpointCaps(auth: CodexResolvedAuthShape): ResponsesCaps {
  if (auth.method === "apiKey") {
    return {
      supportsPreviousResponseId: true,
      supportsPersistedReasoning: true,
      supportsProMode: true,
      supportsPromptCacheKey: true,
      supportsPromptCacheRetention: true,
      supportsMaxOutputTokens: true,
      supportsHostedWebSearch: true,
      supportsStructuredOutput: true,
      supportsTextVerbosity: true,
    };
  }
  return {
    supportsPreviousResponseId: false,
    supportsPersistedReasoning: false,
    supportsProMode: false,
    supportsPromptCacheKey: true,
    supportsPromptCacheRetention: false,
    supportsMaxOutputTokens: false,
    supportsHostedWebSearch: true,
    supportsStructuredOutput: false,
    supportsTextVerbosity: true,
  };
}

/** User-facing values of the `agentlink.codex.textVerbosity` setting. */
export type CodexTextVerbositySetting = "default" | "off" | CodexTextVerbosity;

/**
 * The `text.verbosity` an agent-turn request should carry for a model, or
 * undefined to omit the parameter. `setting` is the raw user configuration:
 * "off" omits the parameter, an explicit level forces it for every model, and
 * "default" (or any unrecognized value) falls back to the per-model default.
 * Deliberately not applied to detached completions (condense, image prompts,
 * web summaries), whose output length should not be tied to chat-narration
 * tuning.
 */
export function resolveCodexTextVerbosity(
  modelId: string,
  setting?: string,
): CodexTextVerbosity | undefined {
  if (setting === "off") return undefined;
  if (setting === "low" || setting === "medium" || setting === "high") {
    return setting;
  }
  return CODEX_MODEL_MAP.get(modelId)?.defaultTextVerbosity;
}

/** Auth-surface metadata where the ChatGPT/Codex backend differs from the API. */
const CODEX_OAUTH_MODEL_OVERRIDES: Record<
  string,
  Partial<
    Pick<
      CodexModelDef,
      | "contextWindow"
      | "maxInputTokens"
      | "maxOutputTokens"
      | "condenseTargetInputTokens"
      | "reasoningEfforts"
      | "defaultReasoningEffort"
    >
  >
> = {
  // Codex's bundled catalog: 872K max window (272K default,
  // so the host's default condense target already fits), `ultra` preset, and
  // a low default effort over the ChatGPT backend.
  "gpt-6.3-astra": {
    contextWindow: CODEX_OAUTH_GPT_6_ASTRA_CONTEXT_TOKENS,
    maxInputTokens: undefined,
    reasoningEfforts: [...GPT_6_1_SOL_OAUTH_REASONING_EFFORTS],
  },

  // Same Codex catalog shape as GPT-6.1 Sol, including the 500K default window.
  "gpt-6.2-sol": {
    contextWindow: CODEX_OAUTH_GPT_6_ASTRA_CONTEXT_TOKENS,
    maxInputTokens: undefined,
    condenseTargetInputTokens: CODEX_OAUTH_GPT_6_1_SOL_DEFAULT_WINDOW_TOKENS,
    reasoningEfforts: [...GPT_6_1_SOL_OAUTH_REASONING_EFFORTS],
    defaultReasoningEffort: "low",
  },
  "gpt-6-astra": {
    contextWindow: CODEX_OAUTH_GPT_6_ASTRA_CONTEXT_TOKENS,
    reasoningEfforts: [...GPT_6_ASTRA_OAUTH_REASONING_EFFORTS],
    defaultReasoningEffort: "low",
  },
  // Codex's bundled catalog (rust-v0.159.1): 872K max window,
  // `ultra` preset, and a low default effort over the ChatGPT backend.
  // Codex raised the ChatGPT-backed default window to 500K (Oct 2026), with no
  // long-context fee on subscription usage. API keys keep the host's default
  // target because API prompts above 272K bill at 2x input / 1.5x output.
  "gpt-6.1-sol": {
    contextWindow: CODEX_OAUTH_GPT_6_ASTRA_CONTEXT_TOKENS,
    maxInputTokens: undefined,
    condenseTargetInputTokens: CODEX_OAUTH_GPT_6_1_SOL_DEFAULT_WINDOW_TOKENS,
    reasoningEfforts: [...GPT_6_1_SOL_OAUTH_REASONING_EFFORTS],
    defaultReasoningEffort: "low",
  },
  "gpt-5.5": {
    contextWindow: CODEX_OAUTH_GPT_5_5_CONTEXT_TOKENS,
    maxInputTokens: CODEX_400K_INPUT_TOKENS,
  },
};

function getAuthAdjustedModelDef(
  modelId: string,
  authMethod?: CodexAuthMethod,
): CodexModelDef | undefined {
  const model = resolveCodexModelReplacement(modelId);
  const def = CODEX_MODEL_MAP.get(model);
  if (!def || authMethod !== "oauth") return def;
  const override = CODEX_OAUTH_MODEL_OVERRIDES[model];
  return override ? { ...def, ...override } : def;
}

export function getCodexModelCapabilities(
  model: string,
  authMethod?: CodexAuthMethod,
): CoreModelCapabilities {
  const def = getAuthAdjustedModelDef(model, authMethod);
  const maxInputTokens = def ? def.maxInputTokens : CODEX_400K_INPUT_TOKENS;
  return {
    supportsThinking: def?.supportsThinking ?? true,
    supportsCaching: true,
    supportsImages: def?.supportsImages ?? true,
    supportsToolUse: true,
    hostedWeb: {
      search: {
        supported: true,
        supportsDomainRestrictions: authMethod === "apiKey",
        supportsCitations: true,
        // OpenAI page open/find actions are part of web_search rather than a
        // separately configurable hosted fetch tool. AgentLink can delegate a
        // web_fetch wrapper call to this page-access mode.
        supportsPageAccess: true,
      },
      fetch: { supported: false },
      // Image search exists only on the ChatGPT/Codex standalone endpoint.
      ...(authMethod === "oauth" ? { imageSearch: true } : {}),
    },
    contextWindow: def?.contextWindow ?? 400_000,
    ...(typeof maxInputTokens === "number" ? { maxInputTokens } : {}),
    maxOutputTokens: def?.maxOutputTokens ?? 128_000,
    ...(typeof def?.condenseTargetInputTokens === "number"
      ? { condenseTargetInputTokens: def.condenseTargetInputTokens }
      : {}),
    reasoningEfforts: def?.reasoningEfforts ?? [...GPT_5_REASONING_EFFORTS],
    defaultReasoningEffort: def?.defaultReasoningEffort ?? "medium",
    ...(def?.serviceTiers?.length ? { serviceTiers: def.serviceTiers } : {}),
  };
}

export function listCodexModels(
  providerId: string,
  authMethod?: CodexAuthMethod,
): Array<{
  id: string;
  displayName: string;
  provider: string;
  capabilities: CoreModelCapabilities;
}> {
  return CODEX_PICKER_MODEL_IDS.map((id) => ({
    id,
    displayName: CODEX_MODEL_MAP.get(id)!.displayName,
    provider: providerId,
    capabilities: getCodexModelCapabilities(id, authMethod),
  }));
}
