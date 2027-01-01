import type { CoreWebAccessBackend, CoreWebToolKind } from "./webActivity.js";

export type CoreWebAccessSelection = "native" | "mcp" | "disabled";
export type CoreWebSearchMode = "cached" | "indexed" | "live";
/** Host-side public image/page retrieval used by inspect_page_images, present_images and Markdown images. */
export type CoreWebImageRetrievalMode = "prompt" | "enabled" | "disabled";

/**
 * Approximate user location for hosted web search ranking. Codex sends it as
 * `user_location`; every field is optional.
 */
export interface CoreWebApproximateLocation {
  /** ISO 3166-1 alpha-2 country code, such as AU. */
  country?: string;
  region?: string;
  city?: string;
  /** IANA time zone, such as Australia/Brisbane. */
  timezone?: string;
}

export interface CoreWebAccessSettings {
  searchBackend: CoreWebAccessSelection;
  fetchBackend: CoreWebAccessSelection;
  nativeSearchMode: CoreWebSearchMode;
  /** Optional on the wire for older peers; normalization always sets it. */
  imageRetrieval?: CoreWebImageRetrievalMode;
  allowedDomains: string[];
  blockedDomains: string[];
  maxSearchUsesPerTurn: number;
  maxFetchUsesPerTurn: number;
  maxFetchContentTokens: number;
  maxReplayBytesPerTurn: number;
  /** Present only when at least one field is configured. */
  approximateLocation?: CoreWebApproximateLocation;
  /**
   * Fill unset location fields from the host's timezone. Optional on the
   * wire for older peers; normalization always sets it.
   */
  detectApproximateLocation?: boolean;
}

export type CoreWebAccessSettingsInput = Partial<CoreWebAccessSettings>;

export interface CoreHostedWebToolCapability {
  supported: boolean;
  supportsDomainRestrictions?: boolean;
  supportsMaxUses?: boolean;
  supportsContentTokenLimit?: boolean;
  supportsCitations?: boolean;
  /** The hosted search tool can open a caller-supplied URL for delegated fetch. */
  supportsPageAccess?: boolean;
}

export interface CoreHostedWebCapabilities {
  search?: CoreHostedWebToolCapability;
  fetch?: CoreHostedWebToolCapability;
  /** The provider has a standalone image search (ChatGPT/Codex sign-in only). */
  imageSearch?: boolean;
}

export interface CoreHostedWebSearchDefinition {
  type: "web_search";
  allowedDomains?: string[];
  blockedDomains?: string[];
  maxUses?: number;
}

export interface CoreHostedWebFetchDefinition {
  type: "web_fetch";
  allowedDomains?: string[];
  blockedDomains?: string[];
  maxUses?: number;
  maxContentTokens?: number;
  citationsEnabled: boolean;
}

export type CoreHostedToolDefinition =
  | CoreHostedWebSearchDefinition
  | CoreHostedWebFetchDefinition;

export type CoreWebAccessResolutionReason =
  | "disabled"
  | "native_selected"
  | "native_unsupported"
  | "native_restrictions_unsupported"
  | "mcp_selected";

export interface CoreResolvedWebAccessRoute {
  kind: CoreWebToolKind;
  backend: Exclude<CoreWebAccessBackend, "mixed">;
  available: boolean;
  reason: CoreWebAccessResolutionReason;
  hostedTool?: CoreHostedToolDefinition;
}

export interface CoreResolvedWebAccessPolicy {
  backend: CoreWebAccessBackend;
  available: boolean;
  routes: {
    search: CoreResolvedWebAccessRoute;
    fetch: CoreResolvedWebAccessRoute;
  };
  settings: CoreWebAccessSettings;
  /** Provider definitions used only by delegated wrapper execution. */
  hostedTools: CoreHostedToolDefinition[];
  enabledKinds: CoreWebToolKind[];
  /** Whether provider image search may be offered. Absent when it may not. */
  imageSearch?: boolean;
  diagnostics: {
    providerSearchSupported: boolean;
    providerFetchSupported: boolean;
    domainRestrictionsRequested: boolean;
    maxSearchUsesEnforced: boolean;
    maxFetchUsesEnforced: boolean;
    maxFetchContentTokensEnforced: boolean;
  };
}

export interface CoreResolveWebAccessPolicyInput {
  settings?: CoreWebAccessSettingsInput;
  providerCapabilities?: CoreHostedWebCapabilities;
}
