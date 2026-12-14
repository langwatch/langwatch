/** Cents the allowance still holds, never rounded up past what is left. */
function wholeCentsOf({ usd }: { usd: number }): number {
  return Math.floor(usd * 100 + 1e-9);
}

/** What is left of the free allowance, without a false 0.00 or a used allowance read as whole. */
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
  const cents = wholeCentsOf({ usd: remainingUsd });
  if (cents === 0) return `Less than 0.01 of ${budget}`;
  return `${(cents / 100).toFixed(2)} of ${budget}`;
}
