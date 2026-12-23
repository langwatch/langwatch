/**
 * What the Usage page says about LangWatch's own models: the month's spend and what is left of
 * the free allowance, as plain text from the two reads. Pure: the card renders these.
 * @see specs/licensing/usage-page.feature
 */
import { Temporal } from "@langwatch/time";

/** The month so far in whole UTC days, both ends inclusive, as the models usage read takes it. */
export function modelsMonthWindow({ nowMs }: { nowMs: number }): {
  fromDay: string;
  toDay: string;
} {
  const today = Temporal.Instant.fromEpochMilliseconds(nowMs)
    .toZonedDateTimeISO("UTC")
    .toPlainDate();
  return { fromDay: today.with({ day: 1 }).toString(), toDay: today.toString() };
}

const SMALLEST_SHOWN_USD = 0.000001;
const TWO_DECIMALS = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const SIX_DECIMALS = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 6,
  maximumFractionDigits: 6,
});

/**
 * "12.50 USD", the form the Models pages write. Below a cent six decimals keep a small spend from
 * reading as nothing; below the sixth, "< 0.000001 USD".
 */
export function modelsSpendText({ usd }: { usd: number }): string {
  if (usd > 0 && usd < SMALLEST_SHOWN_USD)
    return `< ${SIX_DECIMALS.format(SMALLEST_SHOWN_USD)} USD`;
  const format = usd === 0 || usd >= 0.01 ? TWO_DECIMALS : SIX_DECIMALS;
  return `${format.format(usd)} USD`;
}
