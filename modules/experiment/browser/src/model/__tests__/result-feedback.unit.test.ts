import { describe, expect, it } from "vitest";

import {
  type FeedbackEntry,
  feedbackOfCell,
  indexFeedback,
  isRatableCell,
  ownFeedbackOf,
  summariseFeedback,
} from "../result-feedback.ts";

const entry = (overrides: Partial<FeedbackEntry>): FeedbackEntry => ({
  id: "fb-1",
  rowIndex: 0,
  targetId: "target-a",
  traceId: "trace-1",
  runId: "run-1",
  verdict: "up",
  comment: null,
  category: null,
  author: { id: "user-1", name: "Ana" },
  createdAt: 1,
  updatedAt: 1,
  isStoredInRun: true,
  isOwn: false,
  ...overrides,
});

describe("result feedback index", () => {
  it("finds a traced verdict by target and trace wherever its row sits now", () => {
    const index = indexFeedback({ entries: [entry({})], storedOnly: false });

    const found = feedbackOfCell({
      index,
      cell: { rowIndex: 7, targetId: "target-a", traceId: "trace-1" },
    });

    expect(found.map((item) => item.id)).toEqual(["fb-1"]);
  });

  /** @scenario Rows sharing one trace keep their own verdicts on the results page */
  it("keeps rows that share a trace apart when the run's own rows are shown", () => {
    const index = indexFeedback({ entries: [entry({ rowIndex: 0 })], storedOnly: true });
    const cellOf = (rowIndex: number) => ({ rowIndex, targetId: "target-a", traceId: "trace-1" });

    expect(feedbackOfCell({ index, cell: cellOf(0) })).toHaveLength(1);
    expect(feedbackOfCell({ index, cell: cellOf(1) })).toHaveLength(0);
  });

  it("finds an untraced verdict by target and row only", () => {
    const index = indexFeedback({
      entries: [entry({ traceId: null, rowIndex: 2 })],
      storedOnly: false,
    });

    const sameRow = feedbackOfCell({
      index,
      cell: { rowIndex: 2, targetId: "target-a", traceId: undefined },
    });
    const otherRow = feedbackOfCell({
      index,
      cell: { rowIndex: 3, targetId: "target-a", traceId: undefined },
    });

    expect(sameRow).toHaveLength(1);
    expect(otherRow).toHaveLength(0);
  });

  it("leaves out a verdict the run has not stored yet only when asked to", () => {
    const entries = [entry({ isStoredInRun: false })];
    const cell = { rowIndex: 0, targetId: "target-a", traceId: "trace-1" };

    const workbench = indexFeedback({ entries, storedOnly: false });
    const results = indexFeedback({ entries, storedOnly: true });

    expect(feedbackOfCell({ index: workbench, cell })).toHaveLength(1);
    expect(feedbackOfCell({ index: results, cell })).toHaveLength(0);
  });

  it("counts thumbs and comments for the marker and finds the reader's own verdict", () => {
    const entries = [
      entry({ id: "a", verdict: "up", isOwn: true }),
      entry({ id: "b", verdict: "down", comment: "Too curt" }),
      entry({ id: "c", verdict: "down" }),
    ];

    expect(summariseFeedback(entries)).toEqual({
      up: 1,
      down: 2,
      hasComment: true,
      categories: [],
    });
    expect(ownFeedbackOf(entries)?.id).toBe("a");
  });

  /** @scenario Colleagues' categories are read in the list of people */
  it("names each category once whatever its letter case, in the order of the entries", () => {
    const entries = [
      entry({ id: "a", category: "Wrong tone" }),
      entry({ id: "b", category: "too long" }),
      entry({ id: "c", category: "wrong tone" }),
      entry({ id: "d", category: null }),
    ];

    expect(summariseFeedback(entries).categories).toEqual(["Wrong tone", "too long"]);
  });

  /** @scenario A cell with no output, an error or a run in progress offers no thumbs */
  it("rates only a cell with an output, no error and not running", () => {
    const ok = { hasOutput: true, hasError: false, isRunning: false };

    expect(isRatableCell(ok)).toBe(true);
    expect(isRatableCell({ ...ok, hasOutput: false })).toBe(false);
    expect(isRatableCell({ ...ok, hasError: true })).toBe(false);
    expect(isRatableCell({ ...ok, isRunning: true })).toBe(false);
  });
});
