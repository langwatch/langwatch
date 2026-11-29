import { uppercaseFirstLetter } from "@langwatch/design-system/string-casing";

/**
 * Display naming for the group-by bucket of a chart series. Once a chain
 * of `.replace()` calls on an already-composed sentence, untested and hard
 * to trace; now a pure function so the cases are stated once and tested.
 */

/**
 * `evaluations.evaluation_passed` names are query values, not display copy:
 * `unknown` covers three populations (score-only, still-processing, errored),
 * so it stays deliberately vague. Splitting it is a backend fix (#5080).
 */
const VERDICT_LABELS: Record<string, string> = {
  passed: "Evaluation Passed",
  failed: "Evaluation Failed",
  unknown: "No verdict",
};

const GROUP_BY_WITH_VERDICT_LABELS = "evaluations.evaluation_passed";

/** Shown when a row carries no group value at all, rather than "undefined". */
export const MISSING_GROUP_KEY_LABEL = "unknown";

/** Group-bys whose keys are topic ids, named from the project's topics (#9416). */
const GROUP_BY_TOPIC_IDS = new Set(["topics.topics", "topics.subtopics"]);

/** The bucket of traces clustering has not put in a topic. */
export const NO_TOPIC_LABEL = "No topic yet";

/** Every topic and subtopic name by its id, from the topic counts read. */
export const topicNamesById = ({
  topicCounts,
  subtopicCounts,
}: {
  topicCounts: readonly { id: string; name: string }[];
  subtopicCounts: readonly { id: string; name: string }[];
}): ReadonlyMap<string, string> =>
  new Map([...topicCounts, ...subtopicCounts].map(({ id, name }) => [id, name]));

/** A topic bucket's name, or `undefined` when its name has not loaded. */
const topicBucketName = ({
  groupKey,
  groupKeyNames,
}: {
  groupKey: string;
  groupKeyNames: ReadonlyMap<string, string> | undefined;
}): string | undefined => {
  // A topic id is never "unknown", so that key is the untopicked bucket too.
  if (groupKey === "" || groupKey === MISSING_GROUP_KEY_LABEL) return NO_TOPIC_LABEL;
  return groupKeyNames?.get(groupKey) || undefined;
};

/** The topic or subtopic name a bucket resolves to, or `undefined` for any other bucket. */
const resolvedTopicName = ({
  groupBy,
  groupKey,
  groupKeyNames,
}: Pick<SeriesGroupNameInput, "groupBy" | "groupKey" | "groupKeyNames">): string | undefined => {
  if (groupBy === undefined || groupKey === undefined || !GROUP_BY_TOPIC_IDS.has(groupBy)) {
    return undefined;
  }
  return topicBucketName({ groupKey, groupKeyNames });
};

export interface SeriesGroupNameInput {
  /** The group-by field, for example `evaluations.evaluation_passed`. */
  groupBy: string | undefined;
  /** The bucket value for this series. `undefined` means "not grouped". */
  groupKey: string | undefined;
  /** The group's registry label, for example `Evaluation Passed`. */
  groupLabel: string | undefined;
  hideGroupLabel: boolean;
  /** Display names by group key, for a group-by whose keys are ids (topics). */
  groupKeyNames?: ReadonlyMap<string, string> | undefined;
}

/**
 * The group fragment for a series, or `""` when not grouped. A single
 * series renders this as the whole series name; several render it
 * parenthesised after the series name.
 */
export const formatSeriesGroupName = ({
  groupBy,
  groupKey,
  groupLabel,
  hideGroupLabel,
  groupKeyNames,
}: SeriesGroupNameInput): string => {
  if (groupKey === undefined) return "";

  const topicName = resolvedTopicName({ groupBy, groupKey, groupKeyNames });
  if (topicName) return topicName;

  if (groupBy === GROUP_BY_WITH_VERDICT_LABELS) {
    // A row with no verdict at all belongs in the same bucket as one the
    // query labelled `unknown`, otherwise the generic path below rebuilds
    // exactly the "evaluation passed unknown" string this replaces.
    const verdict = VERDICT_LABELS[groupKey === "" ? "unknown" : groupKey];
    if (verdict) return verdict;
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
 * The whole name of a chart's only series. A resolved topic name is shown as clustering wrote
 * it, so it matches the Top Topics list; every other group name is normalised as before.
 */
export const formatSingleSeriesGroupName = (input: SeriesGroupNameInput): string =>
  resolvedTopicName(input) ?? formatSingleSeriesName(formatSeriesGroupName(input));
