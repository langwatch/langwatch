import { type RefObject, useEffect, useRef } from "react";

import type { FeedbackActions, FeedbackEntry } from "../../../model/result-feedback.ts";

/**
 * The comment being typed, shared by both controls. A typed comment is saved when the popover is
 * dismissed and when the control goes away while it is open (a virtualised row), never dropped.
 */
export function useFeedbackDraft({
  own,
  verdict,
  canSave,
  onRate,
}: {
  own: FeedbackEntry | undefined;
  /** The verdict a saved draft is given; undefined when there is none to give it to. */
  verdict: FeedbackEntry["verdict"] | undefined;
  canSave: boolean;
  onRate: FeedbackActions["onRate"];
}): { draftRef: RefObject<string | null>; dismiss: () => void; discard: () => void } {
  const draftRef = useRef<string | null>(null);
  const latest = useRef({ own, verdict, canSave, onRate });
  latest.current = { own, verdict, canSave, onRate };
  const saveDraft = () => {
    const draft = draftRef.current;
    draftRef.current = null;
    const current = latest.current;
    if (draft === null || !current.canSave || !current.verdict) return;
    if (draft.trim() === (current.own?.comment ?? "").trim()) return;
    void current.onRate({ verdict: current.verdict, comment: draft });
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
