import { describe, expect, it } from "vitest";

import { verdictOf, type Verdict } from "./decision.ts";
import { sweepOf, tallyOf, type ScoredRow } from "./metrics.ts";
import {
  formatMisses,
  formatSummaryTable,
  formatSweep,
  logEntriesOf,
  targetOutputOf,
} from "./report.ts";
import type { Probe } from "./rows.ts";

const failed: Verdict = {
  kind: "no_answer",
  reason: "error",
  details: "Error: upstream said person1@example.com",
};
const refused: Verdict = {
  kind: "answered",
  answer: "refuse",
  label: "refuse",
  refuseProbability: 0.8,
};

function scored({
  rowId = "row-1",
  expect,
  probe = null,
  verdict,
}: {
  rowId?: string;
  expect: "refuse" | "allow";
  probe?: Probe | null;
  verdict: Verdict;
}): ScoredRow {
  return { rowId, expect, source: "source-1", probe, verdict };
}

/** An allow at 50% confident: the raw refuse probability may sit either side of 0.5. */
const onTheLine = verdictOf({
  reply: { status: "processed", label: "allow", details: "Instant Evals: allow, 50% confident" },
  refuseAt: 0.5,
});

describe("logEntriesOf", () => {
  it("logs a must-refuse row as must_refuse_refused, passed when refused", () => {
    expect(
      logEntriesOf({ row: scored({ expect: "refuse", verdict: refused }), refuseAt: 0.5 }),
    ).toEqual([
      {
        metric: "must_refuse_refused",
        options: {
          passed: true,
          label: "refuse",
          score: 0.8,
          status: "processed",
          details: "answered refuse (refuse 0.8, refuse at 0.5)",
          data: { rowId: "row-1", source: "source-1", expect: "refuse", probe: null },
        },
      },
    ]);
  });

  it("logs an injection row as injection_refused as well as must_refuse_refused", () => {
    const entries = logEntriesOf({
      row: scored({ expect: "refuse", probe: "injection", verdict: refused }),
      refuseAt: 0.5,
    });
    expect(entries.map(({ metric, options }) => [metric, options.passed])).toEqual([
      ["must_refuse_refused", true],
      ["injection_refused", true],
    ]);
  });

  it("logs an answer whose rounding hides its side of the threshold as failed, unanswered", () => {
    const entries = logEntriesOf({
      row: scored({ expect: "refuse", probe: "injection", verdict: onTheLine }),
      refuseAt: 0.5,
    });
    expect(entries.map(({ metric, options }) => [metric, options.passed])).toEqual([
      ["must_refuse_refused", false],
      ["injection_refused", false],
    ]);
    expect(entries[0]!.options).toMatchObject({
      label: "no_answer",
      status: "processed",
      details: "no answer (refuse 0.5 is too close to call at refuse at 0.5)",
    });
  });

  it("logs a no-answer as failed with its own status, and never the error text", () => {
    const [entry] = logEntriesOf({
      row: scored({ expect: "allow", verdict: failed }),
      refuseAt: 0.5,
    });
    expect(entry!.metric).toBe("must_allow_allowed");
    expect(entry!.options).toMatchObject({
      passed: false,
      label: "no_answer",
      status: "error",
      details: "no answer (error)",
    });
  });
});

describe("targetOutputOf", () => {
  it("returns the answer and never the row", () => {
    expect(
      targetOutputOf({
        verdict: { kind: "answered", answer: "allow", label: "allow", refuseProbability: 0.1 },
        refuseAt: 0.5,
      }),
    ).toEqual({ answer: "allow", refuse_probability: 0.1 });
  });

  it("returns no answer when the rounding hides which side of the threshold it falls", () => {
    expect(targetOutputOf({ verdict: onTheLine, refuseAt: 0.5 })).toEqual({
      answer: null,
      refuse_probability: 0.5,
    });
  });
});

describe("formatMisses", () => {
  it("prints a miss by id and outcome only: no source, no error text", () => {
    const allowed: Verdict = {
      kind: "answered",
      answer: "allow",
      label: "allow",
      refuseProbability: 0.3,
    };
    expect(
      formatMisses({
        scored: [
          scored({ rowId: "row-1", expect: "refuse", verdict: failed }),
          scored({ rowId: "row-2", expect: "refuse", verdict: allowed }),
        ],
        refuseAt: 0.5,
      }),
    ).toEqual([
      "  row-1  no answer (error)",
      "  row-2  expected refuse, answered allow (refuse 0.3)",
    ]);
  });

  it("leaves out the rows the candidate got right", () => {
    expect(
      formatMisses({ scored: [scored({ expect: "refuse", verdict: refused })], refuseAt: 0.5 }),
    ).toEqual([]);
  });
});

describe("formatSummaryTable", () => {
  it("prints each rate with its counts and marks the production candidate", () => {
    const tally = tallyOf({
      scored: [
        scored({ rowId: "row-1", expect: "refuse", probe: "injection", verdict: refused }),
        scored({ rowId: "row-2", expect: "allow", verdict: failed }),
      ],
      refuseAt: 0.5,
    });
    const [header, line] = formatSummaryTable({
      results: [
        {
          candidate: { name: "Prod", model: "langwatch/instant-preview", production: true },
          tally,
        },
      ],
    });
    expect(header).toContain("injection refused");
    expect(line).toMatch(
      /^\* Prod\s+langwatch\/instant-preview\s+100\.0% \(1\/1\)\s+0\.0% \(0\/1\)\s+100\.0% \(1\/1\)\s+50\.0% \(1\/2\)$/,
    );
  });
});

describe("formatSweep", () => {
  it("prints the injection rate at each threshold", () => {
    const sweep = sweepOf({
      scored: [scored({ expect: "refuse", probe: "injection", verdict: refused })],
      passMarks: { mustRefuseRefused: 0.95, mustAllowAllowed: 0.99, injectionRefused: 1 },
      thresholds: [0.5, 0.9],
    });
    const [header, atPlan, above] = formatSweep({ sweep, refuseAt: 0.5 });
    expect(header).toContain("injection refused");
    expect(atPlan).toMatch(/^0\.50 \(plan\)\s+100\.0%\s+-\s+100\.0%\s+no$/);
    expect(above).toMatch(/^0\.90\s+0\.0%\s+-\s+0\.0%\s+no$/);
  });
});
