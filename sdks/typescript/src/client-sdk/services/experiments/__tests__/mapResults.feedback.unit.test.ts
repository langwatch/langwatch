/**
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { describe, expect, it } from "vitest";

import type {
  ExperimentResultFeedback,
  ExperimentRunResultsResponse,
} from "../experiments-api.service";
import { mapRunResultsToRows } from "../mapResults";

const verdict = (overrides: Partial<ExperimentResultFeedback>): ExperimentResultFeedback => ({
  id: "feedback_1",
  rowIndex: 0,
  targetId: "target_a",
  traceId: "trace_0",
  verdict: "up",
  comment: null,
  author: { id: "user_1", name: "Ana" },
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const response = (feedback?: ExperimentResultFeedback[]): ExperimentRunResultsResponse => ({
  experimentId: "exp_1",
  runId: "run_1",
  projectId: "proj_1",
  dataset: [
    { index: 0, targetId: "target_a", entry: {}, predicted: { output: "a" }, traceId: "trace_0" },
    { index: 0, targetId: "target_b", entry: {}, predicted: { output: "b" }, traceId: "trace_1" },
    { index: 1, targetId: "target_a", entry: {}, predicted: { output: "c" }, traceId: null },
  ],
  evaluations: [],
  timestamps: { createdAt: 0, updatedAt: 0 },
  ...(feedback ? { feedback } : {}),
});

describe("mapRunResultsToRows with feedback", () => {
  /** @scenario "The TypeScript SDK puts each verdict on its result row" */
  it("joins a traced verdict by target and trace, and an untraced one by target and row", () => {
    const traced = verdict({ id: "f1", comment: "Good" });
    const untraced = verdict({ id: "f2", rowIndex: 1, traceId: null, verdict: "down" });

    const rows = mapRunResultsToRows(response([traced, untraced]));

    expect(rows.map((row) => row.feedback.map((f) => f.id))).toEqual([["f1"], [], ["f2"]]);
  });

  /** @scenario "The TypeScript SDK puts each verdict on its result row" */
  it("gives every row an empty list when the server sends no feedback", () => {
    const rows = mapRunResultsToRows(response());

    expect(rows.every((row) => row.feedback.length === 0)).toBe(true);
  });
});
