/**
 * The hierarchy over Ward linkage: which clusters become topics, and which items a topic holds.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import { describe, expect, it } from "vitest";

import { nearestTopicOf, topicHierarchyOf, type ClusterItem } from "../topic-hierarchy.rules.ts";

const DIMENSIONS = 12;
const CEILING = 0.05;

let nextIndex = 0;

/** A vector with the given coordinates, nudged on the last axis so no two items coincide. */
function itemAt({ text, at }: { text: string; at: Record<number, number> }): ClusterItem {
  const vector = new Float64Array(DIMENSIONS);
  for (const [axis, value] of Object.entries(at)) vector[Number(axis)] = value;
  const index = nextIndex++;
  vector[DIMENSIONS - 1] = 0.0001 * index;
  return { index, text, vector };
}

function group({
  prefix,
  count,
  at,
  texts = count,
}: {
  prefix: string;
  count: number;
  at: (position: number) => Record<number, number>;
  texts?: number;
}): ClusterItem[] {
  return Array.from({ length: count }, (_, position) =>
    itemAt({ text: `${prefix}${position % texts}`, at: at(position) }),
  );
}

const textsOf = (items: readonly ClusterItem[]) => items.map((item) => item.text).toSorted();

describe("topicHierarchyOf", () => {
  /** @scenario "A cluster with fewer than 5 distinct texts, a p95 over the ceiling or no subtopic is dropped" */
  it("keeps only the cluster with 5 distinct texts, a tight spread and a subtopic", () => {
    const kept = group({ prefix: "kept", count: 6, at: () => ({ 0: 10 }) });
    const fewTexts = group({ prefix: "few", count: 6, texts: 4, at: () => ({ 1: 10 }) });
    const wide = group({
      prefix: "wide",
      count: 6,
      at: (position) => {
        const angle = (position * Math.PI) / 15;
        return { 2: 0.1 * Math.cos(angle), 3: 0.1 * Math.sin(angle) };
      },
    });
    const split = group({
      prefix: "split",
      count: 6,
      at: (position) => ({ 4: 10, 5: position < 3 ? -0.75 : 0.75 }),
    });

    const topics = topicHierarchyOf({
      items: [...kept, ...fewTexts, ...wide, ...split],
      p95Ceiling: CEILING,
    });

    expect(topics.map((topic) => textsOf(topic.items))).toEqual([textsOf(kept)]);
    const dropped = [...fewTexts, ...wide, ...split];
    expect(dropped.map((item) => nearestTopicOf({ vector: item.vector, topics }).kind)).toEqual(
      dropped.map(() => "none"),
    );
  });

  /** @scenario "A topic's items are the items of its subtopics" */
  it("leaves out the items of a subtopic too small to keep", () => {
    const large = group({ prefix: "large", count: 6, at: () => ({ 6: 10 }) });
    const small = group({ prefix: "small", count: 3, at: () => ({ 6: 10, 7: 1.5 }) });

    const topics = topicHierarchyOf({ items: [...large, ...small], p95Ceiling: CEILING });

    expect(topics).toHaveLength(1);
    expect(topics[0]!.subtopics).toHaveLength(1);
    expect(textsOf(topics[0]!.items)).toEqual(textsOf(large));
  });
});
