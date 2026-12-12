import { type RefObject, useEffect, useRef } from "react";

import type { FeedbackActions, FeedbackEntry } from "../../../model/result-feedback.ts";

/**
 * The comment being typed, shared by both controls. A typed comment is saved when the popover is
 * dismissed and when the control goes away while it is open (a virtualised row), never dropped.
 */
export function useFeedbackDraft({
  own,
  verdictOf,
  canSave,
  onRate,
}: {
  own: FeedbackEntry | undefined;
  /** Read when a draft is sent: the verdict it is given, undefined when there is none. */
  verdictOf: () => FeedbackEntry["verdict"] | undefined;
  canSave: boolean;
  onRate: FeedbackActions["onRate"];
}): { draftRef: RefObject<string | null>; dismiss: () => void; discard: () => void } {
  const draftRef = useRef<string | null>(null);
  const latest = useRef({ own, verdictOf, canSave, onRate });
  latest.current = { own, verdictOf, canSave, onRate };
  const saveDraft = () => {
    const draft = draftRef.current;
    draftRef.current = null;
    const current = latest.current;
    const verdict = current.verdictOf();
    if (draft === null || !current.canSave || !verdict) return;
    if (draft.trim() === (current.own?.comment ?? "").trim()) return;
    void current.onRate({ verdict, comment: draft });
  };
  const saveOnUnmount = useRef(saveDraft);
  saveOnUnmount.current = saveDraft;
  useEffect(() => () => saveOnUnmount.current(), []);
  return {
    draftRef,
    dismiss: saveDraft,
    discard: () => {
      draftRef.current = null;
    },
  };
}
