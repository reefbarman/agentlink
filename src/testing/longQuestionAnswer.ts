import type { AgentMessage } from "../agent/types.js";

/** Appears only in the full answer record, never in an omission marker. */
export const LONG_ANSWER_NOTE = "Yes, but only read from it";

/**
 * A session whose question and answer together exceed the Guardian's per-entry
 * limit, so its review context holds only an omission marker for the answer.
 */
export function longQuestionAnswerMessages(
  sessionId: string,
  instruction: string,
): AgentMessage[] {
  const context = "option detail ".repeat(180);
  const questions = [
    { id: "q", type: "yes_no" as const, question: "Use the public service?" },
  ];
  return [
    {
      role: "user",
      content: instruction,
      humanInputId: "input-1",
      uiHint: { userMessage: { origin: "vscode" } },
    },
    {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "long-question",
          name: "ask_user",
          input: { context, questions },
        },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "long-question", content: "ok" },
      ],
      humanQuestionAnswers: [
        {
          source: "human_ui",
          binding: {
            schemaVersion: 1,
            sessionId,
            questionRequestId: "request-long",
            toolCallId: "long-question",
            context,
            questions,
          },
          answers: { q: true },
          notes: { q: LONG_ANSWER_NOTE },
        },
      ],
    },
  ];
}
