import { PII_TRUNCATION_MARKER } from "@langwatch/data-privacy-contract";

/**
 * One value of a record as the model pass takes it: the part sent, and whether the rest was cut
 * because the record had used its character budget. A value with nothing sent is stored as the
 * truncation marker alone.
 */
export type BudgetedText = Readonly<{ sent: string; truncated: boolean }>;

/** `text` within what is left of the record's `budget` after `used` characters. */
export function budgetedTextOf({
  text,
  used,
  budget,
}: {
  text: string;
  used: number;
  budget: number;
}): BudgetedText {
  const room = Math.max(0, budget - used);
  if (text.length <= room) return { sent: text, truncated: false };
  // Never end on half a surrogate pair: the model would read a broken character.
  const end = isHighSurrogate(text.charCodeAt(room - 1)) ? room - 1 : room;
  return { sent: text.slice(0, Math.max(0, end)), truncated: true };
}

/** Characters used after `budgeted`: a cut value spends the whole budget, so nothing follows it. */
export function budgetUsedAfter({
  budgeted,
  used,
  budget,
}: {
  budgeted: BudgetedText;
  used: number;
  budget: number;
}): number {
  return budgeted.truncated ? Math.max(used, budget) : used + budgeted.sent.length;
}

/** What is stored for a budgeted value: its cleared (or unchanged) part, then the marker if cut. */
export function storedTextOf({
  budgeted,
  cleared,
}: {
  budgeted: BudgetedText;
  cleared: string | null | undefined;
}): string {
  const head = cleared ?? budgeted.sent;
  return budgeted.truncated ? head + PII_TRUNCATION_MARKER : head;
}

/** A budgeted value as the analysis reads it: a cut value is no longer its field's whole value. */
export function analysisItemOf({
  budgeted,
  isNameExempt,
  field,
  attributeName,
}: {
  budgeted: BudgetedText;
  isNameExempt: boolean;
  field: string | undefined;
  /** The attribute this is the whole value of. */
  attributeName: string | undefined;
}): { text: string; isNameExempt: boolean; field?: string; attributeName?: string } {
  const text = budgeted.sent;
  const named = attributeName === undefined ? {} : { attributeName };
  return budgeted.truncated || field === undefined
    ? { text, isNameExempt, ...named }
    : { text, isNameExempt, field, ...named };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
