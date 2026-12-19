import type { AgentMessage } from "./types.js";
import type { NativeWebConversationMessage } from "./providers/types.js";

/**
 * Enough recent messages for the provider to pick its own window (Codex uses
 * the previous and current user messages plus the assistant text between
 * them). The provider transport applies the exact size limits.
 */
const USER_MESSAGES_TO_KEEP = 2;

/**
 * Recent visible conversation as plain text, for provider web search context.
 * Keeps typed user requests and assistant text; drops tool calls, tool
 * results, host-injected data and coordinator interjections.
 */
export function buildWebSearchConversation(
  messages: readonly AgentMessage[],
): NativeWebConversationMessage[] {
  const selected: NativeWebConversationMessage[] = [];
  let userMessages = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user") {
      if (
        typeof message.content !== "string" ||
        message.externalData ||
        message.hostCoordination
      ) {
        continue;
      }
      const text = message.content.trim();
      if (!text) continue;
      selected.push({ role: "user", text });
      userMessages += 1;
      if (userMessages >= USER_MESSAGES_TO_KEEP) break;
      continue;
    }
    if (message.role === "assistant") {
      const text = assistantText(message.content).trim();
      if (text) selected.push({ role: "assistant", text });
    }
  }
  return selected.reverse();
}

function assistantText(content: AgentMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}
