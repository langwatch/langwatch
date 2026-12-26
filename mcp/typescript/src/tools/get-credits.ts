import { getCredits } from "../langwatch-api-models.ts";
import { LangWatchApiError } from "../langwatch-api.ts";

const usd = (value: number): string => `$${Number(value.toFixed(4))}`;

const NEEDS_ORGANIZATION_VIEW =
  "This key cannot read the organization's credits: it needs the organization:view permission at the organization. Use an organization API key, or a key whose role grants it.";

/** Handles platform_get_credits: the balance, who pays, auto top-up and its monthly limit. */
export async function handleGetCredits(): Promise<string> {
  let credits;
  try {
    credits = await getCredits();
  } catch (error) {
    if (error instanceof LangWatchApiError && error.status === 403) return NEEDS_ORGANIZATION_VIEW;
    throw error;
  }
  if (!credits.available) return "Credits are not available on this install.";

  const { autoTopUp } = credits;
  const topUp =
    autoTopUp.status === "on"
      ? `on, adds ${usd(autoTopUp.amountUsd ?? 0)} when the balance falls below ${usd(autoTopUp.thresholdUsd ?? 0)}`
      : autoTopUp.status;
  const limit = autoTopUp.monthlyLimitUsd === null ? "none" : usd(autoTopUp.monthlyLimitUsd);
  return [
    "# Credits\n",
    `**Balance**: ${usd(credits.balanceUsd)}${credits.runningLow ? " (running low)" : ""}`,
    `**Paid by**: ${credits.payer}, ${usd(credits.spentFromCreditsThisMonthUsd)} spent from credits this month`,
    `**Auto top-up**: ${topUp}`,
    `**Monthly limit**: ${limit}, ${usd(autoTopUp.chargedThisMonthUsd)} charged this month${autoTopUp.limitReached ? " (limit reached)" : ""}`,
  ].join("\n");
}
