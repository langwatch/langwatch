import {
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpResource,
  OtlpSpan,
} from "@langwatch/otlp/trace-request";
import { isIdentifierAttributeName, redactAttributeInTurns } from "@langwatch/redaction/pii";
import { isSensitiveAttributeKey } from "@langwatch/redaction/secrets";

import {
  isSkippedOtlpMessage,
  listedNamesOf,
  type PiiModelScope,
  type ScopedText,
} from "./pii-model-scope.rules.ts";
import { maskNationalIdsInText } from "./pii-national-id-findings.rules.ts";
import { type BudgetedText, storedTextOf } from "./pii-redaction-budget.rules.ts";

/** One non-empty OTLP string leaf with its owning object and effective attribute key. */
type OtlpStringLeaf = {
  owner: OtlpAnyValue;
  key: string;
  value: string;
  listedField: string | undefined;
};

type CollectOtlpStringLeavesOptions = {
  skipKey?: (key: string) => boolean;
  skipKvlist?: (entries: readonly OtlpKeyValue[]) => boolean;
  listedFields?: ReadonlySet<string>;
};

function collectFromKvlist({
  entries,
  sensitiveKey,
  listedField,
  leaves,
  seen,
  options,
}: {
  entries: readonly OtlpKeyValue[];
  sensitiveKey: string | null;
  listedField: string | undefined;
  leaves: OtlpStringLeaf[];
  seen: Set<object>;
  options: CollectOtlpStringLeavesOptions | undefined;
}): void {
  if (options?.skipKvlist?.(entries)) return;
  for (const entry of entries) {
    if (options?.skipKey?.(entry.key)) continue;
    const isSensitive = !isIdentifierAttributeName(entry.key) && isSensitiveAttributeKey(entry.key);
    const entrySensitiveKey = sensitiveKey ?? (isSensitive ? entry.key : null);
    const entryListedField =
      (options?.listedFields ? listedNamesOf(entry.key, options.listedFields)[0] : undefined) ??
      listedField;
    collectFromOtlpAnyValue({
      value: entry.value,
      key: entry.key,
      sensitiveKey: entrySensitiveKey,
      listedField: entryListedField,
      leaves,
      seen,
      options,
    });
  }
}

function collectFromOtlpAnyValue({
  value,
  key,
  sensitiveKey,
  listedField,
  leaves,
  seen,
  options,
}: {
  value: OtlpAnyValue | null | undefined;
  key: string;
  sensitiveKey: string | null;
  listedField: string | undefined;
  leaves: OtlpStringLeaf[];
  seen: Set<object>;
  options: CollectOtlpStringLeavesOptions | undefined;
}): void {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  try {
    if (typeof value.stringValue === "string" && value.stringValue.length > 0) {
      leaves.push({
        owner: value,
        key: sensitiveKey ?? key,
        value: value.stringValue,
        listedField,
      });
    }

    const arrayValues = value.arrayValue?.values;
    if (Array.isArray(arrayValues)) {
      for (const child of arrayValues) {
        collectFromOtlpAnyValue({
          value: child,
          key,
          sensitiveKey,
          listedField,
          leaves,
          seen,
          options,
        });
      }
    }

    const kvlistValues = value.kvlistValue?.values;
    if (Array.isArray(kvlistValues)) {
      collectFromKvlist({
        entries: kvlistValues,
        sensitiveKey,
        listedField,
        leaves,
        seen,
        options,
      });
    }
  } finally {
    seen.delete(value);
  }
}

/**
 * Collects every non-empty string leaf in an OTLP attribute list, recursively
 * through lists and objects.
 */
function collectOtlpStringLeaves(
  attributes: readonly OtlpKeyValue[],
  options?: CollectOtlpStringLeavesOptions,
): OtlpStringLeaf[] {
  const leaves: OtlpStringLeaf[] = [];
  const seen = new Set<object>();
  for (const attr of attributes) {
    if (options?.skipKey?.(attr.key)) continue;
    const sensitiveKey =
      !isIdentifierAttributeName(attr.key) && isSensitiveAttributeKey(attr.key) ? attr.key : null;
    const listedField = options?.listedFields
      ? listedNamesOf(attr.key, options.listedFields)[0]
      : undefined;
    collectFromOtlpAnyValue({
      value: attr.value,
      key: attr.key,
      sensitiveKey,
      listedField,
      leaves,
      seen,
      options,
    });
  }
  return leaves;
}

/** Collects every non-empty string leaf in scope for strict PII analysis. */
export function collectScopedOtlpStringLeaves(
  attributes: readonly OtlpKeyValue[],
  scope: PiiModelScope,
): OtlpStringLeaf[] {
  return collectOtlpStringLeaves(attributes, {
    skipKey: (key) => scope.skippedKeys.has(key),
    skipKvlist: (entries) => isSkippedOtlpMessage(entries, scope),
    listedFields: scope.fields,
  });
}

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
  for (const leaf of collectOtlpStringLeaves(attributeSets.flat())) {
    leaf.owner.stringValue = maskNationalIdsInText(leaf.value);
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
  for (const leaf of collectOtlpStringLeaves(attributes)) {
    const { text } = await redactAttributeInTurns({
      key: leaf.key,
      value: leaf.value,
      policy,
      compiledSecretPatterns: compiled.secrets,
      compiledPiiExceptions: compiled.piiExceptions,
    });
    if (text !== leaf.value) leaf.owner.stringValue = text;
  }
}

/**
 * Stamps the marker that records an incomplete strict redaction (idempotent), so the read path
 * can surface it. Names/locations may remain in the content.
 */
export function markPiiAnalysisIncomplete(span: OtlpSpan): void {
  if (span.attributes.some((a) => a.key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR)) return;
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
