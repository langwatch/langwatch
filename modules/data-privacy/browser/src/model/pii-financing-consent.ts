/**
 * What an admin is asked before a PII change on an organization whose PII redaction LangWatch has
 * paid for. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */

import {
  changesPiiSettings,
  type DataPrivacyConfig,
  type DataPrivacyRule,
  type DataPrivacyScopeType,
  type PiiModelFinancing,
} from "@langwatch/data-privacy-contract";
import { GROWTH_USAGE_EUR_PER_USD } from "@langwatch/enterprise-billing-contract";

import type { PrivacyBillingCurrency, PrivacyBillingCurrencyReading } from "./data-privacy-host.ts";
import {
  PII_REDACTION_MODEL_PRICE_UNIT,
  piiRedactionModelPriceIn,
} from "./pii-redaction-level-offer.ts";
import { type PrivacyStrictCredits, strictPayerSentence } from "./strict-credits.ts";

const NANO_USD_PER_USD = 1_000_000_000;

/** One rule about to be written; no `config` removes it. */
export type PrivacyRuleChange = {
  scope: { scopeType: DataPrivacyScopeType; scopeId: string };
  personalOnly: boolean;
  config: DataPrivacyConfig | undefined;
};

/** Whether any of the writes changes the PII settings its rule stores now. */
export function changesStoredPii({
  rules,
  changes,
}: {
  rules: readonly DataPrivacyRule[];
  changes: readonly PrivacyRuleChange[];
}): boolean {
  return changes.some((change) => {
    const stored = rules.find(
      (rule) =>
        rule.scopeType === change.scope.scopeType &&
        rule.scopeId === change.scope.scopeId &&
        rule.personalOnly === change.personalOnly,
    );
    return changesPiiSettings({ before: stored?.config.pii, after: change.config?.pii });
  });
}

/** The question, or for a reader who cannot accept, who can. */
export type PiiFinancingQuestion =
  | {
      kind: "accept";
      title: string;
      description: string;
      /** "$12.40 a month"; null while no use is recorded to estimate from. */
      estimate: string | null;
      basis: string;
      confirmLabel: string;
    }
  | {
      /** `read-price`: the subscription's currency is not known, so no price is shown yet. */
      kind: "needs-admin" | "read-price";
      title: string;
      description: string;
      confirmLabel: string;
    };

/** "$12.40", in the subscription's currency; an amount below one cent says so. */
function monthlyAmount({
  nanoUsd,
  currency,
}: {
  nanoUsd: number;
  currency: PrivacyBillingCurrency;
}): string {
  const usd = nanoUsd / NANO_USD_PER_USD;
  const amount = currency === "EUR" ? usd * GROWTH_USAGE_EUR_PER_USD : usd;
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return amount > 0 && amount < 0.01
    ? `Less than ${format.format(0.01)}`
    : `About ${format.format(amount)}`;
}

const FINANCING_TITLE = "Start paying for PII redaction?";
const FINANCING_DESCRIPTION =
  "LangWatch has been paying for your organization's PII redaction. To change its PII settings, your organization pays for it from now on.";

export function piiFinancingQuestion({
  financing,
  currency,
  credits,
}: {
  financing: Extract<PiiModelFinancing, { kind: "financed" }>;
  currency: PrivacyBillingCurrencyReading;
  credits: PrivacyStrictCredits;
}): PiiFinancingQuestion {
  if (!financing.canAccept) {
    return {
      kind: "needs-admin",
      title: "An organization admin has to change this",
      description:
        "LangWatch has been paying for your organization's PII redaction. Changing its PII settings starts the paid price, so an organization admin has to make this change. Your settings stay as they are.",
      confirmLabel: "Got it",
    };
  }
  if (currency === "unknown" || currency === "loading") {
    return {
      kind: "read-price",
      title: FINANCING_TITLE,
      description: `${FINANCING_DESCRIPTION} The price is in your subscription's currency, which hasn't loaded yet. Try again to read it.`,
      confirmLabel: "Try again",
    };
  }
  const price = `${piiRedactionModelPriceIn(currency)} ${PII_REDACTION_MODEL_PRICE_UNIT}`;
  const payer = strictPayerSentence(credits);
  return {
    kind: "accept",
    title: FINANCING_TITLE,
    description: `${FINANCING_DESCRIPTION}${payer ? ` ${payer}` : ""}`,
    estimate:
      financing.estimatedMonthlyNanoUsd === null
        ? null
        : `${monthlyAmount({ nanoUsd: financing.estimatedMonthlyNanoUsd, currency })} a month`,
    basis:
      financing.estimatedMonthlyNanoUsd === null
        ? `${price}. There is no recent use to estimate a monthly cost from.`
        : `Your last 30 days of PII redaction at ${price}.`,
    confirmLabel: "Accept and save",
  };
}
