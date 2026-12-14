/**
 * @vitest-environment node
 * The dependency graph of a project's online evaluations: loops, chain length, chain place.
 */
import { describe, expect, it } from "vitest";

import {
  monitorChainPlace,
  monitorDependencyGraphOf,
  monitorDependencyCheck,
  runsAfterMonitor,
} from "../monitor-dependency.ts";

const graphOf = (edges: Record<string, string[]>) =>
  monitorDependencyGraphOf(
    Object.entries(edges).map(([id, dependsOn]) => ({ id, matchPlan: { runsAfter: dependsOn } })),
  );

describe("the online evaluation dependency graph", () => {
  describe("when an evaluation would run after itself", () => {
    it("names the loop directly", () => {
      expect(
        monitorDependencyCheck({ graph: graphOf({ a: [] }), monitorId: "a", dependsOn: ["a"] }),
      ).toEqual({ kind: "cycle", through: "a" });
    });

    it("names the evaluation that closes a loop through others", () => {
      const graph = graphOf({ a: [], b: ["a"], c: ["b"] });

      expect(monitorDependencyCheck({ graph, monitorId: "a", dependsOn: ["c"] })).toEqual({
        kind: "cycle",
        through: "c",
      });
    });
  });

  describe("when a chain grows", () => {
    it("lets a chain of three be saved", () => {
      const graph = graphOf({ a: [], b: ["a"] });

      expect(monitorDependencyCheck({ graph, monitorId: "c", dependsOn: ["b"] })).toEqual({
        kind: "savable",
      });
    });

    it("refuses a fourth evaluation at the end", () => {
      const graph = graphOf({ a: [], b: ["a"], c: ["b"] });

      expect(monitorDependencyCheck({ graph, monitorId: "d", dependsOn: ["c"] })).toEqual({
        kind: "too_deep",
        length: 4,
      });
    });

    it("refuses a new first evaluation in front of a chain of three", () => {
      const graph = graphOf({ a: [], b: ["a"], c: ["b"] });

      expect(monitorDependencyCheck({ graph, monitorId: "a", dependsOn: ["z"] })).toEqual({
        kind: "too_deep",
        length: 4,
      });
    });

    it("refuses a chain that reaches an older loop", () => {
      const graph = graphOf({ a: ["b"], b: ["a"] });

      expect(monitorDependencyCheck({ graph, monitorId: "c", dependsOn: ["a"] })).toMatchObject({
        kind: "too_deep",
      });
    });
  });

  describe("when a place in a chain is asked for", () => {
    it("counts the evaluations a chain holds up to and with it", () => {
      const graph = graphOf({ a: [], b: ["a"], c: ["b", "a"] });

      expect(monitorChainPlace({ graph, monitorId: "a" })).toBe(1);
      expect(monitorChainPlace({ graph, monitorId: "c" })).toBe(3);
      expect(monitorChainPlace({ graph, monitorId: "sdk-check" })).toBe(1);
    });

    it("has no end inside a loop", () => {
      expect(monitorChainPlace({ graph: graphOf({ a: ["b"], b: ["a"] }), monitorId: "a" })).toBe(
        Number.POSITIVE_INFINITY,
      );
    });
  });

  describe("when the editor asks which evaluation would loop", () => {
    it("finds the ones that already run after this one", () => {
      const graph = graphOf({ a: [], b: ["a"], c: ["b"], d: [] });

      expect(runsAfterMonitor({ graph, monitorId: "a", upstreamId: "c" })).toBe(true);
      expect(runsAfterMonitor({ graph, monitorId: "a", upstreamId: "a" })).toBe(true);
      expect(runsAfterMonitor({ graph, monitorId: "a", upstreamId: "d" })).toBe(false);
    });
  });
});
