import { uppercaseFirstLetter } from "@langwatch/design-system/string-casing";

/**
 * Display naming for the group-by bucket of a chart series. Once a chain
 * of `.replace()` calls on an already-composed sentence, untested and hard
 * to trace; now a pure function so the cases are stated once and tested.
 */

/**
 * `evaluations.evaluation_passed` names are query values, not display copy. Each result state
 * has its own bucket; `unknown` holds only processed results with no verdict (score-only).
 */
const VERDICT_LABELS: Record<string, string> = {
  passed: "Evaluation Passed",
  failed: "Evaluation Failed",
  unknown: "No verdict",
  error: "Errored",
  processing: "Processing",
  skipped: "Skipped",
};

const GROUP_BY_WITH_VERDICT_LABELS = "evaluations.evaluation_passed";

/** Results with no label (or an empty one) share the `unknown` bucket. */
const GROUP_BY_LABEL = "evaluations.evaluation_label";
export const NO_LABEL_LABEL = "No label";

/** The query buckets by topic id; the topic's stored name is the label, as in Top Topics. */
const GROUP_BY_TOPIC = "topics.topics";

/** The bucket of traces no topic was assigned to, the catalogue widgets' own words. */
export const NO_TOPIC_LABEL = "No topic";

/** Shown when a row carries no group value at all, rather than "undefined". */
export const MISSING_GROUP_KEY_LABEL = "unknown";

export interface SeriesGroupNameInput {
  /** The group-by field, for example `evaluations.evaluation_passed`. */
  groupBy: string | undefined;
  /** The bucket value for this series. `undefined` means "not grouped". */
  groupKey: string | undefined;
  /** The group's registry label, for example `Evaluation Passed`. */
  groupLabel: string | undefined;
  hideGroupLabel: boolean;
  /** Topic names by id, for the topic group-by; an id missing here keeps reading as the id. */
  topicNames?: ReadonlyMap<string, string> | undefined;
}

/** The stored topic name or "No topic" for a topic bucket; display copy, shown verbatim. */
const topicGroupName = ({
  groupBy,
  groupKey,
  topicNames,
}: SeriesGroupNameInput): string | undefined => {
  if (groupBy !== GROUP_BY_TOPIC || groupKey === undefined) return undefined;
  if (groupKey === "" || groupKey === "unknown") return NO_TOPIC_LABEL;
  return topicNames?.get(groupKey) || undefined;
};

/**
 * The group fragment for a series, or `""` when not grouped. A single
 * series renders this as the whole series name; several render it
 * parenthesised after the series name.
 */
export const formatSeriesGroupName = (input: SeriesGroupNameInput): string => {
  const { groupBy, groupKey, groupLabel, hideGroupLabel } = input;
  if (groupKey === undefined) return "";

  const topicName = topicGroupName(input);
  if (topicName) return topicName;

  if (groupBy === GROUP_BY_WITH_VERDICT_LABELS) {
    // A row with no verdict at all belongs in the same bucket as one the
    // query labelled `unknown`, otherwise the generic path below rebuilds
    // exactly the "evaluation passed unknown" string this replaces.
    const verdict = VERDICT_LABELS[groupKey === "" ? "unknown" : groupKey];
    if (verdict) return verdict;
  }
  if (groupBy === GROUP_BY_LABEL && (groupKey === "" || groupKey === "unknown")) {
    return NO_LABEL_LABEL;
  }

  // An empty group key still names a bucket, so it is labelled rather than
  // dropped. The label prefix is omitted when it is unknown, because
  // `undefined + " "` used to render the string "undefined " in front of it.
  const key = groupKey === "" ? MISSING_GROUP_KEY_LABEL : groupKey;
  const prefix = hideGroupLabel || !groupLabel ? "" : `${groupLabel.toLowerCase()} `;

  return `${prefix}${key}`;
};

/**
 * The series name for a chart carrying exactly one series, where the group
 * fragment is the whole name.
 */
export const formatSingleSeriesName = (groupName: string): string => {
  if (!groupName) return "";
  return uppercaseFirstLetter(groupName)
    .replace("Contains error", "Traces")
    .replace(/^Evaluation label /i, "")
    .replace(/^Thumbs up\/down /i, "");
};

/**
 * The legend name of a series: several series carry the group in brackets
 * after their own name; a single one is named by its group alone. A topic's
 * stored name is never reworded, so the chart reads as Top Topics does.
 */
export const formatSeriesName = ({
  seriesName,
  seriesCount,
  ...group
}: SeriesGroupNameInput & { seriesName: string; seriesCount: number }): string => {
  const groupName = formatSeriesGroupName(group);
  if (!groupName) return seriesName;
  if (seriesCount > 1) return `${seriesName} (${groupName})`;
  return topicGroupName(group) ?? formatSingleSeriesName(groupName);
};
