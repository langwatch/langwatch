/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { describe, expect, it } from "vitest";

import { runFactsOf, runReasonOf } from "../judged-run-words.ts";

const RUN = { status: "processed", details: " It refunds. ", costUsd: 0.0003, durationMs: 1200 };

describe("given a judged run", () => {
  it("says its reason, and its time and cost where each is known", () => {
    expect(runReasonOf(RUN)).toBe("It refunds.");
    expect(runFactsOf(RUN)).toBe("1.2s · $0.0003");
    expect(runFactsOf({ ...RUN, costUsd: null })).toBe("1.2s");
    expect(runFactsOf({ ...RUN, durationMs: undefined, costUsd: 0 })).toBe("");
    expect(runReasonOf({ ...RUN, details: null })).toBeUndefined();
  });
});
