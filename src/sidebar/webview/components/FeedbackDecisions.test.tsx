// @vitest-environment jsdom

import {
  MAX_FEEDBACK_ANSWER,
  type FeedbackDecision,
  type FeedbackEntry,
} from "@agentlink/protocol/sidebar-transport";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";

import { FeedbackList } from "./FeedbackList.js";

afterEach(cleanup);

const decision: FeedbackDecision = {
  id: "decision-id",
  askedAt: 7,
  kind: "feedback",
  title: "A report",
  reason: "Needs a product decision",
  question: "Which one?",
  options: ["Do this", "Leave it"],
  feedbackIds: ["feedback-id"],
};
const entry: FeedbackEntry = {
  id: "feedback-id",
  global_index: 0,
  timestamp: "2026-01-01T00:00:00.000Z",
  tool_name: "execute_command",
  feedback: "Feedback text",
  extension_version: "1.0.0",
  triaged: false,
  status: { id: "feedback-id", state: "on_hold", reason: "On hold because" },
};
const send = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^Send/ });
const box = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Your answer/ });

it("sends the chosen proposal with the owner's thoughts, and lets them retry", () => {
  const postCommand = vi.fn();
  const view = (decisions: FeedbackDecision[]) => (
    <FeedbackList
      entries={[]}
      decisions={decisions}
      postCommand={postCommand}
    />
  );
  const { rerender } = render(view([decision]));
  expect(screen.getByText("1 to decide")).not.toBeNull();
  expect(screen.getByText("Which one?")).not.toBeNull();
  expect(send().disabled).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: "Do this (recommended)" }));
  fireEvent.input(box(), { target: { value: " but keep it small " } });
  expect(box().maxLength).toBe(MAX_FEEDBACK_ANSWER - "Do this".length - 2);
  fireEvent.click(send());
  expect(postCommand).toHaveBeenCalledWith("answerFeedbackDecision", {
    id: "decision-id",
    askedAt: 7,
    answer: "Do this\n\nbut keep it small",
  });
  expect(send().disabled).toBe(true);

  // Posted again without having been taken: what was written is still there.
  rerender(view([{ ...decision }]));
  expect(send().disabled).toBe(false);
  expect(box().value).toBe(" but keep it small ");

  fireEvent.click(screen.getByRole("button", { name: "Clear choice" }));
  fireEvent.click(send());
  expect(postCommand).toHaveBeenLastCalledWith(
    "answerFeedbackDecision",
    expect.objectContaining({ answer: "but keep it small" }),
  );
  rerender(view([]));
  expect(screen.queryByText("Needs your decision")).toBeNull();
});

it("shows only the reason and a text box when there is no question", () => {
  const { question: _question, options: _options, ...plain } = decision;
  render(
    <FeedbackList entries={[]} decisions={[plain]} postCommand={vi.fn()} />,
  );
  expect(screen.getByText("Needs a product decision")).not.toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  fireEvent.input(box(), { target: { value: "Go ahead" } });
  expect(send().disabled).toBe(false);
});

it("points a report on hold to its decision, or says why it is on hold", () => {
  const { rerender } = render(
    <FeedbackList
      entries={[entry]}
      decisions={[decision]}
      postCommand={vi.fn()}
    />,
  );
  expect(screen.getByText("Needs your decision (above)")).not.toBeNull();
  expect(screen.queryByText("On hold because")).toBeNull();
  rerender(<FeedbackList entries={[entry]} postCommand={vi.fn()} />);
  expect(screen.getByText("On hold because")).not.toBeNull();
});
