/**
 * The hierarchy over Ward linkage: which clusters become topics, and which items a topic holds.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import { describe, expect, it } from "vitest";

import {
  nameMatchOf,
  nearestTopicOf,
  rebasedTopicsOf,
  topicHierarchyOf,
  type ClusterItem,
} from "../topic-hierarchy.rules.ts";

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

describe("nameMatchOf()", () => {
  const axis = (at: number) => itemAt({ text: `axis ${at}`, at: { [at]: 1 } }).vector;

  it("matches the nearest name when the next name sits clearly farther", () => {
    const vector = itemAt({ text: "billing", at: { 0: 1, 1: 0.2 } }).vector;

    expect(nameMatchOf({ vector, names: [axis(1), axis(0)] })).toEqual({
      kind: "nearest",
      index: 1,
    });
  });

  it("matches no name when two names sit about as near", () => {
    const vector = itemAt({ text: "both", at: { 0: 1, 1: 0.95 } }).vector;

    expect(nameMatchOf({ vector, names: [axis(0), axis(1)] })).toEqual({ kind: "none" });
  });

  it("compares with the next name's real distance, even past orthogonal", () => {
    const vector = itemAt({ text: "billing", at: { 0: 1 } }).vector;
    const far = itemAt({ text: "far", at: { 0: 0.1, 1: 1 } }).vector;
    const opposite = itemAt({ text: "opposite", at: { 0: -1 } }).vector;

    expect(nameMatchOf({ vector, names: [far, opposite] })).toEqual({ kind: "nearest", index: 0 });
  });

  it("matches no name when there is none", () => {
    expect(nameMatchOf({ vector: axis(0), names: [] })).toEqual({ kind: "none" });
  });
});

describe("rebasedTopicsOf()", () => {
  /** @scenario "A changed embeddings model keeps the topic names" */
  it("gives a name with 5 matching texts their centroid, and one without its name vector", () => {
    const billing = group({ prefix: "billing", count: 6, at: () => ({ 0: 1 }) });
    const names = [
      {
        name: "Billing",
        vector: itemAt({ text: "Billing", at: { 0: 1, 2: 0.3 } }).vector,
        p95: 0.4,
      },
      { name: "Shipping", vector: itemAt({ text: "Shipping", at: { 1: 1 } }).vector, p95: 0.3 },
    ];

    const [rebasedBilling, rebasedShipping] = rebasedTopicsOf({ items: billing, names });

    expect(rebasedBilling!.name).toBe("Billing");
    expect(rebasedBilling!.p95).toBeLessThan(0.01);
    expect(rebasedBilling!.centroid[2]).toBe(0);
    expect(rebasedShipping).toEqual({ name: "Shipping", centroid: names[1]!.vector, p95: 0.3 });
  });

  it("lets names that are the same name share their matching texts", () => {
    const billing = group({ prefix: "billing", count: 6, at: () => ({ 0: 1 }) });
    const vector = itemAt({ text: "Billing", at: { 0: 1, 2: 0.3 } }).vector;
    const names = [
      { name: "Billing", vector, p95: 0.4 },
      { name: "billing ", vector, p95: 0.5 },
      { name: "Shipping", vector: itemAt({ text: "Shipping", at: { 1: 1 } }).vector, p95: 0.3 },
    ];

    const [first, second] = rebasedTopicsOf({ items: billing, names });

    expect(first!.p95).toBeLessThan(0.01);
    expect(second!.name).toBe("billing ");
    expect(second!.centroid).toEqual(first!.centroid);
  });
});
