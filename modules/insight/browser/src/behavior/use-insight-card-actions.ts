/**
 * What a card sends Langy: an action's ids with the draft as edited, and a comment. Each click
 * mints its own id, so a resent request posts once; the outcome is the card's own notice.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { explainAnyError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import type { InsightAction, InsightCommentSent } from "@langwatch/insight-contract";
import { generate } from "@langwatch/ksuid";
import { useState } from "react";

import { insightApi } from "./insight-api.ts";

export type InsightCardNotice =
  | { kind: "sent"; status: InsightCommentSent["status"] }
  | { kind: "refused"; busy: boolean; title: string; description: string };

/** A fresh id for one click, in the shape the contract's click id takes. */
export function mintInsightClickId(): string {
  return generate("insightclick").toString();
}

export function useInsightCardActions({
  projectId,
  insightId,
}: {
  projectId: string;
  insightId: string;
}) {
  const utils = insightApi.useUtils();
  const [notice, setNotice] = useState<InsightCardNotice | null>(null);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const runAction = insightApi.insights.runAction.useMutation();
  const sendComment = insightApi.insights.comment.useMutation();

  const refused = (error: unknown) => {
    const code = readHandledError(error)?.code;
    // The card drew actions a later run replaced: reading again shows the current ones.
    if (code === "insight_action_not_found") void utils.insights.getAll.invalidate({ projectId });
    const { title, description } = explainAnyError(error);
    setNotice({ kind: "refused", busy: code === "insight_langy_busy", title, description });
  };

  return {
    notice,
    /** The action whose click is on its way; its button shows it, and is usable again after. */
    runningActionId,
    isCommenting: sendComment.isPending,

    /**
     * An action with a prompt, and the draft's body if the person edited it on the card; one with
     * an empty prompt is a dismiss, which moves the card.
     */
    run: ({ action, editedDraft }: { action: InsightAction; editedDraft?: string }) => {
      setNotice(null);
      setRunningActionId(action.id);
      // Per click, not per hook: a second click before the first settles keeps both outcomes.
      void runAction
        .mutateAsync({
          projectId,
          insightId,
          actionId: action.id,
          clickId: mintInsightClickId(),
          ...(editedDraft === undefined ? {} : { editedDraft }),
        })
        .then((run) => {
          if (run.outcome === "sent") setNotice({ kind: "sent", status: run.status });
        }, refused)
        .finally(() => setRunningActionId((id) => (id === action.id ? null : id)));
    },

    comment: ({ text, onSent }: { text: string; onSent: () => void }) => {
      setNotice(null);
      void sendComment
        .mutateAsync({ projectId, insightId, clickId: mintInsightClickId(), text })
        .then((sent) => {
          setNotice({ kind: "sent", status: sent.status });
          onSent();
        }, refused);
    },
  };
}
