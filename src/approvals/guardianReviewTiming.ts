import type {
  ActionGuardianReviewEvent,
  TypeSafeActionFirstPassEvent,
} from "../telemetry/SessionOutcomeTelemetry.js";
import type { GuardianReviewResult } from "./guardianReview.js";

/** Diagnostics only: called once per Guardian review, never affects approval. */
export type GuardianReviewRecorder = (event: ActionGuardianReviewEvent) => void;

/** Reports what an enabled first pass did. Never called while it is off. */
export type FirstPassOutcomeListener = (
  outcome: TypeSafeActionFirstPassEvent["outcome"],
) => void;

export interface GuardianReviewTiming {
  onFirstPassOutcome: FirstPassOutcomeListener;
  /** Marks the start of the Guardian's own work, after any first pass. */
  start(): void;
  /** Records the review if it started, then returns the result unchanged. */
  finish<T extends Pick<GuardianReviewResult, "status" | "outcome" | "model">>(
    result: T,
  ): T;
}

export function createGuardianReviewTiming(options: {
  reviewKind: ActionGuardianReviewEvent["reviewKind"];
  sessionId: string;
  record?: GuardianReviewRecorder;
}): GuardianReviewTiming {
  let firstPass: ActionGuardianReviewEvent["firstPass"] = "not_run";
  let startedAt: number | undefined;
  return {
    onFirstPassOutcome(outcome) {
      firstPass = outcome;
    },
    start() {
      startedAt = Date.now();
    },
    finish(result) {
      if (startedAt === undefined) return result;
      try {
        options.record?.({
          type: "action_guardian_review",
          sessionId: options.sessionId,
          reviewKind: options.reviewKind,
          ...(/^[\w./:+-]{1,100}$/.test(result.model)
            ? { model: result.model }
            : {}),
          status: result.status,
          // Other statuses deny by default, which is not a Guardian decision.
          ...(result.status === "reviewed" ? { outcome: result.outcome } : {}),
          firstPass,
          durationMs: Date.now() - startedAt,
        });
      } catch {
        // Diagnostics cannot alter approval.
      }
      return result;
    },
  };
}
