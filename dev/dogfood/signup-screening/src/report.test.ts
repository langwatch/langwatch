import { describe, expect, it } from "vitest";

import type { Verdict } from "./decision.ts";
import { tallyOf, type RowSet, type ScoredRow } from "./metrics.ts";
import { formatMisses, formatSummaryTable, logEntryOf, targetOutputOf } from "./report.ts";

const failed: Verdict = {
  kind: "no_answer",
  reason: "error",
  details: "Error: upstream said acme1001@example.com",
};

function scored(set: RowSet, expect: "refuse" | "allow", verdict: Verdict): ScoredRow {
  return { rowId: `${set}-${expect}`, set, expect, source: "banned in a past wave", verdict };
}

describe("logEntryOf", () => {
  it("logs a must-refuse row as must_refuse_refused, passed when refused", () => {
    const verdict: Verdict = {
      kind: "answered",
      answer: "refuse",
      label: "refuse",
      refuseProbability: 0.8,
    };
    expect(logEntryOf({ row: scored("synthetic", "refuse", verdict), refuseAt: 0.5 })).toEqual({
      metric: "must_refuse_refused",
      options: {
        passed: true,
        label: "refuse",
        score: 0.8,
        status: "processed",
        details: "answered refuse (refuse 0.8, refuse at 0.5)",
        data: {
          rowId: "synthetic-refuse",
          source: "banned in a past wave",
          set: "synthetic",
          expect: "refuse",
        },
      },
    });
  });

  it("logs a no-answer as a failed must_allow_allowed with its own status", () => {
    const entry = logEntryOf({ row: scored("synthetic", "allow", failed), refuseAt: 0.5 });
    expect(entry.metric).toBe("must_allow_allowed");
    expect(entry.options).toMatchObject({ passed: false, label: "no_answer", status: "error" });
    expect(entry.options.details).toContain("upstream said");
  });

  it("keeps an error message out of a private row's log, since it could quote the row", () => {
    const entry = logEntryOf({ row: scored("private", "allow", failed), refuseAt: 0.5 });
    expect(entry.options.details).toBe("no answer (error)");
  });
});

describe("targetOutputOf", () => {
  it("returns the answer and never the row", () => {
    expect(
      targetOutputOf({
        verdict: { kind: "answered", answer: "allow", label: "allow", refuseProbability: 0.1 },
      }),
    ).toEqual({ answer: "allow", refuse_probability: 0.1 });
  });
});

describe("formatMisses", () => {
  it("prints a private miss by id only: no source, no error text", () => {
    const lines = formatMisses({
      scored: [scored("private", "refuse", failed), scored("synthetic", "refuse", failed)],
      refuseAt: 0.5,
    });
    expect(lines[0]).toBe("  private-refuse  no answer (error)");
    expect(lines[1]).toContain("[banned in a past wave]");
  });

  it("leaves out the rows the candidate got right", () => {
    const right: Verdict = {
      kind: "answered",
      answer: "allow",
      label: "allow",
      refuseProbability: 0.2,
    };
    expect(formatMisses({ scored: [scored("synthetic", "allow", right)], refuseAt: 0.5 })).toEqual(
      [],
    );
  });
});

describe("formatSummaryTable", () => {
  it("prints each rate with its counts and marks the production candidate", () => {
    const tally = tallyOf({
      scored: [scored("synthetic", "refuse", failed), scored("synthetic", "allow", failed)],
      refuseAt: 0.5,
    });
    const [header, line] = formatSummaryTable({
      results: [
        {
          candidate: { name: "Prod", model: "langwatch/instant-preview", production: true },
          set: "synthetic",
          tally,
        },
      ],
    });
    expect(header).toContain("banned refused");
    expect(line).toMatch(
      /^\* Prod\s+langwatch\/instant-preview\s+synthetic\s+0\.0% \(0\/1\)\s+0\.0% \(0\/1\)\s+100\.0% \(2\/2\)$/,
    );
  });
});
