/**
 * The PII redaction meter's monthly total: read across the organization's projects, bounded to
 * the month and to the organization's acceptance of the price, and skipped rather than zeroed
 * when there is no ledger.
 * @see modules/data-privacy/specs/pii-redaction-billing.feature
 */

import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { CreditSpendInWindow } from "../credit-balance.service.ts";
import { PiiRedactionSpendQueryService } from "../pii-redaction-spend-query.service.ts";

function utcMs(date: string): number {
  return Temporal.PlainDate.from(date).toZonedDateTime("UTC").epochMilliseconds;
}

const instantMs = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;

function serviceWith({
  nanoUsd = 0,
  isSpendSourceAvailable = true,
  acceptedAtMs = utcMs("2026-01-15"),
  credits = { outcome: "no_credits" },
}: {
  nanoUsd?: number;
  isSpendSourceAvailable?: boolean;
  acceptedAtMs?: number | null;
  credits?: CreditSpendInWindow;
} = {}) {
  const sumSpendNanoUsdByRequestType = vi.fn(async () => nanoUsd);
  const acceptanceReads: string[] = [];
  const creditReads: { organizationId: string; fromMs: number; toMs: number }[] = [];
  return {
    sumSpendNanoUsdByRequestType,
    acceptanceReads,
    creditReads,
    service: PiiRedactionSpendQueryService.create({
      isSpendSourceAvailable: () => isSpendSourceAvailable,
      listProjectIds: async () => ["proj_1", "proj_2"],
      findPiiRedactionModelAcceptedAtMs: async ({ organizationId }) => {
        acceptanceReads.push(organizationId);
        return acceptedAtMs;
      },
      sumSpendNanoUsdByRequestType,
      findCreditSpendInWindow: async (input) => {
        creditReads.push(input);
        return credits;
      },
    }),
  };
}

describe("given an organization whose two projects spent 1.10 dollars on PII redaction in February", () => {
  /** @scenario "The spend is read across every project of the organization" */
  it("sums the pii_redaction rows of every project in the month, in meter units", async () => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({ nanoUsd: 1_100_000_000 });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: null,
    });

    expect(result).toEqual({ outcome: "counted", total: 11_000, fromMs: utcMs("2026-02-01") });
    expect(sumSpendNanoUsdByRequestType).toHaveBeenCalledWith({
      tenantIds: ["proj_1", "proj_2"],
      requestType: "pii_redaction",
      fromMs: utcMs("2026-02-01"),
      toMs: utcMs("2026-03-01"),
    });
  });

  /** @scenario "A PII redaction line added mid-month bills only from that moment" */
  it("reads from the moment the PII redaction line was added when that is later", async () => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({ nanoUsd: 500_000_000 });
    const lineAddedAtMs = Date.UTC(2026, 1, 10, 9);

    await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: lineAddedAtMs,
    });

    expect(sumSpendNanoUsdByRequestType).toHaveBeenCalledWith(
      expect.objectContaining({ fromMs: lineAddedAtMs, toMs: utcMs("2026-03-01") }),
    );
  });
});

describe("given an organization whose admin accepted the price during the month", () => {
  /** @scenario "An organization that accepted the price is billed only from the moment it accepted" */
  it("reads the ledger from the moment of acceptance to the month's end", async () => {
    const acceptedAtMs = instantMs("2026-02-10T09:30:00Z");
    const { service, sumSpendNanoUsdByRequestType, acceptanceReads } = serviceWith({
      nanoUsd: 500_000_000,
      acceptedAtMs,
    });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: null,
    });

    expect(result).toEqual({ outcome: "counted", total: 5_000, fromMs: acceptedAtMs });
    expect(acceptanceReads).toEqual(["org_1"]);
    expect(sumSpendNanoUsdByRequestType).toHaveBeenCalledWith({
      tenantIds: ["proj_1", "proj_2"],
      requestType: "pii_redaction",
      fromMs: acceptedAtMs,
      toMs: utcMs("2026-03-01"),
    });
  });
});

describe("given a PII redaction line and an acceptance on different days of the month", () => {
  /** @scenario "The PII redaction month starts at the later of its price line and the acceptance" */
  it.each([
    { order: "line on the 3rd, acceptance on the 10th", lineAt: 3, acceptedAt: 10 },
    { order: "acceptance on the 3rd, line on the 10th", lineAt: 10, acceptedAt: 3 },
  ])("reads the ledger from the 10th, $order", async ({ lineAt, acceptedAt }) => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({
      nanoUsd: 200_000_000,
      acceptedAtMs: Date.UTC(2026, 1, acceptedAt, 9),
    });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: Date.UTC(2026, 1, lineAt, 9),
    });

    expect(result).toEqual({ outcome: "counted", total: 2_000, fromMs: Date.UTC(2026, 1, 10, 9) });
    expect(sumSpendNanoUsdByRequestType).toHaveBeenCalledWith(
      expect.objectContaining({ fromMs: Date.UTC(2026, 1, 10, 9), toMs: utcMs("2026-03-01") }),
    );
  });
});

describe("given an organization whose admin never accepted the price", () => {
  /** @scenario "An organization that never accepted the price reports no PII redaction spend" */
  it("counts nothing and never reads the ledger", async () => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({
      nanoUsd: 1_100_000_000,
      acceptedAtMs: null,
    });

    expect(
      await service.queryPiiRedactionSpendTotal({
        organizationId: "org_1",
        billingMonth: "2026-02",
        usageBilledSinceMs: null,
      }),
    ).toEqual({ outcome: "counted", total: 0, fromMs: utcMs("2026-03-01") });
    expect(sumSpendNanoUsdByRequestType).not.toHaveBeenCalled();
  });
});

describe("given an organization whose admin accepted the price after the month ended", () => {
  /** @scenario "A month that ended before the organization accepted reports no PII redaction spend" */
  it.each([
    { when: "at the next month's first instant", acceptedAtMs: utcMs("2026-03-01") },
    { when: "later still", acceptedAtMs: instantMs("2026-03-05T12:00:00Z") },
  ])(
    "counts nothing for the month, accepted $when, and never reads the ledger",
    async ({ acceptedAtMs }) => {
      const { service, sumSpendNanoUsdByRequestType } = serviceWith({
        nanoUsd: 1_100_000_000,
        acceptedAtMs,
      });

      expect(
        await service.queryPiiRedactionSpendTotal({
          organizationId: "org_1",
          billingMonth: "2026-02",
          usageBilledSinceMs: null,
        }),
      ).toEqual({ outcome: "counted", total: 0, fromMs: utcMs("2026-03-01") });
      expect(sumSpendNanoUsdByRequestType).not.toHaveBeenCalled();
    },
  );
});

describe("given a deployment with no spend ledger", () => {
  it("answers unavailable rather than a zero it never read", async () => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({
      isSpendSourceAvailable: false,
    });

    expect(
      await service.queryPiiRedactionSpendTotal({
        organizationId: "org_1",
        billingMonth: "2026-02",
        usageBilledSinceMs: null,
      }),
    ).toEqual({ outcome: "unavailable" });
    expect(sumSpendNanoUsdByRequestType).not.toHaveBeenCalled();
  });
});

describe("given an organization with credits that paid part of February", () => {
  it("bills the billable spend minus what credits paid, from the same rows, and sums nothing", async () => {
    const { service, sumSpendNanoUsdByRequestType, creditReads } = serviceWith({
      nanoUsd: 9_000_000_000,
      credits: {
        outcome: "allocated",
        billableNanoUsd: 5_000_000_000,
        creditPaidNanoUsd: 3_000_000_000,
      },
    });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: null,
    });

    expect(result).toEqual({ outcome: "counted", total: 20_000, fromMs: utcMs("2026-02-01") });
    expect(creditReads).toEqual([
      {
        organizationId: "org_1",
        requestType: "pii_redaction",
        fromMs: utcMs("2026-02-01"),
        toMs: utcMs("2026-03-01"),
      },
    ]);
    expect(sumSpendNanoUsdByRequestType).not.toHaveBeenCalled();
  });

  it("converts to meter units only after subtracting, so a fraction is never billed twice", async () => {
    const { service } = serviceWith({
      nanoUsd: 150_000,
      credits: { outcome: "allocated", billableNanoUsd: 150_000, creditPaidNanoUsd: 60_000 },
    });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: null,
    });

    expect(result).toMatchObject({ outcome: "counted", total: 0 });
  });
});

describe("given an organization that never bought credits", () => {
  /** @scenario "An organisation that never bought credits reads no spend rows" */
  it("sums the ledger as before", async () => {
    const { service, sumSpendNanoUsdByRequestType } = serviceWith({ nanoUsd: 1_100_000_000 });

    const result = await service.queryPiiRedactionSpendTotal({
      organizationId: "org_1",
      billingMonth: "2026-02",
      usageBilledSinceMs: null,
    });

    expect(result).toMatchObject({ outcome: "counted", total: 11_000 });
    expect(sumSpendNanoUsdByRequestType).toHaveBeenCalledOnce();
  });
});
