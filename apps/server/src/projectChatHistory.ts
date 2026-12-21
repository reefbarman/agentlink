import type { CoreModelMessage } from "@agentlink/core";
import { scanMemoryText } from "@agentlink/core/memory";
import type { WorkspaceSessionHistorySource } from "@agentlink/core/workspace-session-history";
import type { WorkspaceHost } from "@agentlink/workspace-host";
import type { AskAgentBridge } from "./askAgentBridge.js";
import {
  withFinalStatusHints,
  withoutAutoContinuePrompts,
} from "./sessionProgress.js";

/** Project only the conversation, not tool payloads, attachments or provider replay. */
export function chatHistoryMessages(messages: readonly CoreModelMessage[]) {
  const hinted = withFinalStatusHints(messages) as Array<
    CoreModelMessage & {
      uiHint?: { finalMarker?: { summary?: string } };
    }
  >;
  return withoutAutoContinuePrompts(hinted).flatMap((message) => {
    if (message.isSummary || message.isResumeContext) return [];
    const parts =
      typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap((block) =>
            block.type === "text" ? [block.text] : [],
          );
    const summary =
      message.role === "assistant" && message.uiHint?.finalMarker?.summary;
    if (summary) parts.push(summary);
    const text = parts.join("\n").trim();
    if (!text) return [];
    return [
      {
        role: message.role,
        content: scanMemoryText(text).safe
          ? text
          : "[Sensitive message omitted]",
      },
    ];
  });
}

/** Both catalog and exact reads use this project's principal, never a model-supplied scope. */
export function projectChatHistory(
  host: WorkspaceHost,
  metadata: AskAgentBridge["historyMetadata"],
): WorkspaceSessionHistorySource {
  const { principal, engine } = host;
  const eligible = (sessionId: string) => {
    if (
      !/^[A-Za-z0-9_-]{1,128}$/u.test(sessionId) ||
      host.isBackgroundSession(sessionId)
    )
      return;
    return metadata(sessionId);
  };
  const entry = (
    session: {
      sessionId: string;
      createdAt: number;
      updatedAt: number;
      revision: string;
    },
    title?: string,
  ) => {
    const label =
      title && scanMemoryText(title).safe ? title.slice(0, 200) : "";
    return {
      sessionId: session.sessionId,
      title: label,
      createdAt: session.createdAt,
      lastActiveAt: session.updatedAt,
      revision: JSON.stringify([session.revision, label]),
    };
  };
  return {
    async listSessions() {
      const sessions = await engine.sessions.list({ principal });
      return sessions.flatMap((session) => {
        const meta = eligible(session.sessionId);
        return meta ? [entry(session, meta.title)] : [];
      });
    },
    async readSession(sessionId) {
      if (!eligible(sessionId)) return;
      const { record, summary } = await engine.sessions.hydrate({
        principal,
        sessionId,
      });
      const meta = eligible(sessionId);
      if (!meta || record.sessionId !== sessionId) return;
      const catalog = entry(summary, meta.title);
      const messages = chatHistoryMessages(record.messages);
      const first = messages.find((message) => message.role === "user");
      return {
        ...catalog,
        title: catalog.title || first?.content.slice(0, 80) || "Chat",
        messages,
      };
    },
  };
}
