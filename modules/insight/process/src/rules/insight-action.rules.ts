/**
 * An insight's actions and draft as a run files them, and the message a click sends Langy.
 * Pure: a repeated request of the same click writes the same key and the same bytes.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { createHash } from "node:crypto";

import {
  type InsightAction,
  type InsightActionInput,
  insightActionInputSchema,
  type InsightDraft,
  insightDraftInputSchema,
  MAX_INSIGHT_ACTIONS,
  quotableInsightTitle,
} from "@langwatch/insight-contract";

/**
 * Minted from the words and the draft a click sends with them, not the position: a renewal that
 * replaces either gives a new id, so a click on a card drawn before it is refused rather than
 * sending words nobody saw. No draft hashes the words alone, as before drafts existed.
 */
function insightActionId({
  label,
  prompt,
  draft,
}: InsightActionInput & { draft: InsightDraft | null }): string {
  const drafted = draft === null ? [] : [draft.header ?? "", draft.body];
  const hex = createHash("sha256")
    .update([label, prompt, ...drafted].join("\u0000"))
    .digest("hex");
  return `a_${hex.slice(0, 10)}`;
}

/**
 * Each proposed action checked alone; a bad one or a repeat is dropped, then the first few kept.
 * `draft` is the checked draft filed beside them, which each id is bound to.
 */
export function mintInsightActions({
  actions,
  draft,
}: {
  actions: readonly unknown[];
  draft: InsightDraft | null;
}): InsightAction[] {
  const checked = actions.flatMap((input) => {
    const parsed = insightActionInputSchema.safeParse(input);
    if (!parsed.success) return [];
    return [{ id: insightActionId({ ...parsed.data, draft }), ...parsed.data }];
  });
  return checked
    .filter((action, index) => checked.findIndex(({ id }) => id === action.id) === index)
    .slice(0, MAX_INSIGHT_ACTIONS);
}

/**
 * The draft and its header as a run proposed them; any fault drops the draft, never the finding.
 */
export function checkInsightDraft({
  draft,
  draftHeader,
}: {
  draft: unknown;
  draftHeader: unknown;
}): { kept: true; draft: InsightDraft } | { kept: false } {
  const parsed = insightDraftInputSchema.safeParse({ body: draft, header: draftHeader });
  return parsed.success ? { kept: true, draft: parsed.data } : { kept: false };
}

/** The key Langy dedupes one click on an action by. */
export function insightActionIdempotencyKey({
  insightId,
  actionId,
  clickId,
}: {
  insightId: string;
  actionId: string;
  clickId: string;
}): string {
  return `insight-action:${insightId}:${actionId}:${clickId}`;
}

/** The key Langy dedupes one sent comment by. */
export function insightCommentIdempotencyKey({
  insightId,
  clickId,
}: {
  insightId: string;
  clickId: string;
}): string {
  return `insight-comment:${insightId}:${clickId}`;
}

/**
 * A fixed line naming the prompt as Langy's proposal the person approved, never their words,
 * then the stored prompt word for word, then the card's draft, with the body they edited if any.
 */
export function insightActionMessage({
  title,
  prompt,
  draft,
  editedDraft,
}: {
  title: string;
  prompt: string;
  draft: InsightDraft | null;
  editedDraft?: string;
}): string {
  const quoted = quotableInsightTitle({ title });
  const framed = `I approved this action Langy proposed on the insight "${quoted}". Langy's proposal:\n\n${prompt}`;
  if (draft === null) return framed;
  const header = draft.header === null ? "" : ` (${draft.header})`;
  if (editedDraft === undefined) {
    return `${framed}\n\nThe draft on the card${header}:\n\n${draft.body}`;
  }
  return `${framed}\n\nThe draft on the card${header}, as I edited it:\n\n${editedDraft}`;
}

/** A fixed framing line, then the person's own words. */
export function insightCommentMessage({ title, text }: { title: string; text: string }): string {
  return `I commented on the insight "${quotableInsightTitle({ title })}":\n\n${text}`;
}
