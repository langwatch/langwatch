import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";

/** Two decimals at least, more where the price needs them: 0.50, 0.0546, 0.13. */
function amountText({ value }: { value: number }): string {
  const decimals = String(value).split(".")[1]?.length ?? 0;
  return value.toFixed(Math.max(2, decimals));
}

/** A listed price in plain words, saying so where it is an average rather than a rate. */
export function hostedModelPriceText({ model }: { model: LangWatchHostedModel }): string {
  const price = model.listedPrice;
  if (price.unit === "characters")
    return `${amountText({ value: price.usdPer1M })} USD per 1M characters`;
  if (price.isAverage) {
    return `About ${amountText({ value: price.inputUsdPer1M })} / ${amountText({ value: price.outputUsdPer1M })} USD, average per 1M input / output tokens`;
  }
  const output =
    price.outputUsdPer1M === 0
      ? "output free"
      : `${amountText({ value: price.outputUsdPer1M })} USD per 1M output tokens`;
  return `${amountText({ value: price.inputUsdPer1M })} USD per 1M input tokens, ${output}`;
}
