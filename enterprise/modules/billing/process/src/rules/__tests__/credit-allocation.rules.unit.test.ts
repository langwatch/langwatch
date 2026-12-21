// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Credits pay billable spend rows, oldest usable purchase first (ADR-250 decision 4).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  allocateCredits,
  allocateCreditsByStretch,
  type CreditAllocationPurchase,
  creditAllocationEdgesMs,
  creditBalanceNanoUsdAt,
  creditPurchaseStatusAt,
  creditRowsReadStart,
  creditSpendInWindow,
  type CreditSpendRow,
} from "../credit-allocation.rules.ts";

const DOLLAR = 1_000_000_000;
const DAY_MS = 86_400_000;
const JAN_1 = Date.UTC(2026, 0, 1);
const day = (n: number) => JAN_1 + (n - 1) * DAY_MS;

function purchase(
  overrides: Partial<CreditAllocationPurchase> & { id: string },
): CreditAllocationPurchase {
  const purchasedAtMs = overrides.purchasedAtMs ?? day(1);
  return {
    purchasedAtMs,
    expiresAtMs: Temporal.Instant.fromEpochMilliseconds(purchasedAtMs)
      .toZonedDateTimeISO("UTC")
      .add({ months: 12 }).epochMilliseconds,
    amountNanoUsd: 10 * DOLLAR,
    disputes: [],
    refundedAtMs: null,
    ...overrides,
  };
}

const row = (requestId: string, occurredAtMs: number, costNanoUsd: number): CreditSpendRow => ({
  requestId,
  occurredAtMs,
  costNanoUsd,
});

const paid = (perRow: ReadonlyMap<string, number>) => Object.fromEntries(perRow);

describe("allocateCreditsByStretch", () => {
  describe("given one stretch read whole, or cut at a window's start on the 15th", () => {
    const purchases = [purchase({ id: "a" })];
    const models = "langwatch_models";
    const strict = (id: string, atMs: number, cost: number) => ({
      ...row(id, atMs, cost),
      requestType: "pii_redaction",
    });
    const model = (id: string, atMs: number, cost: number) => ({
      ...row(id, atMs, cost),
      requestType: models,
    });

    /** @scenario "Two meters with different windows never take the same credits twice" */
    it("splits the same $10 between the two types either way", () => {
      const whole = allocateCreditsByStretch({
        purchases,
        rows: [
          model("m-2", day(2), DOLLAR),
          strict("s", day(20), 6 * DOLLAR),
          model("m-21", day(21), 5 * DOLLAR),
        ],
      });
      const cut = allocateCreditsByStretch({
        purchases,
        rows: [
          model("m-2", day(2), DOLLAR),
          strict("s", day(20), 6 * DOLLAR),
          model("m-21-before", day(21), 2 * DOLLAR),
          model("m-21-after", day(21) + 6 * 3_600_000, 3 * DOLLAR),
        ],
      });

      expect(paid(whole.perRow)).toEqual({ "m-2": DOLLAR, s: 6 * DOLLAR, "m-21": 3 * DOLLAR });
      expect(paid(cut.perRow)).toEqual({
        "m-2": DOLLAR,
        s: 6 * DOLLAR,
        "m-21-before": 2 * DOLLAR,
        "m-21-after": DOLLAR,
      });
    });

    /** @scenario "Strict checks and model calls are paid in the order they happened" */
    it("pays a Strict day before a later day of model calls, across both meters", () => {
      const allocated = allocateCreditsByStretch({
        purchases,
        rows: [
          model("m-3", day(3), DOLLAR),
          strict("s-4", day(4), 6 * DOLLAR),
          model("m-10", day(10), 15 * DOLLAR),
        ],
      });

      expect(paid(allocated.perRow)).toEqual({
        "m-3": DOLLAR,
        "s-4": 6 * DOLLAR,
        "m-10": 3 * DOLLAR,
      });
    });

    /** @scenario "On a day with both, Strict checks are paid before that day's model calls" */
    it("pays the day's Strict sum first, though a model call came earlier that day", () => {
      const hour = 3_600_000;
      const allocated = allocateCreditsByStretch({
        purchases,
        rows: [
          model("m-early", day(3) + hour / 6, DOLLAR),
          strict("s", day(3) + hour / 2, 8 * DOLLAR),
          model("m-late", day(3) + 23 * hour, 10 * DOLLAR),
        ],
      });

      expect(paid(allocated.perRow)).toEqual({
        "m-early": DOLLAR,
        s: 8 * DOLLAR,
        "m-late": DOLLAR,
      });
    });
  });
});

describe("allocateCredits", () => {
  describe("given a $10 purchase on the 1st and a $10 purchase on the 3rd", () => {
    const purchases = [
      purchase({ id: "b", purchasedAtMs: day(3) }),
      purchase({ id: "a", purchasedAtMs: day(1) }),
    ];

    /** @scenario "The oldest purchase pays first" */
    it("pays $12 of spend after the 3rd with $10 from the first and $2 from the second", () => {
      const result = allocateCredits({
        purchases,
        rows: [row("r1", day(4), 7 * DOLLAR), row("r2", day(5), 5 * DOLLAR)],
      });

      expect(paid(result.perRow)).toEqual({ r1: 7 * DOLLAR, r2: 5 * DOLLAR });
      expect(result.remainingNanoUsdByPurchase.get("a")).toBe(0);
      expect(result.remainingNanoUsdByPurchase.get("b")).toBe(8 * DOLLAR);
    });
  });

  describe("given a $10 purchase and $4 of spend", () => {
    it("leaves $6 on the purchase after partial use", () => {
      const result = allocateCredits({
        purchases: [purchase({ id: "a" })],
        rows: [row("r1", day(2), 4 * DOLLAR)],
      });

      expect(result.remainingNanoUsdByPurchase.get("a")).toBe(6 * DOLLAR);
      expect(
        creditBalanceNanoUsdAt({ purchases: [purchase({ id: "a" })], ...result, atMs: day(3) }),
      ).toBe(6 * DOLLAR);
    });
  });

  describe("given a purchase with $1 left", () => {
    /** @scenario "A check that costs more than what is left is split" */
    it("pays $1 of a $3 check and leaves the other $2 unpaid by credits", () => {
      const purchases = [purchase({ id: "a", amountNanoUsd: 1 * DOLLAR })];
      const rows = [row("r1", day(2), 3 * DOLLAR)];

      const result = allocateCredits({ purchases, rows });

      expect(paid(result.perRow)).toEqual({ r1: 1 * DOLLAR });
      expect(creditSpendInWindow({ rows, ...result, fromMs: day(1), toMs: day(3) })).toEqual({
        billableNanoUsd: 3 * DOLLAR,
        creditPaidNanoUsd: 1 * DOLLAR,
      });
    });
  });

  describe("given spend beyond the balance", () => {
    /** @scenario "The balance is never shown below $0.00" */
    it("reads a balance of zero, never below", () => {
      const purchases = [purchase({ id: "a", amountNanoUsd: 2 * DOLLAR })];
      const result = allocateCredits({
        purchases,
        rows: [row("r1", day(2), 1 * DOLLAR), row("r2", day(2) + 1, 5 * DOLLAR)],
      });

      expect(creditBalanceNanoUsdAt({ purchases, ...result, atMs: day(3) })).toBe(0);
      expect(result.remainingNanoUsdByPurchase.get("a")).toBe(0);
    });
  });

  describe("given a purchase that expired yesterday with money left", () => {
    const purchases = [
      purchase({ id: "a", purchasedAtMs: day(1), expiresAtMs: day(10), amountNanoUsd: 5 * DOLLAR }),
    ];

    /** @scenario "An expired purchase pays nothing" */
    it("pays none of today's spend and its leftover never counts in the balance", () => {
      const result = allocateCredits({
        purchases,
        rows: [row("r1", day(5), 1 * DOLLAR), row("r2", day(11), 2 * DOLLAR)],
      });

      expect(paid(result.perRow)).toEqual({ r1: 1 * DOLLAR, r2: 0 });
      expect(result.remainingNanoUsdByPurchase.get("a")).toBe(4 * DOLLAR);
      expect(creditBalanceNanoUsdAt({ purchases, ...result, atMs: day(11) })).toBe(0);
    });
  });

  describe("given a purchase whose 12 months end on a date", () => {
    it.each([
      { purchasedOn: Date.UTC(2026, 0, 15), days: 365 },
      { purchasedOn: Date.UTC(2027, 2, 1), days: 366 },
    ])(
      "pays spend on day $days minus a millisecond and none at day $days",
      ({ purchasedOn, days }) => {
        const purchases = [purchase({ id: "a", purchasedAtMs: purchasedOn })];
        const lastMs = purchasedOn + days * DAY_MS;

        const result = allocateCredits({
          purchases,
          rows: [row("before", lastMs - 1, DOLLAR), row("at", lastMs, DOLLAR)],
        });

        expect(purchases[0]?.expiresAtMs).toBe(lastMs);
        expect(paid(result.perRow)).toEqual({ before: DOLLAR, at: 0 });
      },
    );
  });

  describe("given billable spend on the 1st and a purchase on the 2nd", () => {
    /** @scenario "Spend before a purchase is never paid from it" */
    it("pays none of the spend from the 1st", () => {
      const result = allocateCredits({
        purchases: [purchase({ id: "a", purchasedAtMs: day(2) })],
        rows: [row("r1", day(1), DOLLAR), row("r2", day(2), DOLLAR)],
      });

      expect(paid(result.perRow)).toEqual({ r1: 0, r2: DOLLAR });
    });
  });

  describe("given two rows at the same instant and one purchase that covers only one", () => {
    const purchases = [purchase({ id: "a", amountNanoUsd: DOLLAR })];
    const rows = [row("req_b", day(2), DOLLAR), row("req_a", day(2), DOLLAR)];

    /** @scenario "Tied timestamps give the same answer twice" */
    it("pays the row with the lower request id, the same both times and in any input order", () => {
      const first = allocateCredits({ purchases, rows });
      const second = allocateCredits({ purchases, rows: rows.toReversed() });

      expect(paid(first.perRow)).toEqual({ req_a: DOLLAR, req_b: 0 });
      expect(paid(second.perRow)).toEqual(paid(first.perRow));
    });
  });

  describe("given a $10 purchase with $6 left", () => {
    const rows = [row("r1", day(2), 4 * DOLLAR), row("r2", day(6), DOLLAR)];

    /** @scenario "A dispute removes a purchase's remaining credit" */
    it("pays nothing from the dispute on, and the balance drops by $6", () => {
      const disputed = [purchase({ id: "a", disputes: [{ fromMs: day(5), untilMs: null }] })];

      const result = allocateCredits({ purchases: disputed, rows });

      expect(paid(result.perRow)).toEqual({ r1: 4 * DOLLAR, r2: 0 });
      expect(creditBalanceNanoUsdAt({ purchases: disputed, ...result, atMs: day(5) })).toBe(0);
    });

    it("pays nothing from a refund on, for good", () => {
      const refunded = [purchase({ id: "a", refundedAtMs: day(5) })];

      const result = allocateCredits({ purchases: refunded, rows });

      expect(paid(result.perRow)).toEqual({ r1: 4 * DOLLAR, r2: 0 });
      expect(creditBalanceNanoUsdAt({ purchases: refunded, ...result, atMs: day(40) })).toBe(0);
    });
  });

  describe("given a purchase disputed on the 5th and won on the 9th", () => {
    const purchases = [purchase({ id: "a", disputes: [{ fromMs: day(5), untilMs: day(9) }] })];

    /** @scenario "A dispute we win restores the credit from then on" */
    it("pays spend from the 9th and none between the 5th and the 9th", () => {
      const result = allocateCredits({
        purchases,
        rows: [row("r4", day(4), DOLLAR), row("r7", day(7), DOLLAR), row("r9", day(9), DOLLAR)],
      });

      expect(paid(result.perRow)).toEqual({ r4: DOLLAR, r7: 0, r9: DOLLAR });
      expect(creditBalanceNanoUsdAt({ purchases, ...result, atMs: day(7) })).toBe(0);
      expect(creditBalanceNanoUsdAt({ purchases, ...result, atMs: day(9) })).toBe(8 * DOLLAR);
    });
  });

  describe("given a purchase disputed on the 5th, won on the 9th, and charged back again on the 20th", () => {
    const won = purchase({ id: "a", disputes: [{ fromMs: day(5), untilMs: day(9) }] });
    const again = purchase({
      id: "a",
      disputes: [
        { fromMs: day(5), untilMs: day(9) },
        { fromMs: day(20), untilMs: null },
      ],
    });
    const rows = [
      row("r4", day(4), DOLLAR),
      row("r7", day(7), DOLLAR),
      row("r12", day(12), DOLLAR),
      row("r21", day(21), DOLLAR),
    ];

    /** @scenario "A second chargeback after a won dispute stops the purchase again" */
    it("pays nothing from the 20th, and what it paid before the 20th is unchanged", () => {
      const before = allocateCredits({ purchases: [won], rows: rows.slice(0, 3) });

      const result = allocateCredits({ purchases: [again], rows });

      expect(paid(result.perRow)).toEqual({ r4: DOLLAR, r7: 0, r12: DOLLAR, r21: 0 });
      expect(paid(result.perRow)).toMatchObject(paid(before.perRow));
      expect(creditBalanceNanoUsdAt({ purchases: [again], ...result, atMs: day(21) })).toBe(0);
      expect(creditPurchaseStatusAt({ purchase: again, remainingNanoUsd: 8, atMs: day(21) })).toBe(
        "disputed",
      );
    });

    /** @scenario "A second chargeback after a won dispute stops the purchase again" */
    it("splits the spend read at the second dispute, so one sum never spans it", () => {
      const edges = creditAllocationEdgesMs({ purchases: [again], fromMs: day(1), toMs: day(31) });

      expect(edges).toEqual(expect.arrayContaining([day(5), day(9), day(20)]));
      const stretched = allocateCreditsByStretch({
        purchases: [again],
        rows: [row("r19", day(19) + 1, DOLLAR), row("r20", day(20) + 1, DOLLAR)],
      });
      expect(paid(stretched.perRow)).toEqual({ r19: DOLLAR, r20: 0 });
    });

    /** @scenario "A second dispute we win restores the credit from its win" */
    it("pays again from the second win, and nothing between the 20th and the 25th", () => {
      const restored = purchase({
        id: "a",
        disputes: [
          { fromMs: day(5), untilMs: day(9) },
          { fromMs: day(20), untilMs: day(25) },
        ],
      });

      const result = allocateCredits({
        purchases: [restored],
        rows: [...rows, row("r25", day(25), DOLLAR)],
      });

      expect(paid(result.perRow)).toEqual({ r4: DOLLAR, r7: 0, r12: DOLLAR, r21: 0, r25: DOLLAR });
      expect(
        creditAllocationEdgesMs({ purchases: [restored], fromMs: day(1), toMs: day(31) }),
      ).toEqual(expect.arrayContaining([day(20), day(25)]));
    });
  });
});

describe("creditRowsReadStart", () => {
  describe("given no purchase that could pay in the window", () => {
    it("reads nothing", () => {
      expect(creditRowsReadStart({ purchases: [], fromMs: day(1), toMs: day(31) })).toEqual({
        outcome: "none",
      });
      expect(
        creditRowsReadStart({
          purchases: [purchase({ id: "late", purchasedAtMs: day(40) })],
          fromMs: day(1),
          toMs: day(31),
        }),
      ).toEqual({ outcome: "none" });
    });
  });

  describe("given an older purchase that expires inside a newer one's life", () => {
    /** @scenario "A purchase that expired in the window still counts what it paid before" */
    it("reads from the older purchase, so its earlier spend is counted before the newer one pays", () => {
      const older = purchase({
        id: "older",
        purchasedAtMs: day(1),
        expiresAtMs: day(60),
        amountNanoUsd: 5 * DOLLAR,
      });
      const newer = purchase({ id: "newer", purchasedAtMs: day(20) });
      const window = { fromMs: day(70), toMs: day(100) };
      const start = creditRowsReadStart({ purchases: [older, newer], ...window });
      const rows = [
        row("early", day(10), 4 * DOLLAR),
        row("middle", day(30), 3 * DOLLAR),
        row("window", day(75), 1 * DOLLAR),
      ].filter(({ occurredAtMs }) => start.outcome === "from" && occurredAtMs >= start.fromMs);

      const result = allocateCredits({ purchases: [older, newer], rows });

      expect(start).toEqual({ outcome: "from", fromMs: day(1) });
      expect(paid(result.perRow)).toEqual({
        early: 4 * DOLLAR,
        middle: 3 * DOLLAR,
        window: DOLLAR,
      });
      expect(result.remainingNanoUsdByPurchase.get("older")).toBe(0);
      expect(result.remainingNanoUsdByPurchase.get("newer")).toBe(7 * DOLLAR);
    });
  });
});

type StatusCase = {
  state: string;
  purchase: CreditAllocationPurchase;
  remainingNanoUsd: number;
  status: string;
};

describe("creditPurchaseStatusAt", () => {
  /** @scenario "Each purchase shows whether it is active, used, expired, disputed or refunded" */
  it.each<StatusCase>([
    {
      state: "with money left",
      purchase: purchase({ id: "a" }),
      remainingNanoUsd: DOLLAR,
      status: "active",
    },
    { state: "spent", purchase: purchase({ id: "a" }), remainingNanoUsd: 0, status: "used" },
    {
      state: "past its 12 months with money left",
      purchase: purchase({ id: "a", expiresAtMs: day(20) }),
      remainingNanoUsd: DOLLAR,
      status: "expired",
    },
    {
      state: "disputed",
      purchase: purchase({ id: "a", disputes: [{ fromMs: day(20), untilMs: null }] }),
      remainingNanoUsd: DOLLAR,
      status: "disputed",
    },
    {
      state: "refunded",
      purchase: purchase({ id: "a", refundedAtMs: day(20) }),
      remainingNanoUsd: DOLLAR,
      status: "refunded",
    },
    {
      state: "disputed and won",
      purchase: purchase({ id: "a", disputes: [{ fromMs: day(20), untilMs: day(25) }] }),
      remainingNanoUsd: DOLLAR,
      status: "active",
    },
  ])("reads $status for a purchase $state", ({ purchase: bought, remainingNanoUsd, status }) => {
    expect(creditPurchaseStatusAt({ purchase: bought, remainingNanoUsd, atMs: day(30) })).toBe(
      status,
    );
  });
});
