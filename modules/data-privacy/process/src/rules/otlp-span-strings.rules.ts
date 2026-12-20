import { PRIVACY_PII_INCOMPLETE_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import type { OtlpKeyValue, OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";

import { maskNationalIdsInText } from "./pii-national-id-findings.rules.ts";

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
  }
  if (typeof span.status?.message === "string" && span.status.message.length > 0) {
    span.status.message = maskNationalIdsInText(span.status.message);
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
