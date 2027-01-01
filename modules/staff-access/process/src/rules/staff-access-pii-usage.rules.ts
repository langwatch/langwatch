/**
 * Pure folding for `pii.usage_by_org`: the model's ledger days and data-privacy's tallied usage
 * rows summed per day and organization (ADR-202 platform functions).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { PII_SIMPLE_CHECK_OUTCOME } from "@langwatch/data-privacy-contract";

import { plainWordOf } from "./staff-access-platform-function.rules.ts";

const NANO_USD_PER_USD = 1_000_000_000;

/** One organization's ledger figures on one UTC day, as gateway reads them. */
export type PiiLedgerDay = Readonly<{
  day: number;
  organizationId: string;
  batches: number;
  texts: number;
  characters: number;
  freeCharacters: number;
  priceNanoUsd: number;
  costNanoUsd: number;
}>;

/** One tallied usage row, as data-privacy reads it. */
export type PiiUsageRow = Readonly<{
  day: number;
  organizationId: string;
  use: string;
  outcome: string;
  batches: number;
  texts: number;
  characters: number;
  calls: number;
  heldTexts: number;
  heldCalls: number;
  oversizedBatches: number;
}>;

type LedgerSums = {
  batches: number;
  strings: number;
  characters: number;
  freeCharacters: number;
  priceNanoUsd: number;
  costNanoUsd: number;
};

type TalliedSums = {
  batches: number;
  strings: number;
  characters: number;
  calls: number;
  heldStrings: number;
  heldCalls: number;
  oversizedBatches: number;
  batchesByOutcome: Record<string, number>;
  presidioBatches: number;
  presidioCharacters: number;
  simpleChecks: number;
  simpleCheckCharacters: number;
};

/** Which figures each tallied use adds to. */
const FIGURES_OF_USE = {
  trace_masking: "traceMasking",
  evaluator: "evaluator",
  guardrail: "guardrail",
  gateway: "api",
} as const;
type KnownUse = keyof typeof FIGURES_OF_USE;
type UseSums = Record<(typeof FIGURES_OF_USE)[KnownUse], TalliedSums>;

/** The groups of figures one day, one organization or the whole range carries. */
type PiiSums = { ledger: LedgerSums } & UseSums;

export type PiiLedgerFigures = Omit<LedgerSums, "priceNanoUsd" | "costNanoUsd"> & {
  priceUsd: number;
  estimatedCostUsd: number;
};
export type PiiFigures = { ledger: PiiLedgerFigures } & UseSums;

export type PiiUsageFold = PiiFigures & {
  days: (PiiFigures & { day: number; organizations: number })[];
  organizations: (PiiFigures & {
    organizationId: string;
    /** Our estimated cost in nano-USD, for ordering. */
    costNanoUsd: number;
    days: (PiiFigures & { day: number })[];
  })[];
};

function emptyTallied(): TalliedSums {
  return {
    batches: 0,
    strings: 0,
    characters: 0,
    calls: 0,
    heldStrings: 0,
    heldCalls: 0,
    oversizedBatches: 0,
    batchesByOutcome: {},
    presidioBatches: 0,
    presidioCharacters: 0,
    simpleChecks: 0,
    simpleCheckCharacters: 0,
  };
}

function emptySums(): PiiSums {
  return {
    ledger: {
      batches: 0,
      strings: 0,
      characters: 0,
      freeCharacters: 0,
      priceNanoUsd: 0,
      costNanoUsd: 0,
    },
    traceMasking: emptyTallied(),
    evaluator: emptyTallied(),
    guardrail: emptyTallied(),
    api: emptyTallied(),
  };
}

function addLedger({ sums, row }: { sums: PiiSums; row: PiiLedgerDay }): void {
  const ledger = sums.ledger;
  ledger.batches += row.batches;
  ledger.strings += row.texts;
  ledger.characters += row.characters;
  ledger.freeCharacters += row.freeCharacters;
  ledger.priceNanoUsd += row.priceNanoUsd;
  ledger.costNanoUsd += row.costNanoUsd;
}

function isKnownUse(use: string): use is KnownUse {
  return Object.hasOwn(FIGURES_OF_USE, use);
}

/** Adds a usage row to its use's sums; a use this read does not know is left out. */
function addUsage({
  sums,
  row,
  notPresidio,
}: {
  sums: PiiSums;
  row: PiiUsageRow;
  notPresidio: readonly string[];
}): void {
  if (!isKnownUse(row.use)) return;
  const tallied = sums[FIGURES_OF_USE[row.use]];
  // Its refusal by the model is a row of its own already, so it adds to no other figure.
  if (row.outcome === PII_SIMPLE_CHECK_OUTCOME) {
    tallied.simpleChecks += row.batches;
    tallied.simpleCheckCharacters += row.characters;
    return;
  }
  tallied.batches += row.batches;
  tallied.strings += row.texts;
  tallied.characters += row.characters;
  tallied.calls += row.calls;
  tallied.heldStrings += row.heldTexts;
  tallied.heldCalls += row.heldCalls;
  tallied.oversizedBatches += row.oversizedBatches;
  const outcome = plainWordOf(row.outcome);
  tallied.batchesByOutcome[outcome] = (tallied.batchesByOutcome[outcome] ?? 0) + row.batches;
  if (row.use === "trace_masking" && !notPresidio.includes(row.outcome)) {
    tallied.presidioBatches += row.batches;
    tallied.presidioCharacters += row.characters;
  }
}

function figuresOf(sums: PiiSums): PiiFigures {
  const { ledger: ledgerSums, ...uses } = sums;
  const { priceNanoUsd, costNanoUsd, ...ledger } = ledgerSums;
  return {
    ledger: {
      ...ledger,
      priceUsd: priceNanoUsd / NANO_USD_PER_USD,
      estimatedCostUsd: costNanoUsd / NANO_USD_PER_USD,
    },
    ...uses,
  };
}

/**
 * Ledger days and usage rows summed for the whole range, per day across organizations, and per
 * organization with its own days, oldest day first and organizations most estimated cost first.
 */
export function foldPiiUsage({
  ledgerDays,
  usage,
  notPresidio,
}: {
  ledgerDays: readonly PiiLedgerDay[];
  usage: readonly PiiUsageRow[];
  /** The outcomes of a Strict batch that never went to Presidio. */
  notPresidio: readonly string[];
}): PiiUsageFold {
  const total = emptySums();
  const days = new Map<number, { sums: PiiSums; organizations: Set<string> }>();
  const organizations = new Map<string, { sums: PiiSums; days: Map<number, PiiSums> }>();
  const touch = ({ day, organizationId }: { day: number; organizationId: string }) => {
    const dayEntry = days.get(day) ?? { sums: emptySums(), organizations: new Set<string>() };
    dayEntry.organizations.add(organizationId);
    days.set(day, dayEntry);
    const org = organizations.get(organizationId) ?? { sums: emptySums(), days: new Map() };
    organizations.set(organizationId, org);
    const orgDay = org.days.get(day) ?? emptySums();
    org.days.set(day, orgDay);
    return [total, dayEntry.sums, org.sums, orgDay];
  };
  for (const row of ledgerDays) {
    for (const sums of touch(row)) addLedger({ sums, row });
  }
  for (const row of usage) {
    for (const sums of touch(row)) addUsage({ sums, row, notPresidio });
  }
  return {
    ...figuresOf(total),
    days: [...days.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([day, entry]) => ({
        day,
        organizations: entry.organizations.size,
        ...figuresOf(entry.sums),
      })),
    organizations: [...organizations.entries()].map(([organizationId, org]) => ({
      organizationId,
      costNanoUsd: org.sums.ledger.costNanoUsd,
      ...figuresOf(org.sums),
      days: [...org.days.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(([day, sums]) => ({ day, ...figuresOf(sums) })),
    })),
  };
}
