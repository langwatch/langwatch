/**
 * @vitest-environment node
 * pii.usage_by_org's fold of gateway's ledger days and data-privacy's tallied usage rows.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { describe, expect, it } from "vitest";

import { foldPiiUsage, type PiiUsageRow } from "../staff-access-pii-usage.rules.ts";

const DAY = Date.UTC(2026, 11, 8);
const NEXT = DAY + 24 * 60 * 60 * 1000;
const NOT_PRESIDIO = ["ok", "held", "financing_capped"];

const row = (
  fields: Partial<PiiUsageRow> & Pick<PiiUsageRow, "organizationId" | "use" | "outcome">,
) => ({
  day: DAY,
  batches: 1,
  texts: 1,
  characters: 100,
  calls: 1,
  heldTexts: 0,
  heldCalls: 0,
  oversizedBatches: 0,
  ...fields,
});

describe("foldPiiUsage", () => {
  /** @scenario "pii.usage_by_org folds the ledger and the tally per organization and day" */
  it("sums each use per organization and day, Strict fallbacks as Presidio, unknown uses left out", () => {
    const fold = foldPiiUsage({
      ledgerDays: [
        {
          day: DAY,
          organizationId: "acme",
          batches: 2,
          texts: 3,
          characters: 9_000,
          freeCharacters: 0,
          priceNanoUsd: 4_500_000,
          costNanoUsd: 300_000,
        },
        {
          day: NEXT,
          organizationId: "globex",
          batches: 1,
          texts: 1,
          characters: 10,
          freeCharacters: 10,
          priceNanoUsd: 0,
          costNanoUsd: 50_000,
        },
      ],
      usage: [
        row({
          organizationId: "acme",
          use: "trace_masking",
          outcome: "ok",
          characters: 9_000,
          calls: 2,
          oversizedBatches: 1,
        }),
        row({
          organizationId: "acme",
          use: "trace_masking",
          outcome: "unplaceable-rebuild",
          characters: 12_000,
          calls: 3,
        }),
        row({
          organizationId: "acme",
          use: "trace_masking",
          outcome: "financing_capped",
          characters: 700,
          calls: 0,
        }),
        row({ organizationId: "acme", use: "evaluator", outcome: "timeout", characters: 40 }),
        row({ organizationId: "acme", use: "guardrail", outcome: "ok", characters: 30 }),
        row({
          organizationId: "acme",
          use: "guardrail",
          outcome: "simple_check",
          batches: 3,
          characters: 90,
        }),
        row({
          organizationId: "acme",
          use: "gateway",
          outcome: "price_not_accepted",
          characters: 20,
        }),
        row({ organizationId: "acme", use: "redact_api", outcome: "ok" }),
        row({
          organizationId: "globex",
          use: "trace_masking",
          outcome: "busy",
          day: NEXT,
          calls: 0,
        }),
      ],
      notPresidio: NOT_PRESIDIO,
    });

    expect(fold.ledger).toEqual({
      batches: 3,
      strings: 4,
      characters: 9_010,
      freeCharacters: 10,
      priceUsd: 0.0045,
      estimatedCostUsd: 0.00035,
    });
    // Stopped at the cap: counted under its reason, never as gone to Presidio.
    expect(fold.traceMasking).toEqual({
      batches: 4,
      strings: 4,
      characters: 21_800,
      calls: 5,
      heldStrings: 0,
      heldCalls: 0,
      oversizedBatches: 1,
      batchesByOutcome: { ok: 1, "unplaceable-rebuild": 1, financing_capped: 1, busy: 1 },
      presidioBatches: 2,
      presidioCharacters: 12_100,
      simpleChecks: 0,
      simpleCheckCharacters: 0,
    });
    expect(fold.evaluator).toMatchObject({
      batches: 1,
      characters: 40,
      batchesByOutcome: { timeout: 1 },
      presidioBatches: 0,
    });
    expect(fold.guardrail).toMatchObject({
      batches: 1,
      characters: 30,
      batchesByOutcome: { ok: 1 },
      simpleChecks: 3,
      simpleCheckCharacters: 90,
    });
    expect(fold.api).toMatchObject({
      batches: 1,
      characters: 20,
      batchesByOutcome: { price_not_accepted: 1 },
      presidioBatches: 0,
    });
    expect(fold.days.map((day) => [day.day, day.organizations])).toEqual([
      [DAY, 1],
      [NEXT, 1],
    ]);
    const acme = fold.organizations.find((org) => org.organizationId === "acme");
    expect(acme?.costNanoUsd).toBe(300_000);
    expect(acme?.days.map((day) => [day.day, day.traceMasking.batches])).toEqual([[DAY, 3]]);
  });

  it("answers zeros and no rows for an empty range", () => {
    const fold = foldPiiUsage({ ledgerDays: [], usage: [], notPresidio: NOT_PRESIDIO });
    expect(fold.days).toEqual([]);
    expect(fold.organizations).toEqual([]);
    expect(fold.ledger.batches).toBe(0);
  });
});
