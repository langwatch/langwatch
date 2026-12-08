import type { SplitCall } from "./pii-redaction-split.rules.ts";

/**
 * When a redaction span can still finish on the split slots before its deadline (ADR-207 v14).
 * Spans take the slots oldest first, whatever their organization, so what a span waits for is
 * the spans admitted before it, and a span admitted later never delays it.
 */

/** The characters one split call sends, overlaps included: what it costs the slots. */
export function splitCallCharactersOf(call: SplitCall): number {
  return call.pieces.reduce((sum, piece) => sum + piece.end - piece.start, 0);
}

/** The model's time for one character of a split call, as the span deadline was sized. */
export const PII_REDACTION_MODEL_MS_PER_CHARACTER = 2.5;

/**
 * The share of a span's time left that its estimate may fill. The rest covers what the estimate
 * leaves out: retries, throttle waits, a stalled call's held slot, and a model somewhat slower.
 */
export const PII_REDACTION_SPLIT_BACKLOG_SHARE = 0.85;

/** A span on the split slots, with the characters of its calls not answered yet. */
export type QueuedSpan = Readonly<{
  /** Admission order: a lower one is older, and so has the earlier deadline. */
  order: number;
  remaining: number;
}>;

/** The characters the slots send before `span` is done: the older spans' and its own. */
export function charactersAheadOf({
  span,
  queued,
}: {
  span: QueuedSpan;
  /** Every span on the slots; `span` among them or not. */
  queued: Iterable<QueuedSpan>;
}): number {
  let ahead = span.remaining;
  for (const one of queued) if (one.order < span.order) ahead += one.remaining;
  return ahead;
}

/**
 * Whether `characters` on `slots` slots fit in `withinMs`, the estimate kept to its share.
 * `heldSlotMs`: what slots still held after an aborted call keep from the work, in all.
 */
export function finishesWithin({
  characters,
  heldSlotMs = 0,
  slots,
  withinMs,
}: {
  characters: number;
  heldSlotMs?: number;
  slots: number;
  withinMs: number;
}): boolean {
  const slotMs = characters * PII_REDACTION_MODEL_MS_PER_CHARACTER + heldSlotMs;
  return slotMs / Math.max(1, slots) <= withinMs * PII_REDACTION_SPLIT_BACKLOG_SHARE;
}

/**
 * The characters one organization may hold on `slots` slots while `organizations` (2 or more)
 * sent spans within a span's `deadlineMs`: 1/N of the backlog, which is 85% of what the process
 * clears in that time. It caps an organization's further spans, never its only one.
 */
export function organizationCapOf({
  slots,
  deadlineMs,
  organizations,
}: {
  slots: number;
  deadlineMs: number;
  organizations: number;
}): number {
  const backlog =
    (deadlineMs * PII_REDACTION_SPLIT_BACKLOG_SHARE * slots) / PII_REDACTION_MODEL_MS_PER_CHARACTER;
  return backlog / Math.max(2, organizations);
}
