/**
 * The sweep's schedule and wake (ADR-209, decision 13).
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { buildIntentAccessor } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS,
  accountSuspensionSweepSchema,
  accountSuspensionSweepWake,
} from "../account-suspension-sweep.process.ts";

function contextAt(at: number) {
  return {
    at,
    now: at,
    key: "global",
    projectId: "global",
    intent: buildIntentAccessor({
      sweep: { schema: accountSuspensionSweepSchema, run: async () => {} },
    }),
  };
}

describe("accountSuspensionSweepWake", () => {
  /** @scenario "The sweep runs on the worker every five minutes" */
  it("wakes every five minutes and asks for one sweep keyed by the wake", () => {
    expect(ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS).toBe(5 * 60 * 1000);

    const first = accountSuspensionSweepWake({ lastSweepAt: null }, contextAt(1_000));
    const again = accountSuspensionSweepWake({ lastSweepAt: null }, contextAt(1_000));

    expect(first.state).toEqual({ lastSweepAt: 1_000 });
    expect(first.intents).toHaveLength(1);
    expect(first.intents).toEqual(again.intents);
    expect(first.intents?.[0]).toMatchObject({
      messageKey: "sweep:1000",
      payload: { scheduledFor: 1_000 },
    });
  });
});
