import { resultFeedbackCategorySchema } from "@langwatch/experiment-contract";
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
}): {
  draftRef: RefObject<string | null>;
  /** The category being typed, kept like the comment. */
  categoryDraftRef: RefObject<string | null>;
  /** Hands over the typed comment once, or undefined when nothing changed. */
  takeDraft: () => string | undefined;
  /** Hands over the typed category once, or undefined when nothing changed. */
  takeCategory: () => string | undefined;
  dismiss: () => void;
  discard: () => void;
} {
  const draftRef = useRef<string | null>(null);
  const categoryDraftRef = useRef<string | null>(null);
  const latest = useRef({ own, verdictOf, canSave, onRate });
  latest.current = { own, verdictOf, canSave, onRate };
  const takeDraft = () => {
    const draft = draftRef.current;
    draftRef.current = null;
    if (draft === null || draft.trim() === (latest.current.own?.comment ?? "").trim()) return;
    return draft;
  };
  const takeCategory = () => {
    const draft = categoryDraftRef.current;
    categoryDraftRef.current = null;
    if (draft === null || !resultFeedbackCategorySchema.validate(draft)) return;
    if (draft.trim() === (latest.current.own?.category ?? "").trim()) return;
    return draft;
  };
  const saveDraft = () => {
    const draft = takeDraft();
    const category = takeCategory();
    const current = latest.current;
    const verdict = current.verdictOf();
    if ((draft === undefined && category === undefined) || !current.canSave || !verdict) return;
    void current.onRate({ verdict, comment: draft, category });
  };
  const saveOnUnmount = useRef(saveDraft);
  saveOnUnmount.current = saveDraft;
  useEffect(() => () => saveOnUnmount.current(), []);
  return {
    draftRef,
    categoryDraftRef,
    takeDraft,
    takeCategory,
    dismiss: saveDraft,
    discard: () => {
      draftRef.current = null;
      categoryDraftRef.current = null;
    },
  };
}
