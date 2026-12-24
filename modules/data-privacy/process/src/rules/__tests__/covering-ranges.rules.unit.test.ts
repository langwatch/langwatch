/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";

import { coveringIn } from "../covering-ranges.rules.ts";

describe("coveringIn", () => {
  it("answers as a scan of every range does, overlapping and unsorted ones included", () => {
    const ranges = [
      { start: 8, end: 9 },
      { start: 0, end: 6 },
      { start: 2, end: 3 },
      { start: 5, end: 7 },
    ];
    const isCovered = coveringIn(ranges);
    for (let start = 0; start < 11; start += 1) {
      for (let end = start; end < 11; end += 1) {
        const expected = ranges.some((range) => range.start <= start && range.end >= end);
        expect(isCovered({ start, end })).toBe(expected);
      }
    }
    expect(coveringIn([])({ start: 0, end: 0 })).toBe(false);
  });

  /** @scenario "Thousands of markers and names are checked in one sorted pass" */
  it("reads the ranges a few times per question, however many there are", () => {
    let reads = 0;
    const ranges = Array.from({ length: 10_000 }, (_, index) => ({
      get start() {
        reads += 1;
        return index * 10;
      },
      end: index * 10 + 5,
    }));
    const isCovered = coveringIn(ranges);
    reads = 0;
    const covered = Array.from({ length: 10_000 }, (_, index) =>
      isCovered({ start: index * 10 + 1, end: index * 10 + 4 }),
    );

    expect(covered.every(Boolean)).toBe(true);
    expect(reads).toBeLessThan(10_000 * 20);
  });
});
