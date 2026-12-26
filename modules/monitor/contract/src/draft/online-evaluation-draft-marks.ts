/**
 * How an edit marks what it changed: the one place a draft's revision goes up. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import type {
  DraftField,
  EditorDraft,
  FormDraft,
  QueryDraft,
  WhatDraft,
} from "./online-evaluation-draft.ts";

/** Whether two parts of a draft hold the same. */
export function isSame(one: unknown, other: unknown): boolean {
  return one === other || JSON.stringify(one) === JSON.stringify(other);
}

function whatFieldsOf({ level, isBatch, query, endRule, schedule }: WhatDraft) {
  return { level: [level, isBatch], query, endRule, schedule };
}

function formFieldsOf({ name, sample, dailyCap, conditions, label }: FormDraft) {
  return {
    name,
    sample,
    dailyCapUsd: dailyCap,
    preconditions: conditions,
    evaluatorLabel: label,
  };
}

/** The keys whose values differ between two objects of one shape. */
export function changedKeysOf<Fields extends object>(
  before: Fields,
  after: Fields,
): (keyof Fields & string)[] {
  const keys = Object.keys({ ...before, ...after }) as (keyof Fields & string)[];
  return keys.filter((key) => !isSame(before[key], after[key]));
}

/** The draft with the fields an edit changed marked at a new revision; as it was for none. */
export function marked<Draft extends QueryDraft>({
  before,
  after,
  fields,
}: {
  before: Draft;
  after: Draft;
  fields: readonly DraftField[];
}): Draft {
  if (fields.length === 0) return before;
  const revision = before.revision + 1;
  const marks = Object.fromEntries(fields.map((field) => [field, revision]));
  return { ...after, revision, changedAt: { ...before.changedAt, ...marks } };
}

/** The query, its level or its timing changed. */
export function withWhat<Draft extends QueryDraft>({
  draft,
  change,
}: {
  draft: Draft;
  change: Partial<WhatDraft>;
}): Draft {
  const what = { ...draft.what, ...change };
  const fields = changedKeysOf(whatFieldsOf(draft.what), whatFieldsOf(what));
  // The same query printed from other words is another draft to draw, though no field changed.
  if (fields.length === 0 && !isSame(draft.what.words, what.words)) return { ...draft, what };
  return marked({ before: draft, after: { ...draft, what }, fields });
}

/** A field around the judge changed. */
export function withForm({
  draft,
  change,
}: {
  draft: EditorDraft;
  change: Partial<FormDraft>;
}): EditorDraft {
  const form = { ...draft.form, ...change };
  const fields = changedKeysOf(formFieldsOf(draft.form), formFieldsOf(form));
  return marked({ before: draft, after: { ...draft, form }, fields });
}
