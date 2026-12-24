/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import { describe, expect, it } from "vitest";

import {
  claimJudgeTrace,
  mayReadJudgeTrace,
  OPEN_JUDGE_TRACE_PIN,
  settleJudgeTraceClaim,
  type JudgeTracePin,
} from "../judge-trace-pin.rules.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const OTHER_TRACE = "0af7651916cd43dd8448eb211c80319c";

function pinned(traceId: string): JudgeTracePin {
  const claim = claimJudgeTrace({ pin: OPEN_JUDGE_TRACE_PIN, traceId });
  if (claim.outcome !== "claimed") throw new Error("an open pin always claims");
  return settleJudgeTraceClaim({ pin: claim.pin, traceId, isFresh: true });
}

describe("judge trace pin", () => {
  describe("given an open pin", () => {
    it("claims the first trace id and reads nothing until the claim settles", () => {
      const claim = claimJudgeTrace({ pin: OPEN_JUDGE_TRACE_PIN, traceId: RUN_TRACE });

      expect(claim).toEqual({
        outcome: "claimed",
        pin: { state: "claimed", traceId: RUN_TRACE },
      });
      if (claim.outcome !== "claimed") return;
      expect(mayReadJudgeTrace({ pin: claim.pin, traceId: RUN_TRACE })).toBe(false);
    });

    it("answers no read at all", () => {
      expect(mayReadJudgeTrace({ pin: OPEN_JUDGE_TRACE_PIN, traceId: RUN_TRACE })).toBe(false);
    });
  });

  describe("given a pinned trace id", () => {
    /** @scenario "The judge's read of another trace id is refused" */
    it("allows reads of that id only", () => {
      const pin = pinned(RUN_TRACE);

      expect(mayReadJudgeTrace({ pin, traceId: RUN_TRACE })).toBe(true);
      expect(mayReadJudgeTrace({ pin, traceId: OTHER_TRACE })).toBe(false);
    });

    /** @scenario "A second pin to another trace id is refused" */
    it("refuses a pin to another id and keeps the first", () => {
      const pin = pinned(RUN_TRACE);

      expect(claimJudgeTrace({ pin, traceId: OTHER_TRACE }).outcome).toBe("refused");
      expect(mayReadJudgeTrace({ pin, traceId: RUN_TRACE })).toBe(true);
    });

    it("treats a repeat of the same id as already pinned", () => {
      expect(claimJudgeTrace({ pin: pinned(RUN_TRACE), traceId: RUN_TRACE })).toEqual({
        outcome: "already-pinned",
      });
    });
  });

  describe("given a claim still being checked", () => {
    it("refuses any other pin meanwhile, the same id included", () => {
      const pin: JudgeTracePin = { state: "claimed", traceId: RUN_TRACE };

      expect(claimJudgeTrace({ pin, traceId: OTHER_TRACE }).outcome).toBe("refused");
      expect(claimJudgeTrace({ pin, traceId: RUN_TRACE }).outcome).toBe("refused");
    });
  });

  describe("when the claimed id already holds spans", () => {
    /** @scenario "A trace id that already holds spans cannot be pinned" */
    it("refuses the run for good: no read and no later pin", () => {
      const refused = settleJudgeTraceClaim({
        pin: { state: "claimed", traceId: RUN_TRACE },
        traceId: RUN_TRACE,
        isFresh: false,
      });

      expect(refused).toEqual({ state: "refused" });
      expect(mayReadJudgeTrace({ pin: refused, traceId: RUN_TRACE })).toBe(false);
      expect(claimJudgeTrace({ pin: refused, traceId: OTHER_TRACE }).outcome).toBe("refused");
    });
  });

  it("ignores a settle for an id that was not the one claimed", () => {
    const pin: JudgeTracePin = { state: "claimed", traceId: RUN_TRACE };

    expect(settleJudgeTraceClaim({ pin, traceId: OTHER_TRACE, isFresh: true })).toBe(pin);
  });
});
