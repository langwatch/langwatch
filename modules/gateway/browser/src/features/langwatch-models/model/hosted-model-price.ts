import type { LangWatchHostedListedPrice } from "@langwatch/model-provider-contract";
import { Temporal } from "@langwatch/time";

/** One amount of a listed price; a price by input size has one for each step. */
export type HostedModelAmount = Readonly<{
  amount: string;
  /** The calls it covers, where the price goes by input size. */
  covers?: string;
  /** Shown only while calls are not charged this yet. */
  starts?: string;
}>;

export type HostedModelPrice = Readonly<{
  amounts: readonly HostedModelAmount[];
  /** What every amount is per, and whether output is in it. */
  per: string;
}>;

type TokenPrice = Extract<LangWatchHostedListedPrice, { unit: "tokens" }>;
type PriceTier = NonNullable<TokenPrice["tiers"]>[number];

/** Two decimals at least, more where the price needs them: 0.50, 0.0546. */
function usdOf({ value }: { value: number }): string {
  const decimals = String(value).split(".")[1]?.length ?? 0;
  return `${value.toFixed(Math.max(2, decimals))} USD`;
}

function coversOf({ from, below }: { from?: number | undefined; below?: number | undefined }) {
  const bounds = [
    ...(from === undefined ? [] : [`from ${from.toLocaleString("en-US")}`]),
    ...(below === undefined ? [] : [`under ${below.toLocaleString("en-US")}`]),
  ];
  return `${bounds.join(", ")} input tokens`;
}

function startsOf({ tier, today }: { tier: PriceTier; today: string }): { starts?: string } {
  if (tier.chargedFrom === undefined || tier.chargedFrom <= today) return {};
  const day = Temporal.PlainDate.from(tier.chargedFrom).toLocaleString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return { starts: `Starts ${day}. Costs less until then.` };
}

/**
 * A listed price in plain words. `today` is a UTC day, `2026-12-15`: a step listed ahead of the
 * day it is charged from says when it starts, so the card never claims it is charged already.
 */
export function hostedModelPriceOf({
  price,
  today,
}: {
  price: LangWatchHostedListedPrice;
  today: string;
}): HostedModelPrice {
  if (price.unit === "characters") {
    return { amounts: [{ amount: usdOf({ value: price.usdPer1M }) }], per: "Per 1M characters" };
  }
  const output =
    price.outputUsdPer1M === 0
      ? "output included"
      : `plus ${usdOf({ value: price.outputUsdPer1M })} per 1M output tokens`;
  return {
    amounts: price.tiers?.map((tier, index, tiers) => ({
      amount: usdOf({ value: tier.inputUsdPer1M }),
      covers: coversOf({ from: tiers[index - 1]?.belowInputTokens, below: tier.belowInputTokens }),
      ...startsOf({ tier, today }),
    })) ?? [{ amount: usdOf({ value: price.inputUsdPer1M }) }],
    per: `${price.isAverage ? "Average per" : "Per"} 1M input tokens, ${output}`,
  };
}
