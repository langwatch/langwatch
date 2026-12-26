/** The price of PII detection, as the page says it before switching it on. */
import { PII_REDACTION_USD_PER_MILLION_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { type Currency, usagePriceIn } from "@langwatch/enterprise-billing-contract";

import { engineBadgeOf, type PiiStatus } from "./online-evaluation-results-words.ts";

/** What a PII guardrail that is off does, wherever the page shows one. */
export const PII_GUARDRAIL_OFF = "Off. This guardrail checks nothing and lets everything through.";

/** A guardrail that is off, or PII detection that is on without a yes to its price. */
export function piiStatusOf({
  enabled,
  executionMode,
  piiPriceConfirmedAt,
  isPriced,
  ...engine
}: Parameters<typeof engineBadgeOf>[0] & {
  enabled: boolean;
  executionMode: string;
  piiPriceConfirmedAt?: unknown;
  /** Whether PII detection has a price in this project. */
  isPriced: boolean;
}): PiiStatus {
  if (engineBadgeOf(engine)?.kind !== "pii") return null;
  if (enabled) return piiPriceConfirmedAt || !isPriced ? null : "price_unconfirmed";
  return executionMode === "AS_GUARDRAIL" ? "off_guardrail" : null;
}

/** The price in the reader's currency; only the euro price leaves VAT out. */
export function piiDetectionPriceOf(currency: Currency): string {
  const price = usagePriceIn({ usd: PII_REDACTION_USD_PER_MILLION_CHARACTERS, currency });
  const vat = currency === "EUR" ? ", excl. VAT" : "";
  return `PII detection costs ${price} per 1M characters it reads${vat}.`;
}
