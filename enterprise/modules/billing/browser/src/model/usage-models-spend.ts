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
// Two to four decimals, so a spend of a few cents adds up with the allowance beside it.
const CENTS_AMOUNT = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const SIX_DECIMALS = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 6,
  maximumFractionDigits: 6,
});

function amountFormatOf({ usd }: { usd: number }): Intl.NumberFormat {
  const size = Math.abs(usd);
  if (usd === 0 || size >= 1) return TWO_DECIMALS;
  return size >= 0.01 ? CENTS_AMOUNT : SIX_DECIMALS;
}

/**
 * "12.50 USD", in the steps the Models pages use (`usdText` in the gateway module, which billing
 * cannot import): two decimals from a dollar, up to four from a cent, six below a cent, and
 * "< 0.000001 USD" below the sixth.
 */
export function modelsSpendText({ usd }: { usd: number }): string {
  if (usd > 0 && usd < SMALLEST_SHOWN_USD)
    return `< ${SIX_DECIMALS.format(SMALLEST_SHOWN_USD)} USD`;
  return `${amountFormatOf({ usd }).format(usd)} USD`;
}
