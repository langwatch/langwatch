export type RateOfItems = {
  /** A pass rate in percent. */
  rate: number;
  /** Items the rate was decided over. */
  items: number;
};

/**
 * Whether two pass rates differ by no more than noise: identical, or inside the 95% interval of
 * the difference of two independent proportions. Identical rates are tied also at 0% and 100%,
 * where the standard error is zero; differing rates with a zero error (100% against 0%) are a gap.
 */
export function gapIsNoise({ a, b }: { a: RateOfItems; b: RateOfItems }): boolean {
  const pa = a.rate / 100;
  const pb = b.rate / 100;
  const standardError = Math.sqrt(
    (pa * (1 - pa)) / Math.max(a.items, 1) + (pb * (1 - pb)) / Math.max(b.items, 1),
  );
  return pa === pb || Math.abs(pa - pb) < 1.96 * standardError;
}
