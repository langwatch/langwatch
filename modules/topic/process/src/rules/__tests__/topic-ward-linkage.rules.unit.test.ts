import { TooFewItemsToLinkError } from "@langwatch/topic-contract";
import { describe, expect, it } from "vitest";

import { topicHierarchyOf } from "../topic-hierarchy.rules.ts";
import { centroidAndP95 } from "../topic-vectors.rules.ts";
import { flatClustersByDistance, wardLinkage } from "../topic-ward-linkage.rules.ts";
import fixtures from "./fixtures/ward-fixtures.json" with { type: "json" };

type Dataset = (typeof fixtures.datasets)[number];

/** The dataset's vectors as scipy read them: float32, little-endian. */
function vectorsOf(dataset: Dataset): Float32Array[] {
  const bytes = Buffer.from(dataset.vectors, "base64");
  const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return Array.from({ length: dataset.n }, (_, i) =>
    all.slice(i * dataset.dim, (i + 1) * dataset.dim),
  );
}

describe("Ward linkage against scipy", () => {
  describe.each(fixtures.datasets.map((dataset) => [dataset.name, dataset] as const))(
    "given the %s dataset",
    (_name, dataset) => {
      const vectors = vectorsOf(dataset);
      const rows = wardLinkage(vectors);

      /** @scenario Ward linkage reproduces scipy's merge order, heights and cluster ids */
      it("merges the same clusters at the same heights", () => {
        expect(rows).toHaveLength(dataset.n - 1);
        rows.forEach((row, index) => {
          const [left, right, height, size] = dataset.linkage[index]!;
          expect([row[0], row[1], row[3]]).toEqual([left, right, size]);
          expect(Math.abs(row[2] - height!)).toBeLessThanOrEqual(1e-12 * Math.max(1, height!));
        });
      });

      /** @scenario Flat clusters at distance 4 and 2 match scipy's labels */
      it("cuts flat clusters to scipy's labels", () => {
        for (const [cutoff, labels] of Object.entries(dataset.labels)) {
          expect(Array.from(flatClustersByDistance(rows, Number(cutoff)))).toEqual(labels);
        }
      });

      /** @scenario Centroids, cosine distances and the 95th percentile match numpy */
      it("computes each cluster's centroid and p95 as numpy does", () => {
        for (const cluster of dataset.clusters) {
          const { centroid, p95 } = centroidAndP95(cluster.members.map((i) => vectors[i]!));
          Array.from(centroid).forEach((value, d) => {
            expect(Math.abs(value - cluster.centroid[d]!)).toBeLessThanOrEqual(1e-12);
          });
          expect(Math.abs(p95 - cluster.p95)).toBeLessThanOrEqual(1e-12);
        }
      });

      it("builds langevals' hierarchy with the same members", () => {
        const items = vectors.map((vector, index) => ({
          index,
          text: dataset.texts[index]!,
          vector,
        }));
        const topics = topicHierarchyOf({ items, p95Ceiling: 1 });
        const members = topics.map((topic) =>
          topic.subtopics.map((sub) => sub.map((item) => item.index)),
        );
        expect(members).toEqual(dataset.hierarchy);
      });
    },
  );

  /** @scenario Linking fewer than two items is refused */
  it("refuses to link a single item", () => {
    expect(() => wardLinkage([[1, 0]])).toThrow(TooFewItemsToLinkError);
    expect(() => wardLinkage([[1, 0]])).toThrow(
      expect.objectContaining({ code: "too_few_items_to_link", count: 1 }),
    );
  });
});
