import {
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpKeyValue, OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";
import { redactAttributeInTurns } from "@langwatch/redaction/pii";

import { nestedValueOf, redactNestedValueNative } from "./otlp-span-nested-values.rules.ts";
import type { ScopedText } from "./pii-model-scope.rules.ts";
import { maskNationalIdsInText } from "./pii-national-id-findings.rules.ts";
import { type BudgetedText, storedTextOf } from "./pii-redaction-budget.rules.ts";

/** A span's attribute sets: its own, then each event's and each link's. */
export function spanAttributeSetsOf(span: OtlpSpan): OtlpKeyValue[][] {
  return [
    span.attributes,
    ...span.events.map((e) => e.attributes),
    ...span.links.map((l) => l.attributes),
  ];
}

/** Masks check-digit-valid national IDs in every string of the span and its resource, in place. */
export function maskSpanNationalIds(span: OtlpSpan, resource: OtlpResource | null): void {
  const attributeSets = [...spanAttributeSetsOf(span), resource?.attributes ?? []];
  for (const attr of attributeSets.flat()) {
    const value = attr.value.stringValue;
    if (typeof value === "string" && value.length > 0) {
      attr.value.stringValue = maskNationalIdsInText(value);
    }
    for (const nested of nestedValueOf(attr).texts) {
      nested.write(maskNationalIdsInText(nested.text));
    }
  }
  if (typeof span.status?.message === "string" && span.status.message.length > 0) {
    span.status.message = maskNationalIdsInText(span.status.message);
  }
}

/** The in-process secrets and essential-PII pass over one attribute set, in place. */
export async function redactKeyValuesNative({
  attributes,
  policy,
  compiled,
}: {
  attributes: readonly OtlpKeyValue[];
  policy: ResolvedDataPrivacy;
  compiled: {
    secrets: readonly RegExp[] | undefined;
    piiExceptions: readonly RegExp[] | undefined;
  };
}): Promise<void> {
  for (const attr of attributes) {
    if (attr.value.arrayValue || attr.value.kvlistValue) {
      await redactNestedValueNative({ attribute: attr, policy, compiled });
    }
    const value = attr.value.stringValue;
    if (typeof value !== "string" || value.length === 0) continue;
    const { text } = await redactAttributeInTurns({
      key: attr.key,
      value,
      policy,
      compiledSecretPatterns: compiled.secrets,
      compiledPiiExceptions: compiled.piiExceptions,
    });
    if (text !== value) attr.value.stringValue = text;
  }
}

/**
 * Stamps the marker that records an incomplete strict redaction (idempotent), so the read path
 * can surface it. Names/locations may remain in the content.
 */
export function markPiiAnalysisIncomplete(span: OtlpSpan): void {
  const isMarker = ({ key }: { key: string }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR;
  // The read path reads a string only, so a sender's own value of another type is replaced.
  if (span.attributes.some((a) => isMarker(a) && a.value.stringValue)) return;
  span.attributes = span.attributes.filter((a) => !isMarker(a));
  span.attributes.push({
    key: PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
    value: { stringValue: "strict" },
  });
}

/** Marks every span not in `finished` as missing its strict analysis. */
export function markUnfinishedIncomplete({
  spans,
  finished,
}: {
  spans: readonly { span: OtlpSpan }[];
  finished: ReadonlySet<OtlpSpan>;
}): void {
  for (const { span } of spans) if (!finished.has(span)) markPiiAnalysisIncomplete(span);
}

/** Writes back the answered spans' texts, and adds each to `finished`. */
export function storeAnswered({
  collected,
  done,
  cleared,
  finished,
}: {
  collected: readonly {
    span: OtlpSpan;
    entries: readonly {
      owner: object;
      field: string;
      scoped: Pick<ScopedText, "rebuild">;
      budgeted: readonly BudgetedText[];
    }[];
  }[];
  done: ReadonlySet<OtlpSpan>;
  cleared: ReadonlyMap<BudgetedText, string | null>;
  finished: Set<OtlpSpan>;
}): void {
  for (const { span, entries } of collected.filter((each) => done.has(each.span))) {
    for (const entry of entries) {
      const stored = entry.budgeted.map((budgeted) =>
        storedTextOf({ budgeted, cleared: cleared.get(budgeted) }),
      );
      (entry.owner as Record<string, unknown>)[entry.field] = entry.scoped.rebuild(stored);
    }
    finished.add(span);
  }
}
