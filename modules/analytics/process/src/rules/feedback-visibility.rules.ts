/**
 * Feedback as its reader may see it, under the content and attribute rules a trace's events follow.
 * @see modules/analytics/specs/analytics-timeseries.feature
 */
import type { AnalyticsFeedbackEvent, LangWatchQLProtections } from "@langwatch/analytics-contract";

import { isAttributeHidden, isNestedValueHidden } from "./lwql-hidden-attributes.rules.ts";

export type FeedbackProtections = Pick<
  LangWatchQLProtections,
  "canSeeCapturedInput" | "contentCategories" | "hiddenAttributes"
>;

type Metric = NonNullable<AnalyticsFeedbackEvent["metrics"]>[number];

const TYPE_ATTRIBUTE = "event.type";
const HIDDEN = "[REDACTED]";

/** The names a listed score may be stored under: it is listed without its record's name. */
const metricNames = (key: string): string[] => [key, `metrics.${key}`, `event.metrics.${key}`];

/** The names a rule may know a listed detail by: a span event can leave its record's name out. */
const detailNames = (key: string): string[] =>
  key.startsWith("event.") ? [key] : [key, `event.details.${key}`];

/** The one number that is a person's own vote; any other may be taken from a tool call. */
const isVote = ({ key, value }: Metric): boolean => key === "vote" && [-1, 0, 1].includes(value);

/** What is left of the listed entries once the restricted ones are out. */
function withoutRestricted<T extends { key: string; value: string | number }>({
  entries,
  namesOf,
  hiddenAttributes,
}: {
  entries: readonly T[];
  namesOf: (key: string) => string[];
  hiddenAttributes: readonly string[];
}): T[] {
  return entries.filter(({ key, value }) =>
    namesOf(key).every(
      (name) =>
        !isAttributeHidden({ key: name, hiddenAttributes }) &&
        !isNestedValueHidden({ key: name, value: String(value), hiddenAttributes }),
    ),
  );
}

export function feedbackVisibleTo({
  event,
  protections,
}: {
  event: AnalyticsFeedbackEvent;
  protections: FeedbackProtections;
}): AnalyticsFeedbackEvent {
  const { canSeeCapturedInput, contentCategories, hiddenAttributes = [] } = protections;
  const hidesTools = contentCategories?.tools?.canSee === false;
  const hidesText = canSeeCapturedInput !== true || hidesTools;
  const { metrics = [], event_details: details = [] } = event;
  const shownMetrics = hidesTools ? metrics.filter(isVote) : metrics;
  const shownDetails = withoutRestricted({
    entries: details,
    namesOf: detailNames,
    hiddenAttributes,
  });
  const isTypeHidden = isAttributeHidden({ key: TYPE_ATTRIBUTE, hiddenAttributes });

  return {
    ...event,
    ...(isTypeHidden && { event_type: HIDDEN }),
    metrics: withoutRestricted({
      entries: shownMetrics,
      namesOf: metricNames,
      hiddenAttributes,
    }),
    event_details: hidesText
      ? shownDetails.map(({ key }) => ({ key, value: HIDDEN }))
      : shownDetails,
  };
}
