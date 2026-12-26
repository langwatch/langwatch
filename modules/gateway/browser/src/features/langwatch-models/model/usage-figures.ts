const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat("en-GB");

/** What a model's volume was: "1.2M input tokens" or "96,100 characters". */
export function volumeText({
  volume,
}: {
  volume: Readonly<{ unit: "input_tokens" | "characters"; amount: number }>;
}): string {
  if (volume.unit === "characters") return `${WHOLE.format(volume.amount)} characters`;
  return `${COMPACT.format(volume.amount)} input tokens`;
}

export function callsText({ calls }: { calls: number }): string {
  return WHOLE.format(calls);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "5 Oct" for a `YYYY-MM-DD` UTC day; a text that is not a day is returned as it came. */
export function dayTickText({ day }: { day: string }): string {
  const [, month, date] = day.split("-");
  const name = MONTHS[Number(month) - 1];
  if (name === void 0 || date === void 0) return day;
  return `${Number(date)} ${name}`;
}

const SMALLEST_SHOWN_USD = 0.000001;

const SMALL_AMOUNT = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 6,
  maximumFractionDigits: 6,
});
const LARGE_AMOUNT = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
// Two to four decimals, so rows of a few cents still add up to the total next to them.
const CENTS_AMOUNT = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/**
 * From a dollar up, exactly two decimals; from a cent to a dollar up to four, so the rows of a
 * table add up to its total; below a cent six keep small spends comparable.
 */
function amountFormatOf({ usd }: { usd: number }): Intl.NumberFormat {
  const size = Math.abs(usd);
  if (usd === 0 || size >= 1) return LARGE_AMOUNT;
  return size >= 0.01 ? CENTS_AMOUNT : SMALL_AMOUNT;
}

/** A dollar amount without its currency, for a column or axis that names USD once. */
export function usdAmountText({ usd }: { usd: number }): string {
  // A spend below the precision must not read as nothing.
  if (usd > 0 && usd < SMALLEST_SHOWN_USD)
    return `< ${amountFormatOf({ usd: SMALLEST_SHOWN_USD }).format(SMALLEST_SHOWN_USD)}`;
  return amountFormatOf({ usd }).format(usd);
}

/**
 * A dollar amount in the one written form of both pages: "0.62 USD".
 * Amounts below a cent show six digits.
 */
export function usdText({ usd }: { usd: number }): string {
  return `${usdAmountText({ usd })} USD`;
}

const AXIS = new Intl.NumberFormat("en-GB", { notation: "compact", maximumSignificantDigits: 3 });

/** A short axis label: no currency. Significant digits keep tiny ticks apart, never a false 0. */
export function usdAxisText({ usd }: { usd: number }): string {
  return AXIS.format(usd);
}
