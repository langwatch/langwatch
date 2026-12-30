/**
 * An evaluator's verdict, score, label or status is about that evaluator's
 * run: `evaluator:X AND evaluatorVerdict:fail` asks "did X fail".
 * @see https://github.com/langwatch/tasks/issues/918
 */
import type {
  InMemoryTrace,
  TraceQueryEvaluationRun,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  traceQueryEvaluation,
  traceQueryTranslation,
} from "../../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";

function makeEval(over: Partial<TraceQueryEvaluationRun>): TraceQueryEvaluationRun {
  return {
    evaluatorId: "ev1",
    evaluatorName: null,
    status: "processed",
    passed: null,
    score: null,
    label: null,
    ...over,
  };
}

function traceWith(evaluations: TraceQueryEvaluationRun[]): InMemoryTrace {
  return {
    summary: { traceId: "trace-1", attributes: {} } as TraceSummaryData,
    evaluations,
  };
}

/** X passed with a high score; Y failed with a low score and a label. */
const xPassedYFailed = traceWith([
  makeEval({
    evaluatorId: "X",
    passed: true,
    score: 0.9,
  }),
  makeEval({
    evaluatorId: "Y",
    passed: false,
    score: 0.1,
    label: "toxic",
  }),
]);

/** X failed with a low score. */
const xFailed = traceWith([
  makeEval({
    evaluatorId: "X",
    passed: false,
    score: 0.1,
  }),
]);

describe("an evaluator paired with its own result", () => {
  describe("when another evaluator holds the result asked for", () => {
    it.each([
      "evaluator:X AND evaluatorVerdict:fail",
      "(evaluator:X AND evaluatorVerdict:fail)",
      "evaluatorVerdict:fail AND evaluator:X",
      "evaluator:X AND evaluatorPassed:fail",
      "evaluator:X AND evaluatorScore:<0.5",
      "evaluator:X AND evaluatorLabel:toxic",
      "evaluator:X AND NOT evaluatorVerdict:pass",
    ])("does not match %s", (query) => {
      expect(traceQueryEvaluation.traceMatchesQuery(query, xPassedYFailed)).toBe(false);
    });
  });

  describe("when the evaluator itself holds the result", () => {
    it.each([
      "evaluator:X AND evaluatorVerdict:fail",
      "(evaluator:X AND evaluatorVerdict:fail)",
      "evaluator:X AND evaluatorScore:<0.5",
      "evaluator:X AND NOT evaluatorVerdict:pass",
    ])("matches %s", (query) => {
      expect(traceQueryEvaluation.traceMatchesQuery(query, xFailed)).toBe(true);
    });
  });

  describe("when the result is excluded and another evaluator holds it", () => {
    it("matches the evaluator that did not pass", () => {
      const xFailedYPassed = traceWith([
        makeEval({ evaluatorId: "X", passed: false }),
        makeEval({ evaluatorId: "Y", passed: true }),
      ]);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:X AND NOT evaluatorVerdict:pass",
          xFailedYPassed,
        ),
      ).toBe(true);
    });
  });

  describe("when two verdicts are picked for the evaluator", () => {
    it("matches a run holding either of them", () => {
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "(evaluator:X AND evaluatorVerdict:pass AND evaluatorVerdict:fail)",
          xFailed,
        ),
      ).toBe(true);
    });
  });

  describe("when the pairing sits next to other conditions", () => {
    it("keeps the pairing and still applies the rest", () => {
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:Y AND evaluatorVerdict:fail AND evaluatorLabel:toxic",
          xPassedYFailed,
        ),
      ).toBe(true);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "(evaluator:X AND evaluatorVerdict:fail) OR evaluator:Z",
          xPassedYFailed,
        ),
      ).toBe(false);
    });
  });

  describe("when no evaluator is named", () => {
    it("still matches a result from any evaluator", () => {
      expect(traceQueryEvaluation.traceMatchesQuery("evaluatorVerdict:fail", xPassedYFailed)).toBe(
        true,
      );
    });
  });

  describe("when each of two evaluators is paired in its own brackets", () => {
    it("matches only when each evaluator holds its own result", () => {
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "(evaluator:X AND evaluatorVerdict:pass) AND (evaluator:Y AND evaluatorVerdict:fail)",
          xPassedYFailed,
        ),
      ).toBe(true);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "(evaluator:X AND evaluatorVerdict:fail) AND (evaluator:Y AND evaluatorVerdict:pass)",
          xPassedYFailed,
        ),
      ).toBe(false);
    });
  });

  describe("when the evaluator id carries a slash", () => {
    const slashed = traceWith([makeEval({ evaluatorId: "langevals/llm_boolean", passed: false })]);

    it.each([
      ["evaluator:langevals/llm_boolean AND evaluatorVerdict:fail", true],
      ["evaluator:langevals/llm_boolean AND evaluatorVerdict:pass", false],
    ])("reads %s as that evaluator", (query, expected) => {
      expect(traceQueryEvaluation.traceMatchesQuery(query, slashed)).toBe(expected);
    });
  });

  describe("when two evaluators are named in one conjunction", () => {
    it.each([
      "evaluator:X AND evaluator:Y AND evaluatorVerdict:fail",
      "evaluator:Y AND evaluator:X AND evaluatorVerdict:fail",
      "evaluator:X AND evaluatorVerdict:fail AND evaluator:Y",
      "evaluatorVerdict:fail AND evaluator:X AND evaluator:Y",
    ])("ties the result to neither of them in %s", (query) => {
      expect(traceQueryEvaluation.traceMatchesQuery(query, xPassedYFailed)).toBe(true);
    });
  });

  describe("when the evaluator ran more than once", () => {
    const xPassedThenFailed = traceWith([
      makeEval({ evaluatorId: "X", passed: true }),
      makeEval({ evaluatorId: "X", passed: false }),
    ]);

    it("matches a kept result held by any of its runs", () => {
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:X AND evaluatorVerdict:pass",
          xPassedThenFailed,
        ),
      ).toBe(true);
    });

    it("needs one run to hold a verdict and a score together", () => {
      const failedHighPassedLow = traceWith([
        makeEval({
          evaluatorId: "X",
          passed: false,
          score: 0.9,
        }),
        makeEval({
          evaluatorId: "X",
          passed: true,
          score: 0.1,
        }),
      ]);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "(evaluator:X AND evaluatorVerdict:fail AND evaluatorScore:[0 TO 0.5])",
          failedHighPassedLow,
        ),
      ).toBe(false);
    });

    it("needs one run to sit inside both score bounds", () => {
      const scoredLowThenHigh = traceWith([
        makeEval({ evaluatorId: "X", score: 0.1 }),
        makeEval({ evaluatorId: "X", score: 0.9 }),
      ]);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:X AND evaluatorScore:>0.05 AND evaluatorScore:<0.2",
          scoredLowThenHigh,
        ),
      ).toBe(true);
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:X AND evaluatorScore:>0.5 AND evaluatorScore:<0.2",
          scoredLowThenHigh,
        ),
      ).toBe(false);
    });

    it("drops the trace when any of its runs holds an excluded result", () => {
      expect(
        traceQueryEvaluation.traceMatchesQuery(
          "evaluator:X AND NOT evaluatorVerdict:fail",
          xPassedThenFailed,
        ),
      ).toBe(false);
    });
  });
});

describe("an evaluator's results bounded by when they ran", () => {
  const BUCKET_START = 1_000_000;
  const BUCKET_END = 2_000_000;
  const inBucket = `evaluator:X AND evaluatorLabel:Billing AND evaluatorRunAt:>=${BUCKET_START} AND evaluatorRunAt:<${BUCKET_END}`;
  const labelledEarlier = traceWith([
    makeEval({ evaluatorId: "X", label: "Billing", scheduledAt: BUCKET_START - 1 }),
    makeEval({ evaluatorId: "X", label: "Other", scheduledAt: BUCKET_START + 1 }),
  ]);
  const labelledInBucket = traceWith([
    makeEval({ evaluatorId: "X", label: "Billing", scheduledAt: BUCKET_START + 1 }),
  ]);

  /** @scenario "An evaluator's results can be bounded by when they ran" */
  it("matches only a run inside the bounds that holds the label too", () => {
    expect(traceQueryEvaluation.traceMatchesQuery(inBucket, labelledInBucket)).toBe(true);
    expect(traceQueryEvaluation.traceMatchesQuery(inBucket, labelledEarlier)).toBe(false);
  });

  /** @scenario "An evaluator's results can be bounded by when they ran" */
  it("leaves out a run at the bucket's end, which belongs to the next bucket", () => {
    const atEnd = traceWith([
      makeEval({ evaluatorId: "X", label: "Billing", scheduledAt: BUCKET_END }),
    ]);
    expect(traceQueryEvaluation.traceMatchesQuery(inBucket, atEnd)).toBe(false);
  });

  /** @scenario "An evaluator's results can be bounded by when they ran" */
  it("bounds the evaluator's own runs by their run time in the compiled SQL", () => {
    const compiled = traceQueryTranslation.translateFilter({
      queryText: inBucket,
      timeRange: { from: 0, to: BUCKET_END },
    });
    const sql = compiled?.sql ?? "";
    expect(sql).toContain("toUnixTimestamp64Milli(ScheduledAt) >= {evaluatorRunAt");
    expect(sql).toContain("toUnixTimestamp64Milli(ScheduledAt) < {evaluatorRunAt");
    expect(sql).toContain("Label = {evaluatorLabel");
    expect(Object.values(compiled?.params ?? {})).toEqual(
      expect.arrayContaining([BUCKET_START, BUCKET_END]),
    );
  });

  /** @scenario "An evaluator's results can be bounded by when they ran" */
  it("reads a run with no known run time as outside every bound", () => {
    const unknown = traceWith([makeEval({ evaluatorId: "X", label: "Billing" })]);
    expect(traceQueryEvaluation.traceMatchesQuery(inBucket, unknown)).toBe(false);
  });
});
