/** The price of PII detection, as the page says it before switching it on. */
import { PII_REDACTION_NANO_USD_PER_CHARACTER } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import { engineBadgeOf, type PiiStatus } from "./online-evaluation-results-words.ts";

const NANO_USD_PER_USD = 1_000_000_000;
const PRICED_CHARACTERS = 1_000_000;

const priceUsd = (PII_REDACTION_NANO_USD_PER_CHARACTER * PRICED_CHARACTERS) / NANO_USD_PER_USD;

/** What a PII guardrail that is off does, wherever the page shows one. */
export const PII_GUARDRAIL_OFF = "Off. This guardrail checks nothing and lets everything through.";

/** A guardrail that is off, or PII detection that is on without a yes to its price. */
export function piiStatusOf({
  enabled,
  executionMode,
  piiPriceConfirmedAt,
  ...engine
}: Parameters<typeof engineBadgeOf>[0] & {
  enabled: boolean;
  executionMode: string;
  piiPriceConfirmedAt?: unknown;
}): PiiStatus {
  if (engineBadgeOf(engine)?.kind !== "pii") return null;
  if (enabled) return piiPriceConfirmedAt ? null : "price_unconfirmed";
  return executionMode === "AS_GUARDRAIL" ? "off_guardrail" : null;
}

/** True on Cloud and self-hosted, where the Enterprise licence includes it (ADR-201). */
export const PII_DETECTION_PRICE = `PII detection costs $${priceUsd.toFixed(2)} per 1M characters it reads, excluding VAT. A self-hosted Enterprise licence includes it.`;
