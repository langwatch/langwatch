/**
 * The Results tab's topics of a topic clustering evaluation: shares of the window's items and
 * the share another evaluation passed (ADR-262 §10).
 */
import {
  OTHER_TOPIC_LABEL,
  type OnlineEvaluationTopic,
  type OnlineEvaluationTopicOutcome,
} from "@langwatch/evaluation-contract";

type OnlineEvaluationTopicOverlap = Readonly<{ monitorId: string; sharedItems: number }>;
type TopicItemCounts = Readonly<{
  topic: string;
  items: number;
  conversations: number;
  judged: number;
  passed: number;
}>;

/** The evaluations sharing items, most shared first, then by name; unknown ids are left out. */
export function topicOutcomesOf({
  overlaps,
  names,
}: {
  overlaps: readonly OnlineEvaluationTopicOverlap[];
  names: ReadonlyMap<string, string>;
}): OnlineEvaluationTopicOutcome[] {
  return overlaps
    .flatMap(({ monitorId, sharedItems }) => {
      const name = names.get(monitorId);
      return name === undefined || sharedItems === 0 ? [] : [{ monitorId, name, sharedItems }];
    })
    .toSorted(
      (left, right) => right.sharedItems - left.sharedItems || left.name.localeCompare(right.name),
    );
}

/** The outcome the member picked when it shares items, else the one sharing the most. */
export function pickTopicOutcome({
  outcomes,
  picked,
}: {
  outcomes: readonly OnlineEvaluationTopicOutcome[];
  picked: string | undefined;
}): OnlineEvaluationTopicOutcome | null {
  return outcomes.find((outcome) => outcome.monitorId === picked) ?? outcomes[0] ?? null;
}

/** Each topic's share of every item, largest first and Other last, with its resolved share. */
export function topicsOf(counts: readonly TopicItemCounts[]): {
  totalItems: number;
  conversationItems: number;
  topics: OnlineEvaluationTopic[];
} {
  const totalItems = counts.reduce((sum, count) => sum + count.items, 0);
  const topics = counts
    .map((count): OnlineEvaluationTopic => ({
      name: count.topic,
      items: count.items,
      share: totalItems === 0 ? 0 : count.items / totalItems,
      resolved:
        count.judged === 0
          ? null
          : { share: count.passed / count.judged, passed: count.passed, judged: count.judged },
    }))
    .toSorted(
      (left, right) =>
        Number(left.name === OTHER_TOPIC_LABEL) - Number(right.name === OTHER_TOPIC_LABEL) ||
        right.items - left.items ||
        left.name.localeCompare(right.name),
    );
  const conversationItems = counts.reduce((sum, count) => sum + count.conversations, 0);
  return { totalItems, conversationItems, topics };
}
