/**
 * A legacy `filters` document in the trace filter language, field by field. Only fields whose
 * reading matches the in-memory legacy matcher are translated; any other is named (ADR-258).
 */
import type { FilterField } from "@langwatch/analytics-contract";
import type { LegacyFiltersQuery } from "@langwatch/trace-contract";

/**
 * The filter field each translated legacy field becomes. Each reads what
 * `PRECONDITION_FIELD_MATCHERS` reads from the fold state: one trace attribute, the topic, or
 * the trace's model list.
 */
const FILTER_FIELD_OF: Readonly<Partial<Record<FilterField, string>>> = {
  "metadata.user_id": "trace.attribute.langwatch.user_id",
  "metadata.customer_id": "trace.attribute.langwatch.customer_id",
  "metadata.thread_id": "trace.attribute.gen_ai.conversation.id",
  "traces.origin": "trace.attribute.langwatch.origin",
  "topics.topics": "topic",
  "topics.subtopics": "subtopic",
  "spans.model": "model",
};

/** A value the filter language reads back as itself: no quote, backslash or model wildcard. */
function translatableValue(input: { field: string; value: unknown }): input is {
  field: string;
  value: string;
} {
  const { field, value } = input;
  if (typeof value !== "string" || value === "" || /["\\]/.test(value)) return false;
  return field !== "model" || !value.includes("*");
}

/** Whether a filter value states any condition; empty lists at any depth state none. */
function isActionable(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(isActionable);
}

/** One field's values as alternatives, as the legacy matcher reads a list. */
function alternatives(input: { field: string; values: readonly string[] }): string {
  const tags = input.values.map((value) => `${input.field}:"${value}"`);
  return tags.length === 1 ? (tags[0] ?? "") : `(${tags.join(" OR ")})`;
}

/** The document as one filter: its fields ANDed, each field's values ORed. */
export function translateLegacyFiltersToQuery(input: {
  filters: Readonly<Record<string, unknown>>;
}): LegacyFiltersQuery {
  const parts: string[] = [];
  for (const [legacyField, value] of Object.entries(input.filters)) {
    if (!isActionable(value)) continue;
    const field = Object.hasOwn(FILTER_FIELD_OF, legacyField)
      ? FILTER_FIELD_OF[legacyField as FilterField]
      : undefined;
    if (field === undefined || !Array.isArray(value)) {
      return { kind: "unsupported", field: legacyField };
    }
    const values = value.flatMap((member: unknown) => {
      const candidate = { field, value: member };
      return translatableValue(candidate) ? [candidate.value] : [];
    });
    if (values.length !== value.length) return { kind: "unsupported", field: legacyField };
    parts.push(alternatives({ field, values }));
  }
  return parts.length === 0
    ? { kind: "empty" }
    : { kind: "translated", query: parts.join(" AND ") };
}
