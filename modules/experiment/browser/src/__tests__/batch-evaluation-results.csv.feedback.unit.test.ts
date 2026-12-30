/**
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { describe, expect, it } from "vitest";

import { type FeedbackEntry, indexFeedback } from "../model/result-feedback.ts";
import { buildCsvData } from "../ui/sections/batch-evaluation-results.csv.ts";
import type {
  BatchEvaluationData,
  BatchTargetOutput,
} from "../ui/sections/batch-evaluation-results.types.ts";

const output = (overrides: Partial<BatchTargetOutput>): BatchTargetOutput => ({
  targetId: "target-1",
  output: "Hello",
  cost: null,
  duration: null,
  error: null,
  traceId: null,
  evaluatorResults: [],
  hasOwnResult: true,
  ...overrides,
});

const data: BatchEvaluationData = {
  runId: "run-1",
  experimentId: "exp-1",
  projectId: "project-1",
  createdAt: 1705320000000,
  datasetColumns: [{ name: "question", hasImages: false }],
  targetColumns: [{ id: "target-1", name: "GPT", type: "prompt", outputFields: [] }],
  evaluatorIds: [],
  evaluatorNames: {},
  comparisonColumns: [],
  rows: [
    {
      index: 0,
      datasetEntry: { question: "Hi" },
      targets: { "target-1": output({ traceId: "trace-1" }) },
    },
    {
      index: 1,
      datasetEntry: { question: "Bye" },
      targets: { "target-1": output({ traceId: null }) },
    },
  ],
};

const entry = (overrides: Partial<FeedbackEntry>): FeedbackEntry => ({
  id: "feedback-1",
  rowIndex: 0,
  targetId: "target-1",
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

describe("the CSV export's rating block", () => {
  /** @scenario "The CSV export has a rating block per target after the other columns" */
  it("ends each row with its own output's counts and comments", () => {
    const feedback = indexFeedback({
      storedOnly: true,
      entries: [
        entry({ id: "a", verdict: "up", comment: "Spot on" }),
        entry({ id: "b", verdict: "down", author: { id: "user-2", name: "Ben" } }),
        entry({ id: "c", rowIndex: 1, traceId: null, verdict: "down", comment: "Rude" }),
      ],
    });

    const { headers, rows } = buildCsvData(data, { feedback });

    expect(headers.slice(-3)).toEqual(["gpt_thumbs_up", "gpt_thumbs_down", "gpt_feedback"]);
    expect(rows[0]?.slice(-3)).toEqual(["1", "1", "up (Ana): Spot on; down (Ben)"]);
    expect(rows[1]?.slice(-3)).toEqual(["0", "1", "down (Ana): Rude"]);
  });

  /** @scenario "The CSV export has a rating block per target after the other columns" */
  it("leaves the columns before it where they were", () => {
    const feedback = indexFeedback({ storedOnly: true, entries: [] });

    const without = buildCsvData(data);
    const withRatings = buildCsvData(data, { feedback });

    expect(withRatings.headers.slice(0, without.headers.length)).toEqual(without.headers);
    expect(withRatings.rows[0]?.slice(-3)).toEqual(["0", "0", ""]);
  });

  /** @scenario "A CSV export without the verdicts keeps the old columns" */
  it("has no rating columns when the verdicts were not read", () => {
    const { headers } = buildCsvData(data);

    expect(headers.some((header) => header.includes("thumbs"))).toBe(false);
  });
});
