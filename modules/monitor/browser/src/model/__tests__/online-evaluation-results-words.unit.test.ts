import type { OnlineEvaluationResultTotals } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import {
  bucketLabelOf,
  bucketLabelsOf,
  cappedWordsOf,
  costWordsOf,
  engineBadgeOf,
  headlineOf,
  levelNameOf,
  notJudgedWordsOf,
  resultOf,
  windowBoundsOf,
} from "../online-evaluation-results-words.ts";

const totals = (overrides: Partial<OnlineEvaluationResultTotals> = {}) => ({
  runs: 0,
  errors: 0,
  skipped: 0,
  passed: 0,
  passCount: 0,
  matched: 0,
  passRate: null,
  scoreCount: 0,
  meanScore: null,
  labels: [],
  costUsd: null,
  ...overrides,
});

const AMSTERDAM = "Europe/Amsterdam";
const NOON = Date.UTC(2026, 11, 13, 11, 0);

describe("resultOf", () => {
  describe("given a pass or fail result", () => {
    /** @scenario Matches are counted from the Matched label, whatever each version counted as a fail */
    it("reads the Matched count when a match passes, with a green bar", () => {
      const result = resultOf({
        metric: "pass_rate",
        totals: totals({
          runs: 2_140,
          passCount: 2_140,
          passed: 42,
          matched: 42,
          labels: [
            { label: "No match", count: 2_098, share: 0.98, grouped: false },
            { label: "Matched", count: 42, share: 0.02, grouped: false },
          ],
        }),
        matches: { failOnMatch: false },
      });

      expect(result.text).toBe("42 matched of 2,140");
      expect(result.bar).toEqual([{ ratio: 42 / 2_140, color: "green.solid" }]);
    });

    /** @scenario A window mixing a judge version and a deterministic one reads as a pass rate */
    it("reads a judge version's verdicts as a pass rate, not as matches", () => {
      const judged = totals({ runs: 1_000, passCount: 1_000, passed: 900, passRate: 0.9 });
      const mixed = totals({
        runs: 1_010,
        passCount: 1_010,
        passed: 908,
        passRate: 908 / 1_010,
        matched: 2,
        labels: [
          { label: "No match", count: 8, share: 0.8, grouped: false },
          { label: "Matched", count: 2, share: 0.2, grouped: false },
        ],
      });

      expect(
        resultOf({ metric: "pass_rate", totals: judged, matches: { failOnMatch: true } }),
      ).toMatchObject({
        text: "90% pass, 100 of 1,000 failed",
      });
      expect(
        resultOf({ metric: "pass_rate", totals: mixed, matches: { failOnMatch: true } }),
      ).toMatchObject({
        text: "90% pass, 102 of 1,010 failed",
      });
      expect(
        headlineOf({ metric: "pass_rate", totals: mixed, matches: { failOnMatch: true } }),
      ).toMatchObject({ label: "Pass rate" });
    });

    it("reads the pass rate with the failures and a green and red bar", () => {
      const result = resultOf({
        metric: "pass_rate",
        totals: totals({ runs: 120, passCount: 120, passed: 102, passRate: 0.85 }),
      });

      expect(result.text).toBe("85% pass, 18 of 120 failed");
      expect(result.bar).toEqual([
        { ratio: 0.85, color: "green.solid" },
        { ratio: 0.15, color: "red.solid" },
      ]);
    });
  });

  describe("given labels without a verdict", () => {
    it("reads the leading label in a neutral colour", () => {
      const result = resultOf({
        metric: "label",
        totals: totals({
          runs: 10,
          labels: [{ label: "billing", count: 6, share: 0.6, grouped: false }],
        }),
      });

      expect(result.text).toBe("billing 60%");
      expect(result.bar.map((part) => part.color)).toEqual(["fg.subtle"]);
    });
  });

  describe("given a mean score off the 0 to 1 scale", () => {
    it("reads the score without a bar", () => {
      const result = resultOf({ metric: "score", totals: totals({ meanScore: 4.2 }) });

      expect(result.text).toBe("Mean score 4.20");
      expect(result.bar).toEqual([]);
    });
  });

  describe("given runs that all errored", () => {
    it("says how many traces failed with an error instead of waiting for traces", () => {
      const result = resultOf({ metric: null, totals: totals({ errors: 8 }) });

      expect(result.text).toBe("8 traces failed with an error");
      expect(result.waiting).toBe(false);
    });

    /** @scenario Counts name conversations for a conversation-level evaluation */
    it("names conversations at conversation level", () => {
      const result = resultOf({ metric: null, totals: totals({ errors: 1 }), level: "thread" });

      expect(result.text).toBe("1 conversation failed with an error");
    });
  });

  describe("given traces judged without a verdict, a score or a label", () => {
    /** @scenario Traces judged without a verdict are not read as skipped or waiting */
    it("says there is no verdict or score, also when others were skipped", () => {
      const result = resultOf({ metric: null, totals: totals({ runs: 3, skipped: 2 }) });

      expect(result).toMatchObject({ headline: "No verdict or score", waiting: false });
    });
  });

  describe("given nothing judged", () => {
    it("waits for traces", () => {
      expect(resultOf({ metric: null, totals: totals() }).text).toBe("Waiting for traces");
    });
  });

  describe("given runs that were all skipped as nothing to judge", () => {
    it("says every conversation was skipped and why, instead of waiting for traces", () => {
      const result = resultOf({
        metric: null,
        totals: totals({ skipped: 12 }),
        level: "thread",
        skipReason: "Instant Evals skipped this evaluation: nothing_to_judge",
      });

      expect(result.text).toBe("All 12 conversations skipped: nothing to judge");
      expect(result.waiting).toBe(false);
    });
  });

  describe("given runs that were all skipped for a reason stored as a sentence", () => {
    /** @scenario "A skip for a missing field names the field" */
    it("names the field the traces miss", () => {
      const result = resultOf({
        metric: null,
        totals: totals({ skipped: 8 }),
        skipReason: "This trace has no expected output, so the evaluator skipped it",
      });

      expect(result.text).toBe("All 8 traces skipped: no expected output");
    });

    /** @scenario "A skip for a spent cap or budget names the cap or the budget" */
    it.each([
      [
        "Skipped: this online evaluation reached its daily cap. It evaluates again from 00:00 UTC, or sooner if the cap is raised.",
        "All 3 traces skipped: this online evaluation reached its daily cap",
      ],
      [
        'Skipped: the budget "Company AI" is spent. It evaluates again once the budget is raised or reset.',
        'All 3 traces skipped: the budget "Company AI" is spent',
      ],
    ])("names what was spent for %s", (skipReason, text) => {
      const result = resultOf({ metric: null, totals: totals({ skipped: 3 }), skipReason });

      expect(result.text).toBe(text);
    });

    /** @scenario "A skip reason stored as a sentence reads as stored" */
    it("reads any other sentence as stored, without its full stop", () => {
      const result = resultOf({
        metric: null,
        totals: totals({ skipped: 3 }),
        skipReason: "The trace had no output to judge.",
      });

      expect(result.text).toBe("All 3 traces skipped: The trace had no output to judge");
    });
  });

  describe("given runs that were all skipped for a code with no plain words", () => {
    /** @scenario "A skip code the list does not know reads as skipped without a reason" */
    it("says they were skipped without showing the code", () => {
      const result = resultOf({
        metric: null,
        totals: totals({ skipped: 3 }),
        skipReason: "Instant Evals skipped this evaluation: some_new_code",
      });

      expect(result.text).toBe("All 3 traces skipped");
    });

    it("never reads an inherited object key as a reason", () => {
      for (const code of ["constructor", "__proto__", "tostring"]) {
        const result = resultOf({
          metric: null,
          totals: totals({ skipped: 3 }),
          skipReason: `Instant Evals skipped this evaluation: ${code}`,
        });
        expect(result.text).toBe("All 3 traces skipped");
      }
    });

    it("reads one skip without 'All'", () => {
      expect(resultOf({ metric: null, totals: totals({ skipped: 1 }) }).text).toBe(
        "1 trace skipped",
      );
    });
  });
});

describe("costWordsOf", () => {
  it("hides cost from a viewer without cost access, whatever the amount", () => {
    expect(costWordsOf({ costUsd: null, canViewCost: false }).text).toBe("Hidden");
  });

  it("reads an unrecorded cost as not recorded rather than zero", () => {
    expect(costWordsOf({ costUsd: null, canViewCost: true }).text).toBe("Not recorded");
  });

  it("reads a recorded cost in dollars", () => {
    expect(costWordsOf({ costUsd: 0.42, canViewCost: true }).text).toBe("$0.42");
  });
});

describe("cappedWordsOf", () => {
  it("reads a cap ending at the next midnight as tomorrow", () => {
    const midnight = Date.UTC(2026, 11, 13, 23, 0);

    expect(
      cappedWordsOf({
        cappedUntil: midnight,
        executionMode: "ON_MESSAGE",
        now: NOON,
        timeZone: AMSTERDAM,
      }),
    ).toBe("Stopped until tomorrow");
  });

  it("reads a cap ending later today by its time", () => {
    const evening = Date.UTC(2026, 11, 13, 17, 0);

    expect(
      cappedWordsOf({
        cappedUntil: evening,
        executionMode: "ON_MESSAGE",
        now: NOON,
        timeZone: AMSTERDAM,
      }),
    ).toBe("Stopped until 18:00");
  });

  it("reads a cap further out by its date", () => {
    const later = Date.UTC(2026, 11, 16, 11, 0);

    expect(
      cappedWordsOf({
        cappedUntil: later,
        executionMode: "ON_MESSAGE",
        now: NOON,
        timeZone: AMSTERDAM,
      }),
    ).toBe("Stopped until 16 Dec");
  });

  /** @scenario An evaluation stopped by a budget says when the budget resets */
  it("reads a monthly budget by the day it resets, and one that never resets by what to do", () => {
    const stopped = (resumes: string) =>
      cappedWordsOf({
        cappedUntil: Date.UTC(2027, 0, 1),
        executionMode: "ON_MESSAGE",
        topSkipReason: `Skipped: the budget "Company AI" is spent. It evaluates again ${resumes}`,
        now: NOON,
        timeZone: AMSTERDAM,
      });

    expect(stopped("when the budget resets on 2027-01-01 00:00 UTC, or sooner if raised.")).toBe(
      "Stopped until 1 Jan",
    );
    expect(stopped("once the budget is raised or reset.")).toBe(
      "Stopped until the budget is raised",
    );
  });

  /** @scenario An evaluation stopped by a budget says when the budget resets */
  it.each([
    [true, "Stopped until the budget is raised"],
    [false, "Stopped until 1 Jan"],
  ])(
    "reads a stop whose waiting for a raise is %s before its past skips",
    (waitsForRaise, said) => {
      const never =
        'Skipped: the budget "A" is spent. It evaluates again once the budget is raised or reset.';
      expect(
        cappedWordsOf({
          cappedUntil: Date.UTC(2027, 0, 1),
          executionMode: "ON_MESSAGE",
          waitsForRaise,
          topSkipReason: waitsForRaise ? null : never,
          now: NOON,
          timeZone: AMSTERDAM,
        }),
      ).toBe(said);
    },
  );

  it("reads nothing for a cap that has passed", () => {
    expect(
      cappedWordsOf({
        cappedUntil: NOON - 1,
        executionMode: "ON_MESSAGE",
        now: NOON,
        timeZone: AMSTERDAM,
      }),
    ).toBeNull();
  });
});

describe("cappedWordsOf on a day of 23 hours", () => {
  it("reads a cap at the next local midnight as tomorrow across a clock change", () => {
    // 23:30 on 7 Mar in New York, the night the clocks go forward.
    const lateEvening = Date.parse("2026-03-08T04:30:00Z");
    const nextMidnight = Date.parse("2026-03-09T04:00:00Z");
    expect(
      cappedWordsOf({
        cappedUntil: nextMidnight,
        executionMode: "ON_MESSAGE",
        now: lateEvening,
        timeZone: "America/New_York",
      }),
    ).toBe("Stopped until 9 Mar");
    expect(
      cappedWordsOf({
        cappedUntil: Date.parse("2026-03-09T00:00:00Z"),
        executionMode: "ON_MESSAGE",
        now: lateEvening,
        timeZone: "America/New_York",
      }),
    ).toBe("Stopped until tomorrow");
  });
});

describe("windowBoundsOf", () => {
  it("ends the window just past now and starts it the window's days before", () => {
    const { start, end } = windowBoundsOf({ window: "30d", now: NOON });

    expect(end).toBe(NOON + 60_000);
    expect(end - start).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe("bucketLabelOf", () => {
  it("names a day, a week and an hour in the reader's zone", () => {
    expect(bucketLabelOf({ start: NOON, granularity: "day", timeZone: AMSTERDAM })).toBe(
      "Sun 13 Dec",
    );
    expect(bucketLabelOf({ start: NOON, granularity: "week", timeZone: AMSTERDAM })).toBe(
      "Week of 13 Dec",
    );
    expect(bucketLabelOf({ start: NOON, granularity: "hour", timeZone: AMSTERDAM })).toBe(
      "Sun 12:00",
    );
  });
});

describe("engineBadgeOf and levelNameOf", () => {
  it("names a legacy check type's engine and the editor's levels", () => {
    expect(engineBadgeOf({ checkType: "presidio/pii_detection", evaluator: null })?.name).toBe(
      "PII detection",
    );
    expect(engineBadgeOf({ checkType: "azure/content_safety", evaluator: null })?.name).toBe(
      "Ready-made check",
    );
    const workflow = { type: "workflow", config: {}, workflowId: "workflow_7" };
    expect(engineBadgeOf({ checkType: "workflow", evaluator: workflow })?.name).toBe("Workflow");
    expect(
      engineBadgeOf({
        checkType: "langevals/llm_boolean",
        evaluator: {
          type: "evaluator",
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "langwatch/instant-evals" },
          },
        },
      })?.name,
    ).toBe("Decision model");
    expect(
      engineBadgeOf({
        checkType: "langevals/llm_boolean",
        evaluator: {
          type: "evaluator",
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "langwatch/evals-preview" },
          },
        },
      })?.name,
    ).toBe("LLM judge");
    expect(engineBadgeOf({ checkType: "langwatch/topic_clustering", evaluator: null })?.name).toBe(
      "Topic clustering",
    );
    expect(levelNameOf("thread")).toBe("Conversation");
    expect(levelNameOf("trace")).toBe("Trace");
  });

  /** @scenario "The lists name an exact check as the editor does" */
  it.each(["langevals/exact_match", "langevals/basic", "langwatch/query"])(
    "names %s Exact checks",
    (checkType) => {
      expect(engineBadgeOf({ checkType, evaluator: null })).toMatchObject({
        kind: "query",
        name: "Exact checks",
      });
    },
  );
});

describe("bucketLabelsOf on the night the clocks go back", () => {
  /** @scenario The repeated hour when clocks go back reads as two points */
  it("names the offset of each repeated hour and leaves the others alone", () => {
    const first = Date.UTC(2027, 9, 31, 0);
    const second = Date.UTC(2027, 9, 31, 1);
    const later = Date.UTC(2027, 9, 31, 2);
    const labels = bucketLabelsOf({
      starts: [first, second, later],
      granularity: "hour",
      timeZone: AMSTERDAM,
    });

    expect(labels.get(first)).toBe("Sun 02:00 GMT+2");
    expect(labels.get(second)).toBe("Sun 02:00 GMT+1");
    expect(labels.get(later)).toBe("Sun 03:00");
  });
});

describe("notJudgedWordsOf", () => {
  /** @scenario The Results tab counts what was judged and names what failed or was skipped */
  it("names errors and skips in traces, and nothing when there were none", () => {
    expect(notJudgedWordsOf({ totals: totals({ errors: 2, skipped: 1 }) })).toBe(
      "2 traces failed with an error, 1 trace skipped",
    );
    expect(notJudgedWordsOf({ totals: totals({}) })).toBeUndefined();
  });
});
