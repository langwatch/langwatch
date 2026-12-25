import { describe, expect, it } from "vitest";

import { timedInReportOrder } from "../evaluation-event.commands.ts";

const timesOf = (reports: { evaluationId: string; occurredAt: number }[]) =>
  timedInReportOrder({ reports }).map(({ evaluationId, occurredAt }) => [evaluationId, occurredAt]);

describe("timedInReportOrder", () => {
  describe("given one evaluation reported more than once at one time", () => {
    /** @scenario "Reports of one evaluation in one request or span keep the order they were sent in" */
    it("times each report a millisecond after the one before it, and no other evaluation", () => {
      expect(
        timesOf([
          { evaluationId: "eval-1", occurredAt: 1_000 },
          { evaluationId: "eval-2", occurredAt: 1_000 },
          { evaluationId: "eval-1", occurredAt: 1_000 },
          { evaluationId: "eval-1", occurredAt: 1_000 },
        ]),
      ).toEqual([
        ["eval-1", 1_000],
        ["eval-2", 1_000],
        ["eval-1", 1_001],
        ["eval-1", 1_002],
      ]);
    });
  });

  describe("given a repeated report that already has a later time", () => {
    it("keeps its time", () => {
      expect(
        timesOf([
          { evaluationId: "eval-1", occurredAt: 1_000 },
          { evaluationId: "eval-1", occurredAt: 5_000 },
        ]),
      ).toEqual([
        ["eval-1", 1_000],
        ["eval-1", 5_000],
      ]);
    });
  });
});
