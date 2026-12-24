/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";

import { coveringIn, overlappingIn } from "../covering-ranges.rules.ts";

const RANGES = [
  { start: 8, end: 9 },
  { start: 0, end: 6 },
  { start: 2, end: 3 },
  { start: 5, end: 7 },
];

describe("overlappingIn", () => {
  it("gives every range that overlaps, in order, and leaves out those past either end", () => {
    const around = overlappingIn(RANGES);
    const overlapping = ({ start, end }: { start: number; end: number }) =>
      RANGES.filter((range) => range.start < end && range.end > start).toSorted(
        (a, b) => a.start - b.start,
      );
    for (let start = 0; start < 11; start += 1) {
      for (let end = start + 1; end < 11; end += 1) {
        const found = around({ start, end });
        const isOverlap = (range: { start: number; end: number }) =>
          range.start < end && range.end > start;
        expect(found.filter(isOverlap)).toEqual(overlapping({ start, end }));
      }
    }
    expect(around({ start: 9, end: 10 })).toEqual([]);
  });

  /** @scenario "Thousands of markers and names are checked in one sorted pass" */
  it("gives one range of thousands to a name that meets one", () => {
    const ranges = Array.from({ length: 10_000 }, (_, at) => ({
      start: at * 10,
      end: at * 10 + 5,
    }));

    expect(overlappingIn(ranges)({ start: 50_002, end: 50_008 })).toEqual([
      { start: 50_000, end: 50_005 },
    ]);
  });
});

describe("coveringIn", () => {
  it("answers as a scan of every range does, overlapping and unsorted ones included", () => {
    const isCovered = coveringIn(RANGES);
    for (let start = 0; start < 11; start += 1) {
      for (let end = start; end < 11; end += 1) {
        const expected = RANGES.some((range) => range.start <= start && range.end >= end);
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
