/**
 * @see specs/experiment-result-feedback.feature
 */
import { describe, expect, it } from "vitest";

import {
  matchFeedback,
  getResultKey,
  hasOutput,
  type StoredResultCell,
} from "../experiment-result-feedback-key.rules.ts";

const cell = (overrides: Partial<StoredResultCell> = {}): StoredResultCell => ({
  rowIndex: 0,
  targetId: "target_a",
  traceId: null,
  entry: { question: "Hi", nested: { b: 1, a: [2, { y: 1, x: 2 }] } },
  predicted: { output: "Hello", extra: { z: 1, a: "é" } },
  ...overrides,
});

describe("getResultKey", () => {
  /** @scenario "The same output reads as the same key whatever order its fields were stored in" */
  it("ignores the order of keys at every depth", () => {
    const reordered = cell({
      entry: { nested: { a: [2, { x: 2, y: 1 }], b: 1 }, question: "Hi" },
      predicted: { extra: { a: "é", z: 1 }, output: "Hello" },
    });

    expect(getResultKey(reordered)).toBe(getResultKey(cell()));
    expect(getResultKey(cell())).toMatch(/^v1:[0-9a-f]{64}$/);
  });

  /** @scenario "A traced cell is named by its trace and a traceless one by its dataset entry" */
  it("reads the entry only when there is no trace", () => {
    const otherEntry = { entry: { question: "Another" } };

    expect(getResultKey(cell({ ...otherEntry, traceId: "trace_1" }))).toBe(
      getResultKey(cell({ traceId: "trace_1" })),
    );
    expect(getResultKey(cell(otherEntry))).not.toBe(getResultKey(cell()));
    expect(getResultKey(cell({ traceId: "trace_2" }))).not.toBe(
      getResultKey(cell({ traceId: "trace_1" })),
    );
  });

  /** @scenario "The same text on another row, another target or another input is another output" */
  it("differs for another row, target or entry", () => {
    const base = getResultKey(cell());

    expect(getResultKey(cell({ rowIndex: 1 }))).not.toBe(base);
    expect(getResultKey(cell({ targetId: "target_b" }))).not.toBe(base);
    expect(getResultKey(cell({ entry: { question: "Else" } }))).not.toBe(base);
  });

  /** @scenario "A cell with no output has no key" */
  it("has no key without a prediction", () => {
    expect(hasOutput(cell({ predicted: null }))).toBe(false);
    expect(hasOutput(cell({ predicted: {} }))).toBe(false);
    expect(() => getResultKey(cell({ predicted: null }))).toThrow("no output");
  });

  /** @scenario "A changed output under one trace is another output" */
  it("differs when the output changed under one trace", () => {
    const first = cell({ traceId: "trace_1", predicted: { output: "one" } });
    const second = cell({ traceId: "trace_1", predicted: { output: "two" } });

    expect(getResultKey(first)).not.toBe(getResultKey(second));
  });

  /** @scenario "An empty trace id counts as no trace" */
  it("treats an empty trace id as no trace", () => {
    expect(getResultKey(cell({ traceId: "" }))).toBe(getResultKey(cell({ traceId: null })));
  });
});

describe("matchFeedback", () => {
  const feedbackOf = (stored: StoredResultCell) => ({
    resultKey: getResultKey(stored),
    rowIndex: stored.rowIndex,
    targetId: stored.targetId,
    traceId: stored.traceId ? stored.traceId : null,
  });

  it("finds a traced cell by trace even at another row", () => {
    const rated = cell({ traceId: "trace_1" });

    expect(
      matchFeedback({ feedback: feedbackOf(rated), cells: [cell({ traceId: "trace_1" })] }).kind,
    ).toBe("match");
  });

  it("reports an absent cell and a superseded one apart", () => {
    const rated = cell({ traceId: "trace_1" });
    const replaced = cell({ traceId: "trace_1", predicted: { output: "new" } });

    expect(matchFeedback({ feedback: feedbackOf(rated), cells: [] }).kind).toBe("absent");
    expect(matchFeedback({ feedback: feedbackOf(rated), cells: [replaced] }).kind).toBe(
      "superseded",
    );
  });
});
