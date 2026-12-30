/**
 * langevals' topic hierarchy over Ward linkage: topics cut at distance 4, subtopics at 2, at least
 * 5 distinct texts each, a p95 ceiling, a topic needs a subtopic and holds its subtopics' items;
 * and the nearest-topic assignment within 1.1 times its p95. Pure. ADR-262 decisions 4 and 5.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import { TOPIC_WARD_MAX_ITEMS } from "@langwatch/topic-contract";

import { centroidAndP95, cosineDistance } from "./topic-vectors.rules.ts";
import { flatClustersByDistance, wardLinkage } from "./topic-ward-linkage.rules.ts";

export const TOPIC_CUT_DISTANCE = 4;
export const SUBTOPIC_CUT_DISTANCE = 2;
export const MINIMUM_DISTINCT_TEXTS_PER_TOPIC = 5;
export const MINIMUM_SUBTOPICS_PER_TOPIC = 1;
/** The p95 ceiling of a window with no stored topics. */
export const FIRST_WINDOW_P95_CEILING = 1;
/** A text joins its nearest topic when within this many times the topic's p95. */
export const ASSIGNMENT_P95_MARGIN = 1.1;
/** More texts than this that fit no stored topic become new topics. */
export const MINIMUM_UNASSIGNED_FOR_NEW_TOPICS = 100;
/** A new topic repeats a stored one when centroids sit within this many times the wider p95. */
export const REPEATED_TOPIC_P95_MARGIN = 1.5;
/** A text matches a topic name when it sits within this share of its distance to the next name. */
export const NAME_MATCH_RATIO = 0.8;

/** One text to group, with its embedding. */
export type ClusterItem = Readonly<{ index: number; text: string; vector: ArrayLike<number> }>;

/** A topic the hierarchy kept: its subtopics' items, its centroid and p95 over all of them. */
export type HierarchyTopic = Readonly<{
  subtopics: readonly (readonly ClusterItem[])[];
  items: readonly ClusterItem[];
  centroid: Float64Array;
  p95: number;
}>;

function distinctTexts(items: readonly ClusterItem[]): number {
  return new Set(items.map((item) => item.text)).size;
}

/** The flat clusters of `items` cut at `distance`, in scipy's ascending label order. */
function clustersOf(items: readonly ClusterItem[], distance: number): ClusterItem[][] {
  const labels = flatClustersByDistance(wardLinkage(items.map((item) => item.vector)), distance);
  const clusters = new Map<number, ClusterItem[]>();
  items.forEach((item, index) => {
    const label = labels[index]!;
    clusters.set(label, [...(clusters.get(label) ?? []), item]);
  });
  return [...clusters.entries()].toSorted(([a], [b]) => a - b).map(([, members]) => members);
}

/** Whether a cluster is kept: enough distinct texts, and a p95 not over the ceiling. */
function keeps(members: readonly ClusterItem[], ceiling: number): boolean {
  if (distinctTexts(members) < MINIMUM_DISTINCT_TEXTS_PER_TOPIC) return false;
  const { p95 } = centroidAndP95(members.map((item) => item.vector));
  return !(p95 > ceiling);
}

/** `build_hierarchy(items, 4, ceiling, with_subtopics=True)` and `build_response`'s survival. */
export function topicHierarchyOf({
  items,
  p95Ceiling,
}: {
  items: readonly ClusterItem[];
  p95Ceiling: number;
}): HierarchyTopic[] {
  if (items.length < 2) return [];
  return clustersOf(items, TOPIC_CUT_DISTANCE).flatMap((members) => {
    if (!keeps(members, p95Ceiling)) return [];
    const subtopics = clustersOf(members, SUBTOPIC_CUT_DISTANCE).filter((sub) =>
      keeps(sub, p95Ceiling),
    );
    if (subtopics.length < MINIMUM_SUBTOPICS_PER_TOPIC) return [];
    const kept = subtopics.flat();
    if (distinctTexts(kept) < MINIMUM_DISTINCT_TEXTS_PER_TOPIC) return [];
    const { centroid, p95 } = centroidAndP95(kept.map((item) => item.vector));
    return [{ subtopics, items: kept, centroid, p95 }];
  });
}

/** A topic one can assign to: its centroid and p95. */
export type AssignableTopic = Readonly<{ centroid: ArrayLike<number>; p95: number }>;

/** Where a text lands: the nearest topic's index, or none when no topic is close enough. */
export type NearestTopic = { kind: "nearest"; index: number } | { kind: "none" };

/** The nearest topic's index when within 1.1 times its p95; the first wins a tie. */
export function nearestTopicOf({
  vector,
  topics,
}: {
  vector: ArrayLike<number>;
  topics: readonly AssignableTopic[];
}): NearestTopic {
  let best = { index: -1, distance: Infinity };
  topics.forEach((topic, index) => {
    const distance = cosineDistance(vector, topic.centroid);
    if (best.index === -1 || distance < best.distance) best = { index, distance };
  });
  if (best.index === -1) return { kind: "none" };
  return best.distance <= topics[best.index]!.p95 * ASSIGNMENT_P95_MARGIN
    ? { kind: "nearest", index: best.index }
    : { kind: "none" };
}

/** The stored topic a new one repeats: the nearest within 1.5 times the wider of their p95s. */
export function repeatedTopicOf({
  topic,
  stored,
}: {
  topic: AssignableTopic;
  stored: readonly AssignableTopic[];
}): NearestTopic {
  let best: NearestTopic = { kind: "none" };
  let bestDistance = Infinity;
  stored.forEach((candidate, index) => {
    const distance = cosineDistance(topic.centroid, candidate.centroid);
    const reach = Math.max(topic.p95, candidate.p95) * REPEATED_TOPIC_P95_MARGIN;
    if (distance <= reach && distance < bestDistance) {
      best = { kind: "nearest", index };
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * The name a text matches: its nearest name vector, when the next nearest name sits clearly
 * farther (within 0.8 of its distance). With one name, the next is taken as orthogonal (1).
 */
export function nameMatchOf({
  vector,
  names,
}: {
  vector: ArrayLike<number>;
  names: readonly ArrayLike<number>[];
}): NearestTopic {
  if (names.length === 0) return { kind: "none" };
  const distances = names.map((name) => cosineDistance(vector, name));
  const nearest = distances.reduce(
    (best, distance, index) => (distance < distances[best]! ? index : best),
    0,
  );
  const others = distances.filter((_, index) => index !== nearest);
  const next = others.length > 0 ? Math.min(...others) : 1;
  return distances[nearest]! <= next * NAME_MATCH_RATIO
    ? { kind: "nearest", index: nearest }
    : { kind: "none" };
}

/** A kept topic re-embedded with a new model: its name, the name's vector and its old p95. */
export type RebasedName = Readonly<{ name: string; vector: ArrayLike<number>; p95: number }>;

/**
 * Kept topics moved to a new embeddings model: each name takes the window's texts that match it
 * and, with at least 5 distinct texts, their centroid and p95; otherwise its name vector and old
 * p95. Names that are the same name match as one, so they share their texts. ADR-262 decision 5.
 */
export function rebasedTopicsOf({
  items,
  names,
}: {
  items: readonly ClusterItem[];
  names: readonly RebasedName[];
}): { name: string; centroid: ArrayLike<number>; p95: number }[] {
  const groupOf = names.map((name) =>
    names.findIndex((candidate) => isSameTopicName(candidate.name, name.name)),
  );
  const leaders = [...new Set(groupOf)];
  const members = new Map(leaders.map((leader): [number, ClusterItem[]] => [leader, []]));
  const vectors = leaders.map((leader) => names[leader]!.vector);
  for (const item of items) {
    const match = nameMatchOf({ vector: item.vector, names: vectors });
    if (match.kind === "nearest") members.get(leaders[match.index]!)!.push(item);
  }
  return names.map((name, index) => {
    const own = members.get(groupOf[index]!)!;
    if (distinctTexts(own) < MINIMUM_DISTINCT_TEXTS_PER_TOPIC) {
      return { name: name.name, centroid: name.vector, p95: name.p95 };
    }
    const { centroid, p95 } = centroidAndP95(own.map((item) => item.vector));
    return { name: name.name, centroid, p95 };
  });
}

/** Whether two topic names are the same name, ignoring case and spacing. */
export function isSameTopicName(left: string, right: string): boolean {
  const normal = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
  return normal(left) === normal(right);
}

/** The ceiling new topics are clustered under: the stored topics' mean p95. */
export function meanP95Of(topics: readonly AssignableTopic[]): number {
  return topics.reduce((sum, topic) => sum + topic.p95, 0) / topics.length;
}

/** `limit` indexes spread evenly across `count` items, all of them when there are fewer. */
export function evenSpreadOf({ count, limit }: { count: number; limit: number }): number[] {
  if (count <= limit) return Array.from({ length: count }, (_, index) => index);
  return Array.from({ length: limit }, (_, index) => Math.floor((index * count) / limit));
}

/** Ward members get their topic; every other item the nearest topic within 1.1 times its p95. */
export function assignmentsOf(input: {
  items: readonly ClusterItem[];
  found: readonly HierarchyTopic[];
  names: readonly string[];
}): (string | null)[] {
  const byItem = new Map<number, string>();
  input.found.forEach((topic, index) => {
    for (const item of topic.items) byItem.set(item.index, input.names[index]!);
  });
  const spread = new Set(
    evenSpreadOf({ count: input.items.length, limit: TOPIC_WARD_MAX_ITEMS }).map(
      (position) => input.items[position]!.index,
    ),
  );
  return input.items.map((item) => {
    const member = byItem.get(item.index);
    if (member !== undefined) return member;
    if (spread.has(item.index)) return null;
    const nearest = nearestTopicOf({ vector: item.vector, topics: input.found });
    return nearest.kind === "nearest" ? input.names[nearest.index]! : null;
  });
}
