import { describe, expect, it } from "vitest";

import {
  explainAutomationPause,
  isAutomationPauseReason,
  isQueryRefusedPauseReason,
  queryRefusedPauseReason,
  RUNAWAY_PAUSE_EXPLANATION,
  RUNAWAY_PAUSE_REASON,
  withheldWordsOf,
} from "../index.ts";

describe("automation pause reasons", () => {
  it("recognises only persisted platform pause reasons", () => {
    expect(isAutomationPauseReason(RUNAWAY_PAUSE_REASON)).toBe(true);
    expect(isAutomationPauseReason(queryRefusedPauseReason(["output"]))).toBe(true);
    expect(isAutomationPauseReason("customer_paused")).toBe(false);
    expect(isAutomationPauseReason(null)).toBe(false);
  });

  it("tells a refused query's pause from a runaway's", () => {
    expect(isQueryRefusedPauseReason("query_refused:output")).toBe(true);
    expect(isQueryRefusedPauseReason(RUNAWAY_PAUSE_REASON)).toBe(false);
    expect(isQueryRefusedPauseReason(null)).toBe(false);
  });

  it.each([
    [["input"], "trace input"],
    [["output"], "trace output"],
    [["output", "input"], "trace input and output"],
    [["cost:view"], "cost"],
    [["output", "cost:view", "input"], "trace input, output and cost"],
    [["annotations:view"], "data"],
  ])("names what %j hides as %s", (gates, words) => {
    expect(withheldWordsOf(queryRefusedPauseReason(gates))).toBe(words);
  });

  it("explains each pause and how to switch the automation back on", () => {
    expect(explainAutomationPause(RUNAWAY_PAUSE_REASON)).toBe(RUNAWAY_PAUSE_EXPLANATION);
    expect(explainAutomationPause("query_refused:output")).toBe(
      "Paused: this query reads trace output, which your privacy settings hide from automations. " +
        "Change the query or the privacy rule, then switch it back on.",
    );
  });
});
