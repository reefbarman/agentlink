import type { ChatReasoningEffort as ReasoningEffort } from "@agentlink/protocol/chat-catalog";
import type { RequestContextBreakdown } from "@agentlink/protocol/context-diagnostics";
import { useState } from "preact/hooks";

interface ApiRequestBlockProps {
  requestId: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  inputTokens: number;
  uncachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  outputTokens: number;
  usageEstimated?: boolean;
  durationMs: number;
  timeToFirstToken: number;
  transport?: "http" | "websocket";
  speedTier?: { requested: string; sent?: string; actual?: string };
  contextBreakdown?: RequestContextBreakdown;
}

export function ApiRequestBlock({
  model,
  reasoningEffort,
  inputTokens,
  uncachedInputTokens,
  cacheReadTokens = 0,
  cacheCreationTokens = 0,
  outputTokens,
  usageEstimated,
  durationMs,
  timeToFirstToken,
  transport,
  speedTier,
  contextBreakdown,
}: ApiRequestBlockProps) {
  const [expanded, setExpanded] = useState(false);

  // The default browser relay omits the ledger; legacy snapshots can retain it.
  const ledger = contextBreakdown?.contextLedger;
  const omittedMemory = ledger?.layers.find(
    (layer) =>
      layer.layer === "retrieved_context" &&
      layer.allocatedTokens === 0 &&
      layer.omittedTokens > 0 &&
      layer.requestedTokens <= layer.budgetTokens &&
      layer.requestedTokens > ledger.remainingInputTokens,
  );
  const totalTokens = inputTokens + outputTokens;
  const thinkingSummary = reasoningEffort
    ? ` · Thinking: ${reasoningEffort}`
    : "";
  const tierLabel = (tier: string) =>
    tier === "priority" || tier === "fast"
      ? "Fast"
      : tier === "ultrafast"
        ? "Ultrafast"
        : tier === "default" || tier === "standard"
          ? "Standard"
          : tier;
  const speedStatus = !speedTier
    ? undefined
    : speedTier.actual
      ? `${tierLabel(speedTier.actual)} (confirmed)`
      : speedTier.sent === "default"
        ? `Standard (${tierLabel(speedTier.requested)} not used)`
        : speedTier.sent
          ? `${tierLabel(speedTier.sent)} requested (unconfirmed)`
          : `${tierLabel(speedTier.requested)} selected (not recorded)`;
  const summary = `${model}${thinkingSummary}${speedStatus ? ` · Speed: ${speedStatus}` : ""} · ${totalTokens.toLocaleString()} tokens · ${(durationMs / 1000).toFixed(1)}s`;

  return (
    <div class="api-request-block">
      <button class="api-request-header" onClick={() => setExpanded(!expanded)}>
        <i class={`codicon codicon-chevron-${expanded ? "down" : "right"}`} />
        <i class="codicon codicon-pulse" />
        <span class="api-request-summary">
          {summary}
          {omittedMemory && " · Retrieved memory omitted"}
        </span>
      </button>
      {expanded && (
        <div class="api-request-content">
          <table>
            <tr>
              <td class="api-key">Model</td>
              <td class="api-value">{model}</td>
            </tr>
            <tr>
              <td class="api-key">Transport</td>
              <td class="api-value">
                {transport === "websocket"
                  ? "WebSocket"
                  : transport === "http"
                    ? "HTTP/SSE"
                    : "Not recorded"}
              </td>
            </tr>
            {speedTier && (
              <>
                <tr>
                  <td class="api-key">Speed</td>
                  <td class="api-value">{speedStatus}</td>
                </tr>
                <tr>
                  <td class="api-key">Selected speed</td>
                  <td class="api-value">{tierLabel(speedTier.requested)}</td>
                </tr>
                <tr>
                  <td class="api-key">Sent service tier</td>
                  <td class="api-value">{speedTier.sent ?? "Not recorded"}</td>
                </tr>
                <tr>
                  <td class="api-key">Provider service tier</td>
                  <td class="api-value">
                    {speedTier.actual ?? "Not reported"}
                  </td>
                </tr>
              </>
            )}
            {reasoningEffort && (
              <tr>
                <td class="api-key">Thinking level</td>
                <td class="api-value">{reasoningEffort}</td>
              </tr>
            )}
            <tr>
              <td class="api-key">
                Input tokens{usageEstimated ? " (estimated)" : ""}
              </td>
              <td class="api-value">{inputTokens.toLocaleString()}</td>
            </tr>
            {uncachedInputTokens !== undefined && (
              <tr>
                <td class="api-key">Uncached input</td>
                <td class="api-value">
                  {uncachedInputTokens.toLocaleString()}
                </td>
              </tr>
            )}
            {cacheReadTokens > 0 && (
              <tr>
                <td class="api-key">Cached input</td>
                <td class="api-value">{cacheReadTokens.toLocaleString()}</td>
              </tr>
            )}
            {cacheCreationTokens > 0 && (
              <tr>
                <td class="api-key">Cache creation</td>
                <td class="api-value">
                  {cacheCreationTokens.toLocaleString()}
                </td>
              </tr>
            )}
            <tr>
              <td class="api-key">Output tokens</td>
              <td class="api-value">{outputTokens.toLocaleString()}</td>
            </tr>
            <tr>
              <td class="api-key">Duration</td>
              <td class="api-value">{(durationMs / 1000).toFixed(2)}s</td>
            </tr>
            <tr>
              <td class="api-key">Time to first token</td>
              <td class="api-value">{(timeToFirstToken / 1000).toFixed(2)}s</td>
            </tr>
            {omittedMemory && (
              <tr>
                <td class="api-key">Retrieved memory</td>
                <td class="api-value">
                  {omittedMemory.omittedTokens.toLocaleString()} estimated
                  tokens omitted: the memory block did not fit in the remaining
                  input space. When chat is idle, use <code>/condense</code> to
                  free space or <code>/context-doctor</code> to inspect the
                  latest completed request.
                </td>
              </tr>
            )}
            {contextBreakdown && (
              <>
                <tr>
                  <td class="api-key">Prompt estimate</td>
                  <td class="api-value">
                    {contextBreakdown.prompt.estimatedTokens.toLocaleString()}{" "}
                    tokens ·{" "}
                    {contextBreakdown.prompt.totalChars.toLocaleString()} chars
                  </td>
                </tr>
                {contextBreakdown.prompt.sections.length > 0 && (
                  <tr>
                    <td class="api-key">Prompt sections</td>
                    <td class="api-value api-breakdown-list">
                      {contextBreakdown.prompt.sections.map((section) => (
                        <div key={section.label}>
                          {section.label}:{" "}
                          {section.estimatedTokens.toLocaleString()} tokens
                          {section.count !== undefined &&
                            ` · ${section.count.toLocaleString()} items`}
                        </div>
                      ))}
                    </td>
                  </tr>
                )}
                {contextBreakdown.tools && (
                  <>
                    <tr>
                      <td class="api-key">Tool schemas</td>
                      <td class="api-value">
                        {contextBreakdown.tools.estimatedTokens.toLocaleString()}{" "}
                        tokens ·{" "}
                        {contextBreakdown.tools.totalToolCount.toLocaleString()}{" "}
                        tools
                      </td>
                    </tr>
                    <tr>
                      <td class="api-key">Native tools</td>
                      <td class="api-value">
                        {contextBreakdown.tools.native.estimatedTokens.toLocaleString()}{" "}
                        tokens ·{" "}
                        {contextBreakdown.tools.native.count?.toLocaleString() ??
                          "0"}{" "}
                        tools
                      </td>
                    </tr>
                    {contextBreakdown.tools.mcp.totalToolCount > 0 && (
                      <tr>
                        <td class="api-key">MCP tools</td>
                        <td class="api-value api-breakdown-list">
                          <div>
                            Total:{" "}
                            {contextBreakdown.tools.mcp.estimatedTokens.toLocaleString()}{" "}
                            tokens ·{" "}
                            {contextBreakdown.tools.mcp.totalToolCount.toLocaleString()}{" "}
                            tools ·{" "}
                            {contextBreakdown.tools.mcp.totalServerCount.toLocaleString()}{" "}
                            servers
                          </div>
                          {contextBreakdown.tools.mcp.servers.map((server) => (
                            <div key={server.serverName}>
                              {server.serverName}:{" "}
                              {server.estimatedTokens.toLocaleString()} tokens ·{" "}
                              {server.toolCount.toLocaleString()} tools
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                  </>
                )}
              </>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
