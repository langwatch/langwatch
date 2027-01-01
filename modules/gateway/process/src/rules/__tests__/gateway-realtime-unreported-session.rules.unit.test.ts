/** @see modules/gateway/specs/gateway-realtime-session-metering.feature */
import type { GatewayBudgetResource, GatewayResolvedBudget } from "@langwatch/gateway-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { realtimeUnreportedWindows } from "../gateway-realtime-unreported-session.rules.ts";

const NOW = Temporal.Instant.from("2027-03-17T10:30:00Z");
const CREATED = Temporal.Instant.from("2026-01-01T00:00:00Z");

function budget(fields: Partial<GatewayBudgetResource> = {}): GatewayResolvedBudget {
  return {
    budget: {
      id: "budget-1",
      scopeType: "VIRTUAL_KEY",
      window: "DAY",
      onBreach: "BLOCK",
      providerKey: null,
      timezone: null,
      cycleAnchorAt: null,
      lastResetAt: null,
      createdAt: CREATED,
      currentPeriodStartedAt: CREATED,
      resetsAt: CREATED,
      ...fields,
    } as GatewayBudgetResource,
    bucketScopeId: "key-1",
    principalUserId: null,
    groupId: null,
    endUserId: null,
  };
}

function windows(budgets: GatewayResolvedBudget[], endUserId: string | null = null) {
  return realtimeUnreportedWindows({ budgets, providerKey: "provider-1", endUserId, now: NOW }).map(
    ({ since, endUserId: countsFor, modelProviderId }) => ({
      since: since.toString(),
      countsFor,
      ...(modelProviderId ? { modelProviderId } : {}),
    }),
  );
}

describe("what the blocking budgets on a reservation count", () => {
  /** @scenario "Sessions before the budget's period or its creation do not count" */
  it("counts from the start of each budget's period, at most 31 days back", () => {
    expect(windows([budget()])).toEqual([{ since: "2027-03-17T00:00:00Z", countsFor: null }]);
    expect(windows([budget(), budget({ window: "MONTH" })])).toEqual([
      { since: "2027-03-17T00:00:00Z", countsFor: null },
      { since: "2027-03-01T00:00:00Z", countsFor: null },
    ]);
    expect(windows([budget({ window: "TOTAL" })])).toEqual([
      { since: "2027-02-14T10:30:00Z", countsFor: null },
    ]);
  });

  it("counts from the creation of a budget created inside its period", () => {
    const createdAt = Temporal.Instant.from("2027-03-12T15:00:00Z");

    expect(windows([budget({ window: "MONTH", createdAt })])).toEqual([
      { since: "2027-03-12T15:00:00Z", countsFor: null },
    ]);
  });

  it("counts only the provider a budget filters on", () => {
    expect(windows([budget({ providerKey: "provider-1" })])).toEqual([
      { since: "2027-03-17T00:00:00Z", countsFor: null, modelProviderId: "provider-1" },
    ]);
  });

  it("counts from a reset inside the period", () => {
    const reset = Temporal.Instant.from("2027-03-10T09:00:00Z");

    expect(
      windows([budget({ window: "MONTH", lastResetAt: reset, currentPeriodStartedAt: reset })]),
    ).toEqual([{ since: "2027-03-10T09:00:00Z", countsFor: null }]);
  });

  it("counts nothing for a budget that warns or that filters on another provider", () => {
    expect(windows([budget({ onBreach: "WARN" }), budget({ providerKey: "provider-2" })])).toEqual(
      [],
    );
  });

  it("counts one end user's sessions for a budget per end user, beside the key's own", () => {
    expect(
      windows([budget({ window: "MONTH", scopeType: "ATTRIBUTED_USER" }), budget()], "alice"),
    ).toEqual([
      { since: "2027-03-01T00:00:00Z", countsFor: "alice" },
      { since: "2027-03-17T00:00:00Z", countsFor: null },
    ]);
  });

  it("counts from the reset of that end user's own spend", () => {
    const perEndUser = budget({ window: "MONTH", scopeType: "ATTRIBUTED_USER" });
    const bucketResets = [
      {
        budgetId: "budget-1",
        bucketScopeId: "key-1:alice",
        periodStartedAt: Temporal.Instant.from("2027-03-10T09:00:00Z"),
      },
    ];
    const since = (endUserId: string) =>
      realtimeUnreportedWindows({
        budgets: [{ ...perEndUser, bucketScopeId: `key-1:${endUserId}` }],
        providerKey: "provider-1",
        endUserId,
        bucketResets,
        now: NOW,
      }).map((window) => window.since.toString());

    expect(since("alice")).toEqual(["2027-03-10T09:00:00Z"]);
    expect(since("bob")).toEqual(["2027-03-01T00:00:00Z"]);
  });
});
