const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** What a judge costs per 1,000 judged traces, from its estimated cost per call. */
export function pricePerThousand(costPerCallUsd: number | null): string | undefined {
  if (costPerCallUsd === null) return undefined;
  const perThousand = costPerCallUsd * 1000;
  if (perThousand > 0 && perThousand < 0.01) return "under $0.01 per 1,000";
  return `${USD.format(perThousand)} per 1,000`;
}
