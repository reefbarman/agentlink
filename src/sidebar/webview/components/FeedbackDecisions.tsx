import {
  MAX_FEEDBACK_ANSWER,
  type FeedbackDecision,
  type PostCommand,
} from "@agentlink/protocol/sidebar-transport";
import { useEffect, useState } from "preact/hooks";

interface Props {
  decisions: FeedbackDecision[];
  postCommand: PostCommand;
}

const KIND_LABELS = {
  feedback: "Feedback",
  finding: "Code review finding",
  idea: "Feature idea",
} satisfies Record<FeedbackDecision["kind"], string>;

/** What Assistant's automatic work waits for, with room to answer. */
export function FeedbackDecisions({ decisions, postCommand }: Props) {
  if (decisions.length === 0) return null;
  return (
    <section class="feedback-decisions" aria-label="Needs your decision">
      <div class="feedback-decisions-heading">
        <span>Needs your decision</span>
        <span>{decisions.length}</span>
      </div>
      {decisions.map((decision) => (
        <DecisionCard
          key={`${decision.id}:${decision.askedAt}`}
          decision={decision}
          decisions={decisions}
          postCommand={postCommand}
        />
      ))}
    </section>
  );
}

function DecisionCard({
  decision,
  decisions,
  postCommand,
}: Props & { decision: FeedbackDecision }) {
  const { id, askedAt, kind, title, reason, question, options = [] } = decision;
  const [choice, setChoice] = useState<number>();
  const [thoughts, setThoughts] = useState("");
  const [sending, setSending] = useState(false);
  // The list is posted again after every answer. Still here: it was not taken.
  useEffect(() => setSending(false), [decisions]);

  const chosen = choice === undefined ? "" : options[choice]!;
  const separator = chosen && thoughts.trim() ? "\n\n" : "";
  const answer = `${chosen}${separator}${thoughts.trim()}`;
  return (
    <form
      class="feedback-row feedback-decision"
      onSubmit={(event) => {
        event.preventDefault();
        if (!answer || sending) return;
        setSending(true);
        postCommand("answerFeedbackDecision", { id, askedAt, answer });
      }}
    >
      <div class="feedback-header">
        <span class="badge">{KIND_LABELS[kind]}</span>
        <span class="feedback-time" title={new Date(askedAt).toISOString()}>
          {new Date(askedAt).toLocaleDateString([], {
            month: "short",
            day: "numeric",
          })}
        </span>
      </div>
      <div class="feedback-text">
        <strong>{question ?? title}</strong>
      </div>
      <details class="feedback-details" open={!question}>
        <summary>Background</summary>
        {question && <p>{title}</p>}
        <p>{reason}</p>
      </details>
      {options.length > 0 && (
        <fieldset class="feedback-options" disabled={sending}>
          <legend>Proposals</legend>
          {options.map((option, index) => (
            <label key={index}>
              <input
                type="radio"
                name={`decision-${id}`}
                checked={choice === index}
                onChange={() => setChoice(index)}
              />
              <span>
                {option}
                {index === 0 && " (recommended)"}
              </span>
            </label>
          ))}
          {choice !== undefined && (
            <button
              type="button"
              class="btn-inline"
              onClick={() => setChoice(undefined)}
            >
              Clear choice
            </button>
          )}
        </fieldset>
      )}
      <textarea
        class="feedback-answer"
        rows={3}
        value={thoughts}
        disabled={sending}
        maxLength={MAX_FEEDBACK_ANSWER - chosen.length - 2}
        placeholder={
          options.length > 0
            ? "Add your thoughts, or write your own answer…"
            : "What should it do?"
        }
        aria-label={`Your answer: ${question ?? title}`}
        onInput={(event) => setThoughts(event.currentTarget.value)}
      />
      <button
        type="submit"
        class="btn btn-primary"
        disabled={!answer || answer.length > MAX_FEEDBACK_ANSWER || sending}
        title="Assistant checks this again with your answer. Any change still arrives as a draft pull request."
      >
        {sending ? "Sending…" : "Send answer"}
      </button>
    </form>
  );
}
