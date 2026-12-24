// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { describe, expect, it } from "vitest";

import {
  DELIVERED_WINDOW_SECONDS,
  deliveredWindowSecondsOf,
} from "../nurturing-delivered-window.rules.ts";

const DAY_SECONDS = 24 * 60 * 60;
const NOW_MS = Date.parse("2027-03-01T00:00:00.000Z");

const crossing = (periodEnd?: string | null): NurturingSignal => ({
  kind: "key_budget_threshold",
  sourceEventId: "budget-1:threshold_crossed:0:vk_1",
  tenantId: "project-1",
  occurredAt: NOW_MS,
  userId: "user-1",
  organizationId: "org-1",
  virtualKeyId: "vk_1",
  keyName: "key",
  limitUsd: 100,
  spentUsd: 84.5,
  reached: false,
  onBreach: "warn",
  window: "month",
  scopeType: "virtual_key",
  periodEnd,
});

const windowOf = (signal: NurturingSignal) => deliveredWindowSecondsOf({ signal, nowMs: NOW_MS });

describe("deliveredWindowSecondsOf", () => {
  describe("when a key budget's period ends beyond the delivered window", () => {
    it("holds the claim to a day past the end", () => {
      expect(windowOf(crossing("2027-03-31T00:00:00.000Z"))).toEqual({
        kind: "expires",
        seconds: 31 * DAY_SECONDS,
      });
    });
  });

  describe("when the period ends soon, has ended or was never named", () => {
    it("holds the claim for the delivered window", () => {
      for (const end of ["2027-03-02T00:00:00.000Z", "2027-02-01T00:00:00.000Z", undefined]) {
        expect(windowOf(crossing(end))).toEqual({
          kind: "expires",
          seconds: DELIVERED_WINDOW_SECONDS,
        });
      }
    });
  });

  describe("when the budget's window never rolls", () => {
    it("never expires the claim", () => {
      expect(windowOf(crossing(null))).toEqual({ kind: "never" });
    });
  });
});
