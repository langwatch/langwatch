/**
 * An insight's actions and draft as a run or a team turn files them, and what a click sends Langy.
 * Pure: a repeated request of the same click writes the same key and the same bytes.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { createHash } from "node:crypto";

import {
  INSIGHT_ACTION_LABEL_MAX,
  type InsightAction,
  type InsightActionInput,
  insightActionInputSchema,
  type InsightDraft,
  insightDraftInputSchema,
  type InsightTone,
  MAX_INSIGHT_ACTIONS,
  quotableInsightTitle,
} from "@langwatch/insight-contract";
import type { z } from "zod";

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

/** Kept with ids minted in the order given, or refused with faults keyed as `fieldErrors`. */
export type TeamInsightActionsCheck =
  | Readonly<{ ok: true; actions: InsightAction[] }>
  | Readonly<{ ok: false; faults: Record<string, string[]> }>;

/**
 * A team filing's actions, refused whole on any fault: the turn is live, so Langy can fix them and
 * file again. Each fault names its action and the rule. "Watch proposes one only for a concrete
 * change" is a judgement no code can check, so it stays the brief's to ask.
 */
export function checkTeamInsightActions({
  actions,
  tone,
}: {
  actions: readonly unknown[];
  tone: InsightTone;
}): TeamInsightActionsCheck {
  const ids = actions.map((input) => mintInsightActions({ actions: [input], draft: null })[0]?.id);
  const whole = [
    ...(actions.length > MAX_INSIGHT_ACTIONS
      ? [`more than ${MAX_INSIGHT_ACTIONS} actions: keep at most ${MAX_INSIGHT_ACTIONS}`]
      : []),
    ...(tone === "good" && actions.length > 0 ? ["an insight marked good proposes no action"] : []),
  ];
  const faults: [string, string[]][] = [
    ...(whole.length > 0 ? [["actions", whole] satisfies [string, string[]]] : []),
    ...actions.flatMap((input, index): [string, string[]][] => {
      const problems = actionProblems({ input, index, ids });
      if (problems.length === 0) return [];
      const named = `actions[${index}] ${quotedLabel(input)}`;
      return [[`actions.${index}`, problems.map((problem) => `${named}: ${problem}`)]];
    }),
  ];
  if (faults.length > 0) return { ok: false, faults: Object.fromEntries(faults) };
  return { ok: true, actions: mintInsightActions({ actions, draft: null }) };
}

/** The rules one proposed action breaks; `ids` are each proposal's id, undefined for a bad one. */
function actionProblems({
  input,
  index,
  ids,
}: {
  input: unknown;
  index: number;
  ids: readonly (string | undefined)[];
}): string[] {
  const parsed = insightActionInputSchema.safeParse(input);
  if (!parsed.success) return parsed.error.issues.map((issue) => brokenRule({ input, issue }));
  const first = ids.indexOf(ids[index]);
  return first < index ? [`a duplicate of actions[${first}]`] : [];
}

function brokenRule({ input, issue }: { input: unknown; issue: z.core.$ZodIssue }): string {
  const [field] = issue.path;
  if (field === undefined) return "not an action with a label and a prompt";
  const name = String(field);
  switch (issue.code) {
    case "invalid_type":
      return fieldOf({ input, name }) === undefined ? `${name} missing` : `${name} is not text`;
    case "too_small":
      return `${name} empty`;
    case "too_big":
      return `${name} longer than ${String(issue.maximum)} characters`;
    // The schema's one custom check on an action's words is the link check.
    case "custom":
      return `${name} holds a link`;
    default:
      return `${name}: ${issue.message}`;
  }
}

/** The label as Langy wrote it, cut at the cap so a refusal does not echo an oversize one. */
function quotedLabel(input: unknown): string {
  const label = fieldOf({ input, name: "label" });
  if (typeof label !== "string") return "(no label)";
  if (label.length <= INSIGHT_ACTION_LABEL_MAX) return `"${label}"`;
  return `"${label.slice(0, INSIGHT_ACTION_LABEL_MAX)}…"`;
}

function fieldOf({ input, name }: { input: unknown; name: string }): unknown {
  if (typeof input !== "object" || input === null) return void 0;
  return Object.entries(input).find(([key]) => key === name)?.[1];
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
