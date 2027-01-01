/**
 * How a page words the free allowance, the same wherever it is shown.
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

/** The models the judge holds the allowance for (ADR-174 decision 8); PII never draws on it. */
export const FREE_ALLOWANCE_LABEL = "Free for Instant, Evals and Judge";

/** The same models under a monthly maximum, which starts again on the 1st. */
export const MONTHLY_ALLOWANCE_LABEL = "This month for Instant, Evals and Judge";

/** The label of an allowance that was read: one-off, or a monthly maximum. */
export function allowanceLabelOf({ isMonthly }: { isMonthly?: boolean | undefined }): string {
  return isMonthly ? MONTHLY_ALLOWANCE_LABEL : FREE_ALLOWANCE_LABEL;
}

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
  const thousandths = Math.floor(remainingUsd * 1000);
  if (thousandths === 0) return `Less than 0.001 of ${budget}`;
  return `${(thousandths / 1000).toFixed(3).replace(/0$/, "")} of ${budget}`;
}
