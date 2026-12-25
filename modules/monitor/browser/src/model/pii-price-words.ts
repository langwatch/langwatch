/** The price of PII detection, as the page says it before switching it on. */
import { PII_REDACTION_NANO_USD_PER_CHARACTER } from "@langwatch/data-privacy-contract";

const NANO_USD_PER_USD = 1_000_000_000;
const PRICED_CHARACTERS = 1_000_000;

const priceUsd = (PII_REDACTION_NANO_USD_PER_CHARACTER * PRICED_CHARACTERS) / NANO_USD_PER_USD;

/** True on Cloud and self-hosted, where the Enterprise licence includes it (ADR-201). */
export const PII_DETECTION_PRICE = `PII detection costs $${priceUsd.toFixed(2)} per 1M characters it reads, excluding VAT. A self-hosted Enterprise licence includes it.`;
