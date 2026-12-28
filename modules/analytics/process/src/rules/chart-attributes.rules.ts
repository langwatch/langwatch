/**
 * Which attributes a chart is grouped, filtered or measured by, so it answers nothing by an
 * attribute a data-privacy rule restricts from the reader.
 * @see specs/lwql/restricted-attributes.feature
 */
import type { AnalyticsFeedbackEvent, AnalyticsSeries } from "@langwatch/analytics-contract";
import {
  type FilterAttributeRead,
  filterAttributeReads,
  filterFieldAttributes,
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
}>;

const VOTE = "event.metrics.vote";
const SCORE = "event.metrics.score";

/** Groupings that are not named as the filter on the same attribute is. */
const GROUP_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map([
  ["metadata.model", ["metadata.model"]],
  ["metadata.span_type", ["langwatch.span.type"]],
  ["sentiment.thumbs_up_down", [VOTE]],
]);

const readsOf = (field: string, attributes: readonly string[]): FilterAttributeRead[] =>
  attributes.map((attribute) => ({ field, attribute }));

/** A plain count names no value; a number taken out of an event is one of its attributes. */
function metricReads({ metric, aggregation, subkey }: AnalyticsSeries): FilterAttributeRead[] {
  if (metric === "events.event_score") {
    return readsOf(metric, subkey ? [subkey, `event.metrics.${subkey}`] : [SCORE]);
  }
  if (metric === "sentiment.thumbs_up_down" && aggregation !== "cardinality") {
    return readsOf(metric, [VOTE]);
  }
  return [];
}

/** Every attribute the chart is grouped, filtered or measured by. */
export function chartAttributeReads({
  groupBy,
  filters,
  series = [],
}: ChartRequest): FilterAttributeRead[] {
  const grouped = groupBy
    ? readsOf(groupBy, GROUP_ATTRIBUTES.get(groupBy) ?? filterFieldAttributes({ field: groupBy }))
    : [];
  return [
    ...grouped,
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

/** A feedback event without the details and scores restricted from the reader. */
export function visibleFeedbackEvent({
  event,
  hiddenAttributes,
}: {
  event: AnalyticsFeedbackEvent;
  hiddenAttributes: readonly string[];
}): AnalyticsFeedbackEvent {
  const isVisible = ({ record, key, value }: { record: string; key: string; value: string }) =>
    [key, `${record}${key}`].every(
      (name) =>
        !isAttributeHidden({ key: name, hiddenAttributes }) &&
        !isNestedValueHidden({ key: name, value, hiddenAttributes }),
    );
  return {
    ...event,
    ...(event.metrics && {
      metrics: event.metrics.filter(({ key, value }) =>
        isVisible({ record: "event.metrics.", key, value: String(value) }),
      ),
    }),
    ...(event.event_details && {
      event_details: event.event_details.filter(({ key, value }) =>
        isVisible({ record: "event.details.", key, value: String(value) }),
      ),
    }),
  };
}
