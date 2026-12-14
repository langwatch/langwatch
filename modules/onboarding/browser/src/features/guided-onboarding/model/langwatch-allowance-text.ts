/**
 * The one line about the free allowance on the LangWatch panel, or none: shown only while the
 * organization has something left, and never typed as a fixed number.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */

export interface FreeEvalsAllowance {
  budgetUsd: number;
  remainingUsd: number;
}

const SUFFIX = "for evals inside LangWatch.";

function plain({ usd }: { usd: number }): string {
  return usd.toFixed(2).replace(/\.00$/, "");
}

export function allowanceLine(allowance: FreeEvalsAllowance | null): string | null {
  if (!allowance) return null;
  const { budgetUsd, remainingUsd } = allowance;
  if (!(remainingUsd > 0)) return null;
  if (remainingUsd >= budgetUsd) return `${plain({ usd: budgetUsd })} USD free ${SUFFIX}`;
  const cents = Math.floor(remainingUsd * 100 + 1e-9);
  if (cents === 0) return `Less than 0.01 USD left ${SUFFIX}`;
  return `${(cents / 100).toFixed(2)} USD left ${SUFFIX}`;
}
