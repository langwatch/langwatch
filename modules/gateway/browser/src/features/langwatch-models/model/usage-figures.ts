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

const USD = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "USD",
  currencyDisplay: "code",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** A dollar amount for a tooltip or a sentence: "USD 0.62". Small amounts keep their digits. */
export function usdText({ usd }: { usd: number }): string {
  return USD.format(usd).replace(/\s/g, " ");
}
