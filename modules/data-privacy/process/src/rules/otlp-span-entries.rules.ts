import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpResource,
  OtlpSpan,
} from "@langwatch/otlp/trace-request";
import { reservesModelOrToolName } from "@langwatch/redaction/pii";

import { spanAttributeSetsOf } from "./otlp-span-strings.rules.ts";
import { isHeldOut } from "./pii-held-out.rules.ts";
import { type PiiModelScope, type ScopedText, scopedTextOf } from "./pii-model-scope.rules.ts";
import {
  type BudgetedText,
  budgetedTextOf,
  budgetUsedAfter,
} from "./pii-redaction-budget.rules.ts";

/** A collected string value with a back-reference for applying the redacted result. */
type StringEntry = {
  /** The object containing the string value */
  owner: OtlpAnyValue | { message?: string | null };
  /** The property name on owner that holds the string value */
  field: "stringValue" | "message";
  /** The parts of the value the model reads: the whole value unless a field rule applies */
  scoped: ScopedText;
  /** Each part within the span's budget: the part sent, and whether the rest is cut */
  budgeted: BudgetedText[];
  /** A model, provider or tool name: its name/place findings are dropped */
  isNameExempt: boolean;
};

/** How a span's strings are read; `used` counts what its budget of characters has given out. */
type Reading = Readonly<{
  scope: PiiModelScope;
  isPolicyUnread: boolean;
  budget: number;
  used: { characters: number };
}>;

/**
 * Every string this span offers the analysis, budgeted in order: attribute sets first, then
 * the status message, then the resource. A value past the span's limit keeps its head.
 */
export function spanEntriesOf({
  span,
  resource,
  scope,
  isPolicyUnread,
  budget,
}: {
  span: OtlpSpan;
  resource: OtlpResource | null;
  scope: PiiModelScope;
  isPolicyUnread: boolean;
  budget: number;
}): StringEntry[] {
  const reading: Reading = { scope, isPolicyUnread, budget, used: { characters: 0 } };
  const entries = spanAttributeSetsOf(span).flatMap((attributes) =>
    attributeEntriesOf({ attributes, reading }),
  );
  const { status } = span;
  if (typeof status?.message === "string" && status.message.length > 0) {
    entries.push(
      budgetedEntryOf({
        owner: status,
        field: "message",
        scoped: scopedTextOf({ key: null, value: status.message, scope }),
        isNameExempt: false,
        reading,
      }),
    );
  }
  entries.push(...attributeEntriesOf({ attributes: resource?.attributes ?? [], reading }));
  return entries;
}

/** A set's string attribute values, identifiers held out. */
function attributeEntriesOf({
  attributes,
  reading,
}: {
  attributes: readonly OtlpKeyValue[];
  reading: Reading;
}): StringEntry[] {
  const { scope, isPolicyUnread } = reading;
  return attributes.flatMap(({ key, value: owner }) => {
    const value = owner.stringValue;
    if (value === undefined || value === null || value.length === 0) return [];
    if (isHeldOut({ key, value, isPolicyUnread })) return [];
    const scoped = scopedTextOf({ key, value, scope });
    const isNameExempt = scoped.whole && reservesModelOrToolName({ key, value });
    return [budgetedEntryOf({ owner, field: "stringValue", scoped, isNameExempt, reading })];
  });
}

/** Each part of one value within what is left of the span's budget, which a cut part uses up. */
function budgetedEntryOf({
  reading: { budget, used },
  ...entry
}: Omit<StringEntry, "budgeted"> & { reading: Reading }): StringEntry {
  const budgeted = entry.scoped.pieces.map((text) => {
    const piece = budgetedTextOf({ text, used: used.characters, budget });
    used.characters = budgetUsedAfter({ budgeted: piece, used: used.characters, budget });
    return piece;
  });
  return { ...entry, budgeted };
}
