import type { CoreResolvedWebAccessPolicy } from "@agentlink/protocol/web-access-policy";
import type { CoreWebToolKind } from "@agentlink/protocol/web-activity";

/** Native web tools a request may offer: the routed kinds plus image search. */
export type NativeWebToolKind = CoreWebToolKind | "image_search";

export function nativeWebToolKindsForPolicy(
  policy: Pick<CoreResolvedWebAccessPolicy, "enabledKinds" | "imageSearch">,
): NativeWebToolKind[] {
  return [
    ...policy.enabledKinds,
    ...(policy.imageSearch ? (["image_search"] as const) : []),
  ];
}

export interface NativeWebToolExecutionRequest {
  kind: CoreWebToolKind;
  input: Record<string, unknown>;
  signal?: AbortSignal;
}

export type NativeImageSearchRequest = Omit<
  NativeWebToolExecutionRequest,
  "kind"
>;

export interface NativeWebToolExecutionProvider {
  execute(request: NativeWebToolExecutionRequest): Promise<unknown>;
  searchImages?(request: NativeImageSearchRequest): Promise<unknown>;
}
