/**
 * Who pays for a priced Strict check, as billing names it (ADR-250 decisions 1 and 7): credits or
 * the monthly bill pay; nobody, or a balance billing could not read, never does.
 */
import type { CreditPayer } from "@langwatch/enterprise-billing-contract";

/** Whether `payer` pays for a priced Strict check; an unknown payer is never free. */
export function isPayingForStrict(payer: CreditPayer): boolean {
  switch (payer) {
    case "credits":
    case "monthly_bill":
      return true;
    case "none":
    case "unknown":
      return false;
  }
}
