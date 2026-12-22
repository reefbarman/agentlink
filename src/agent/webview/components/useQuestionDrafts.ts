import { useCallback, useState } from "preact/hooks";

import type { ComposerMedia } from "./InputArea";
import type { QuestionProgress } from "./QuestionCard";

export type QuestionDraftAttachments = Record<
  string,
  { paths: string[]; media: ComposerMedia[] }
>;

interface QuestionDraft {
  progress: QuestionProgress | null;
  attachments: QuestionDraftAttachments;
}

/**
 * Questions can be resolved while their card is not on screen, so drafts are
 * bounded rather than relying on every one being removed explicitly.
 */
export const MAX_QUESTION_DRAFTS = 20;

const EMPTY_DRAFT: QuestionDraft = { progress: null, attachments: {} };

/**
 * Unsubmitted `ask_user` answers, keyed by question request ID. The question
 * card unmounts when another chat tab is selected, so its answers and
 * attachments must live outside it to survive the switch.
 */
export function useQuestionDrafts() {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, QuestionDraft>>(
    () => new Map(),
  );

  const update = useCallback(
    (requestId: string, change: (draft: QuestionDraft) => QuestionDraft) =>
      setDrafts((current) => {
        const next = new Map(current);
        next.delete(requestId);
        next.set(requestId, change(current.get(requestId) ?? EMPTY_DRAFT));
        while (next.size > MAX_QUESTION_DRAFTS) {
          next.delete(next.keys().next().value!);
        }
        return next;
      }),
    [],
  );

  const setProgress = useCallback(
    (requestId: string, progress: QuestionProgress) =>
      update(requestId, (draft) => ({ ...draft, progress })),
    [update],
  );

  const setAttachments = useCallback(
    (
      requestId: string,
      questionId: string,
      value: QuestionDraftAttachments[string],
    ) =>
      update(requestId, (draft) => ({
        ...draft,
        attachments: { ...draft.attachments, [questionId]: value },
      })),
    [update],
  );

  const clearProgress = useCallback(
    (requestId: string) =>
      setDrafts((current) => {
        const draft = current.get(requestId);
        if (!draft?.progress) return current;
        return new Map(current).set(requestId, { ...draft, progress: null });
      }),
    [],
  );

  const removeDraft = useCallback(
    (requestId: string) =>
      setDrafts((current) => {
        if (!current.has(requestId)) return current;
        const next = new Map(current);
        next.delete(requestId);
        return next;
      }),
    [],
  );

  const getDraft = (requestId: string | undefined): QuestionDraft =>
    (requestId ? drafts.get(requestId) : undefined) ?? EMPTY_DRAFT;

  return { getDraft, setProgress, setAttachments, clearProgress, removeDraft };
}
