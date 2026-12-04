import { accountSuspensionUserIdsSchema } from "@langwatch/account-suspension-contract";
import { describe, expect, it } from "vitest";

import {
  decisionChallengeOf,
  isDecisionFresh,
  statusAfterRun,
  sumCounts,
  ZERO_COUNTS,
} from "../account-suspension.rules.ts";

const SAM = { userId: "user_sam", basis: "none" };
const TOM = { userId: "user_tom", basis: "suspension_9:lifted" };
const DECISION = {
  action: "suspend" as const,
  bases: [SAM],
  reason: "abuse report",
  operatorUserId: "user_olivia",
  issuedAtMs: 1_000,
};

describe("decisionChallengeOf", () => {
  /** @scenario "The Ops passkey signature applies once" */
  it("changes with the basis, so a signature over one suspension state never runs on the next", () => {
    const signed = decisionChallengeOf(DECISION);
    expect(decisionChallengeOf({ ...DECISION })).toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, bases: [{ ...SAM, basis: "s_1:open" }] })).not.toBe(
      signed,
    );
    expect(decisionChallengeOf({ ...DECISION, bases: [{ ...SAM, userId: "user_ravi" }] })).not.toBe(
      signed,
    );
    expect(decisionChallengeOf({ ...DECISION, reason: "other" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, action: "unsuspend" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, operatorUserId: "user_priya" })).not.toBe(signed);
    expect(decisionChallengeOf({ ...DECISION, issuedAtMs: 1_001 })).not.toBe(signed);
  });
});

describe("decisionChallengeOf over several people", () => {
  /** @scenario "The Ops passkey signs the whole list of people" */
  it("changes when a person is added or removed, and not with the order named", () => {
    const both = decisionChallengeOf({ ...DECISION, bases: [SAM, TOM] });
    expect(decisionChallengeOf({ ...DECISION, bases: [TOM, SAM] })).toBe(both);
    expect(decisionChallengeOf({ ...DECISION, bases: [SAM] })).not.toBe(both);
    expect(
      decisionChallengeOf({
        ...DECISION,
        bases: [SAM, TOM, { userId: "user_ravi", basis: "none" }],
      }),
    ).not.toBe(both);
  });
});

describe("accountSuspensionUserIdsSchema", () => {
  /** @scenario "A decision names one to 25 different people" */
  it("takes 1 to 25 different people and refuses none, 26 or a repeat", () => {
    const people = (count: number) => Array.from({ length: count }, (_, i) => `user_${i}`);
    expect(accountSuspensionUserIdsSchema.validate(people(1))).toBe(true);
    expect(accountSuspensionUserIdsSchema.validate(people(25))).toBe(true);
    expect(accountSuspensionUserIdsSchema.validate([])).toBe(false);
    expect(accountSuspensionUserIdsSchema.validate(people(26))).toBe(false);
    expect(accountSuspensionUserIdsSchema.validate(["user_a", "user_a"])).toBe(false);
  });
});

describe("statusAfterRun", () => {
  /** @scenario "A suspension that keeps failing is marked failed and raises an alert" */
  it("is active with no failure, suspending while retries remain, failed at five", () => {
    expect(statusAfterRun({ failedSteps: [], retries: 5 })).toBe("active");
    expect(statusAfterRun({ failedSteps: ["virtual_keys"], retries: 4 })).toBe("suspending");
    expect(statusAfterRun({ failedSteps: ["virtual_keys"], retries: 5 })).toBe("failed");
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
