/**
 * Which attributes a chart is grouped, filtered or measured by, so it answers nothing by an
 * attribute a data-privacy rule restricts from the reader.
 * @see specs/lwql/restricted-attributes.feature
 */
import {
  type AnalyticsFeedbackEvent,
  AnalyticsRestrictedAttributeError,
  type AnalyticsSeries,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import {
  DataPrivacyRulesUnavailableError,
  EVENT_TYPE_ATTRIBUTE,
  type FilterAttributeRead,
  filterAttributeReads,
  filterFieldAttributes,
  LANGY_TRACE_ORIGIN,
} from "@langwatch/trace-contract";

import {
  isAttributeHidden,
  isAttributeOrSourceHidden,
  isNestedValueHidden,
} from "./lwql-hidden-attributes.rules.ts";

/** Filters as sent: a picker's are not parsed before the store reads them. */
type ChartFilters = Readonly<Record<string, unknown>>;

type ChartRequest = Readonly<{
  groupBy?: string | undefined;
  filters?: ChartFilters | undefined;
  series?: readonly AnalyticsSeries[] | undefined;
  excludeOrigins?: readonly string[] | undefined;
}>;

const VOTE = "event.metrics.vote";
const SCORE = "event.metrics.score";
const ORIGIN = "langwatch.origin";

/** Groupings that are not named as the filter on the same attribute is. */
const GROUP_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map([
  ["metadata.model", ["metadata.model"]],
  ["metadata.span_type", ["langwatch.span.type"]],
  ["sentiment.thumbs_up_down", [VOTE]],
]);

const readsOf = (field: string, attributes: readonly string[]): FilterAttributeRead[] =>
  attributes.map((attribute) => ({ field, attribute }));

/** Metrics that are counted without naming a value, and answer one under any other aggregation. */
const COUNTED_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map([
  ["metadata.user_id", filterFieldAttributes({ field: "metadata.user_id" })],
  ["metadata.thread_id", filterFieldAttributes({ field: "metadata.thread_id" })],
  ["sentiment.thumbs_up_down", [VOTE]],
]);

/**
 * A plain count names no value; a number taken out of an event is one of its attributes, and the
 * key of an event metric is the type of the events it counts.
 */
function metricReads({ metric, aggregation, key, subkey }: AnalyticsSeries): FilterAttributeRead[] {
  const eventType = key && metric.startsWith("events.") ? [EVENT_TYPE_ATTRIBUTE] : [];
  if (metric === "events.event_score") {
    const scores = subkey ? [subkey, `event.metrics.${subkey}`] : [SCORE];
    return readsOf(metric, [...scores, ...eventType]);
  }
  const counted = aggregation === "cardinality" ? [] : (COUNTED_ATTRIBUTES.get(metric) ?? []);
  return readsOf(metric, [...counted, ...eventType]);
}

/** Every attribute the chart is grouped, filtered or measured by. */
export function chartAttributeReads({
  groupBy,
  filters,
  series = [],
  excludeOrigins = [],
}: ChartRequest): FilterAttributeRead[] {
  // Every chart may leave out Langy's own traces: `withFixedOrigins` keeps that from telling them.
  const excluded = excludeOrigins.some((origin) => origin !== LANGY_TRACE_ORIGIN) ? [ORIGIN] : [];
  const grouped = groupBy
    ? readsOf(groupBy, GROUP_ATTRIBUTES.get(groupBy) ?? filterFieldAttributes({ field: groupBy }))
    : [];
  return [
    ...grouped,
    ...readsOf("excludeOrigins", excluded),
    ...filterAttributeReads(filters),
    ...series.flatMap((one) => [...filterAttributeReads(one.filters), ...metricReads(one)]),
  ];
}

/** The fields among these reads that read an attribute restricted from the reader. */
export function findRestrictedFields({
  reads,
  hiddenAttributes,
}: {
  reads: readonly FilterAttributeRead[];
  hiddenAttributes: readonly string[];
}): string[] {
  if (hiddenAttributes.length === 0) return [];
  const isHidden = ({ attribute, value }: FilterAttributeRead) =>
    isAttributeOrSourceHidden({ attributes: [attribute], hiddenAttributes }) ||
    (value !== undefined && isNestedValueHidden({ key: attribute, value, hiddenAttributes }));
  return [...new Set(reads.filter(isHidden).map(({ field }) => field))];
}

/**
 * The chart without Langy's own traces for a reader the origin is restricted from, asked for or
 * not: its numbers with and without them would tell how many traces have that origin.
 */
export function withFixedOrigins<T extends { excludeOrigins?: string[] | undefined }>({
  input,
  hiddenAttributes,
}: {
  input: T;
  hiddenAttributes: readonly string[];
}): T {
  if (!isAttributeOrSourceHidden({ attributes: [ORIGIN], hiddenAttributes })) return input;
  return { ...input, excludeOrigins: [LANGY_TRACE_ORIGIN] };
}

/** Refuses restricted fields: by a rule, or for now while the rules cannot be read. */
export function refuseRestrictedFields({
  fields,
  protections,
}: {
  fields: readonly string[];
  protections: Pick<LangWatchQLProtections, "isContentPolicyUnreadable">;
}): never {
  if (protections.isContentPolicyUnreadable) throw new DataPrivacyRulesUnavailableError();
  throw new AnalyticsRestrictedAttributeError({ fields: [...fields] });
}

/** Refuses a chart whose reads need an attribute restricted from the reader. */
export function refuseRestrictedReads({
  reads,
  protections,
}: {
  reads: readonly FilterAttributeRead[];
  protections: Pick<LangWatchQLProtections, "hiddenAttributes" | "isContentPolicyUnreadable">;
}): void {
  const { hiddenAttributes = [] } = protections;
  const fields = findRestrictedFields({ reads, hiddenAttributes });
  if (fields.length > 0) refuseRestrictedFields({ fields, protections });
}

/**
 * Whether the reader may see the documents traces retrieved: they are the text of a tool's answer
 * and a part of the prompt, so the rules on captured input, output and tools hide them too.
 */
export function canReadDocuments({
  canSeeCapturedInput,
  canSeeCapturedOutput,
  contentCategories,
  hiddenAttributes = [],
}: LangWatchQLProtections): boolean {
  if (!canSeeCapturedInput || !canSeeCapturedOutput) return false;
  if (contentCategories?.tools?.canSee === false) return false;
  return !isAttributeHidden({ key: "langwatch.rag.contexts", hiddenAttributes });
}

/** What a feedback event's type reads as under a rule on it; the field is always a text. */
const HIDDEN_EVENT_TYPE = "[REDACTED]";

/** A feedback event without the type, details and scores restricted from the reader. */
export function visibleFeedbackEvent({
  event,
  hiddenAttributes,
}: {
  event: AnalyticsFeedbackEvent;
  hiddenAttributes: readonly string[];
}): AnalyticsFeedbackEvent {
  const isVisible = ({
    records,
    key,
    value,
  }: {
    records: readonly string[];
    key: string;
    value: string;
  }) =>
    [key, ...records.map((record) => `${record}${key}`)].every(
      (name) =>
        !isAttributeHidden({ key: name, hiddenAttributes }) &&
        !isNestedValueHidden({ key: name, value, hiddenAttributes }),
    );
  const isTypeHidden = isAttributeHidden({ key: EVENT_TYPE_ATTRIBUTE, hiddenAttributes });
  return {
    ...event,
    ...(isTypeHidden && { event_type: HIDDEN_EVENT_TYPE }),
    ...(event.metrics && {
      metrics: event.metrics.filter(({ key, value }) =>
        isVisible({ records: ["event.metrics.", "metrics."], key, value: String(value) }),
      ),
    }),
    ...(event.event_details && {
      event_details: event.event_details.filter(({ key, value }) =>
        isVisible({ records: ["event.details."], key, value: String(value) }),
      ),
    }),
  };
}
