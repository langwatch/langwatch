/**
 * What a day of `pii.readAround` would read and cost, counted without calling the model.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { piiRedactionPriceNanoUsd } from "./pii-redaction-spend.rules.ts";

export type ReadAroundCounts = Readonly<{
  /** Characters of the whole texts, which the model or Presidio reads without the setting. */
  wholeCharacters: number;
  windows: number;
  /** Characters inside the windows as sent, repeats included: what the customer is billed. */
  characters: number;
  /** Of those, the ones a batch holds once: the most the model is called on. */
  distinctCharacters: number;
  /** Characters of texts the search had no time for, which are masked without the model. */
  unsearchedCharacters: number;
}>;

export const NO_READ_AROUND_COUNTS: ReadAroundCounts = {
  wholeCharacters: 0,
  windows: 0,
  characters: 0,
  distinctCharacters: 0,
  unsearchedCharacters: 0,
};

/** What the model has cost us per million characters: long calls, and the dearest day seen. */
const COST_NANO_USD_PER_CHARACTER = { low: 730, high: 1_100 } as const;

export type ReadAroundEstimate = ReadAroundCounts &
  Readonly<{
    day: string;
    ourCostLowNanoUsd: number;
    ourCostHighNanoUsd: number;
    customerPriceNanoUsd: number;
  }>;

/** Our cost leaves out what kept answers would save across batches, so it is an upper estimate. */
export function readAroundEstimateOf({
  day,
  counts,
}: {
  day: string;
  counts: ReadAroundCounts;
}): ReadAroundEstimate {
  return {
    day,
    ...counts,
    ourCostLowNanoUsd: counts.distinctCharacters * COST_NANO_USD_PER_CHARACTER.low,
    ourCostHighNanoUsd: counts.distinctCharacters * COST_NANO_USD_PER_CHARACTER.high,
    customerPriceNanoUsd: piiRedactionPriceNanoUsd({ characters: counts.characters, free: false }),
  };
}

export function addedCounts(first: ReadAroundCounts, second: ReadAroundCounts): ReadAroundCounts {
  return {
    wholeCharacters: first.wholeCharacters + second.wholeCharacters,
    windows: first.windows + second.windows,
    characters: first.characters + second.characters,
    distinctCharacters: first.distinctCharacters + second.distinctCharacters,
    unsearchedCharacters: first.unsearchedCharacters + second.unsearchedCharacters,
  };
}
