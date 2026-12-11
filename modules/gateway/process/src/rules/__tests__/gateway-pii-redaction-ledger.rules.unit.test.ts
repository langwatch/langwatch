/**
 * @vitest-environment node
 * The PII redaction ledger read's sums: one row's figures from its metadata, summed per day.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { describe, expect, it } from "vitest";

import { piiLedgerDayOf, summedPiiLedgerDays } from "../gateway-pii-redaction-ledger.rules.ts";

const DAY = Date.UTC(2026, 11, 8);
const metadata = (figures: { cost_usd: number; characters: number; texts: number }) =>
  JSON.stringify({ pii_redaction: figures });

describe("piiLedgerDayOf", () => {
  it("reads the characters, texts and our cost from the metadata, on the row's UTC day", () => {
    expect(
      piiLedgerDayOf({
        organizationId: "acme",
        occurredAtMs: DAY + 5_000,
        priceNanoUsd: 500_000,
        metadata: metadata({ cost_usd: 0.000093534, characters: 1_000, texts: 2 }),
      }),
    ).toEqual({
      day: DAY,
      organizationId: "acme",
      batches: 1,
      texts: 2,
      characters: 1_000,
      freeCharacters: 0,
      priceNanoUsd: 500_000,
      costNanoUsd: 93_534,
    });
  });

  it("counts a row priced at zero as free characters", () => {
    const row = piiLedgerDayOf({
      organizationId: "acme",
      occurredAtMs: DAY,
      priceNanoUsd: 0,
      metadata: metadata({ cost_usd: 0, characters: 300, texts: 1 }),
    });
    expect(row.freeCharacters).toBe(300);
  });

  it("counts a row with unreadable metadata as a batch with no sizes", () => {
    const row = piiLedgerDayOf({
      organizationId: "acme",
      occurredAtMs: DAY,
      priceNanoUsd: 7,
      metadata: "not json",
    });
    expect(row).toMatchObject({ batches: 1, texts: 0, characters: 0, costNanoUsd: 0 });
  });
});

describe("summedPiiLedgerDays", () => {
  it("sums rows of one organization and day, oldest day first, then by organization", () => {
    const row = (organizationId: string, day: number) =>
      piiLedgerDayOf({
        organizationId,
        occurredAtMs: day,
        priceNanoUsd: 100,
        metadata: metadata({ cost_usd: 0.000000001, characters: 10, texts: 1 }),
      });
    const days = summedPiiLedgerDays([
      row("globex", DAY + 86_400_000),
      row("globex", DAY),
      row("acme", DAY),
      row("acme", DAY + 1),
    ]);
    expect(
      days.map((d) => [d.day, d.organizationId, d.batches, d.characters, d.priceNanoUsd]),
    ).toEqual([
      [DAY, "acme", 2, 20, 200],
      [DAY, "globex", 1, 10, 100],
      [DAY + 86_400_000, "globex", 1, 10, 100],
    ]);
  });
});
