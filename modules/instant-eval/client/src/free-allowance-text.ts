/**
 * How a page words the free allowance, the same wherever it is shown.
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

/** The three models the judge holds the allowance for (ADR-174 decision 8); PII never draws on it. */
export const FREE_ALLOWANCE_LABEL = "Free for Instant, Evals and Judge";

/**
 * What is left, "0.62 of 1.00 USD left": two or three decimals, rounded down, so it is never more
 * than is left and one tiny call does not read as a whole cent gone.
 */
export function freeAllowanceText({
  budgetUsd,
  remainingUsd,
}: {
  budgetUsd: number;
  remainingUsd: number;
}): string {
  const budget = `${budgetUsd.toFixed(2)} USD left`;
  if (remainingUsd <= 0) return `0.00 of ${budget}`;
  if (remainingUsd >= budgetUsd) return `${budgetUsd.toFixed(2)} of ${budget}`;
  // The margin undoes float error (0.29 * 1000) and is far under a nano-dollar, so none is added.
  const thousandths = Math.floor(remainingUsd * 1000 + 1e-9);
  if (thousandths === 0) return `Less than 0.001 of ${budget}`;
  return `${(thousandths / 1000).toFixed(3).replace(/0$/, "")} of ${budget}`;
}
