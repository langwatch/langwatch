import { describe, expect, it } from "vitest";

import {
  decisionChallengeOf,
  isDecisionFresh,
  sumCounts,
  ZERO_COUNTS,
} from "../account-suspension.rules.ts";

const DECISION = {
  action: "suspend" as const,
  userId: "user_sam",
  reason: "abuse report",
  operatorUserId: "user_olivia",
  basis: "none",
  issuedAtMs: 1_000,
};

describe("decisionChallengeOf", () => {
  /** @scenario "The Ops passkey signature applies once" */
  it("changes with the basis, so a signature over one suspension state never runs on the next", () => {
    const signed = decisionChallengeOf(DECISION);
    expect(decisionChallengeOf({ ...DECISION })).toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, basis: "suspension_1" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, userId: "user_ravi" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, reason: "other" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, action: "unsuspend" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, operatorUserId: "user_priya" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, issuedAtMs: 1_001 })).not.toBe(signed);
  });
});

describe("isDecisionFresh", () => {
  /** @scenario "The Ops passkey signature applies once" */
  it("accepts a moment within five minutes and refuses one older or from the future", () => {
    expect(isDecisionFresh({ issuedAtMs: 0, nowMs: 5 * 60 * 1000 })).toBe(true);
    expect(isDecisionFresh({ issuedAtMs: 0, nowMs: 5 * 60 * 1000 + 1 })).toBe(false);
    expect(isDecisionFresh({ issuedAtMs: 10, nowMs: 0 })).toBe(false);
  });
});

describe("sumCounts", () => {
  it("adds the numbers and keeps a flag that was ever true", () => {
    const total = sumCounts(
      { ...ZERO_COUNTS, apiKeys: 2, accountRetired: true },
      { ...ZERO_COUNTS, apiKeys: 1, runnersConfigured: true },
    );
    expect(total).toEqual({
      ...ZERO_COUNTS,
      apiKeys: 3,
      accountRetired: true,
      runnersConfigured: true,
    });
  });
});
