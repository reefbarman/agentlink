import type { CoreModelStreamEvent, CoreModelUsage } from "./modelRuntime.js";

export function coreUsageFromEvent(
  event: Extract<CoreModelStreamEvent, { type: "usage" }>,
): CoreModelUsage {
  return {
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    ...(event.cacheReadTokens !== undefined
      ? { cacheReadTokens: event.cacheReadTokens }
      : {}),
    ...(event.cacheCreationTokens !== undefined
      ? { cacheCreationTokens: event.cacheCreationTokens }
      : {}),
    ...(event.inputTokenBreakdownReported !== undefined
      ? { inputTokenBreakdownReported: event.inputTokenBreakdownReported }
      : {}),
    ...(event.serverToolUsage
      ? { serverToolUsage: event.serverToolUsage }
      : {}),
    ...(event.estimated !== undefined ? { estimated: event.estimated } : {}),
  };
}
