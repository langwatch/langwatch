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
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

import type { PrivacyBillingCurrency, PrivacyBillingCurrencyReading } from "./data-privacy-host.ts";
import {
  piiRedactionModelPriceUnit,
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

/** What an acceptance is asked for: to save a PII change, on its own, or to start Strict again. */
export type PiiFinancingPurpose = "change" | "accept" | "restart";

/** The question, or for a reader who cannot accept, who can. */
export type PiiFinancingQuestion =
  | {
      kind: "accept";
      title: string;
      description: string;
      /** "$12.40 a month"; null while no use is recorded to estimate from. */
      estimate: string | null;
      basis: string;
      /** The estimate is trace use only; the rest is billed when used. */
      otherUse: string;
      confirmLabel: string;
    }
  | {
      /** An acceptance no bill could charge, which was refused. */
      kind: "not-chargeable";
      title: string;
      description: string;
      contact: PiiContactLink;
      confirmLabel: string;
    }
  | {
      /** `read-price`: the subscription's currency is not known, so no price is shown yet. */
      kind: "needs-admin" | "read-price";
      title: string;
      description: string;
      confirmLabel: string;
    };

export type PiiContactLink = Readonly<{ label: string; href: string }>;

const NOT_CHARGEABLE_QUESTION: PiiFinancingQuestion = {
  kind: "not-chargeable",
  title: "We cannot charge for this on your plan yet",
  description:
    "Your settings stay as they are, and nothing is charged. We will contact you to set it up.",
  contact: contactLinkFor("Pay for PII redaction"),
  confirmLabel: "Got it",
};

/** What a refused acceptance says when no bill can charge it; null for any other failure. */
export function refusedPiiAcceptance(error: unknown): PiiFinancingQuestion | null {
  return readHandledError(error)?.code === "pii_financing_not_chargeable"
    ? NOT_CHARGEABLE_QUESTION
    : null;
}

/** What the page says while LangWatch pays for the organization's traces only, and what to do. */
export type PiiFinancingNotice = Readonly<{
  status: "info" | "warning";
  /** What accepting from this notice is asked for. */
  purpose: "accept" | "restart";
  text: string;
  /** `accept` opens the price; a link contacts us; null when the reader can do neither. */
  action: "accept" | PiiContactLink | null;
}>;

const LANGWATCH_PAYS =
  "LangWatch pays for PII redaction on your traces. PII evaluators, guardrails and the PII API are paid features.";
const CHECKS_NEED_PLAN = "PII evaluators and guardrails also need a paid plan.";

/** The day a model stopped at the monthly cap runs again, "1 January"; undefined while it runs. */
export function stoppedUntilDay(financing: PiiModelFinancing | undefined): string | undefined {
  if (financing?.kind !== "financed" && financing?.kind !== "kept_free") return undefined;
  if (!financing.stoppedUntil) return undefined;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(financing.stoppedUntil);
}

/**
 * What the page says once the monthly cap stopped the Strict model: until when, what masks names
 * meanwhile, and who can start it again. Null while it runs.
 */
export function strictStoppedNotice({
  financing,
  readsAroundPatterns,
}: {
  financing: PiiModelFinancing | undefined;
  /** Some rule reads around patterns: only its likely names are masked without the model. */
  readsAroundPatterns: boolean;
}): PiiFinancingNotice | null {
  const until = stoppedUntilDay(financing);
  if (!until || (financing?.kind !== "financed" && financing?.kind !== "kept_free")) return null;
  const around = readsAroundPatterns
    ? " Under a rule that reads around patterns, only likely names near them are masked."
    : "";
  const text = `Strict reached LangWatch's monthly limit for the model. Until ${until} our rule-based detector masks names and places in new traces, logs and metrics, and misses more of them.${around}`;
  const notice = { status: "warning", purpose: "restart" } as const;
  if (financing.kind === "kept_free") {
    return {
      ...notice,
      text: `${text} Contact us to start the model again sooner.`,
      action: contactLinkFor("Start Strict PII redaction again"),
    };
  }
  const who = financing.canAccept ? "Accept" : "An organization admin can accept";
  return {
    ...notice,
    text: `${text} ${who} the price to start the model again now.`,
    action: financing.canAccept ? "accept" : null,
  };
}

export function piiFinancingNotice(
  financing: PiiModelFinancing | undefined,
): PiiFinancingNotice | null {
  if (financing?.kind !== "financed" && financing?.kind !== "kept_free") return null;
  if (!financing.checksNeedPayer) return null;
  const notice = { status: "info", purpose: "accept" } as const;
  if (financing.kind === "kept_free") {
    return {
      ...notice,
      text: `${LANGWATCH_PAYS} Contact us to use them.`,
      action: contactLinkFor("Use PII evaluators, guardrails and the PII API"),
    };
  }
  const who = financing.canAccept ? "Accept" : "An organization admin can accept";
  const use = financing.checksNeedPlan ? `use the PII API. ${CHECKS_NEED_PLAN}` : "use them.";
  return {
    ...notice,
    text: `${LANGWATCH_PAYS} ${who} the price to ${use}`,
    action: financing.canAccept ? "accept" : null,
  };
}

function contactLinkFor(subject: string): PiiContactLink {
  return {
    label: "Contact us",
    href: `mailto:support@langwatch.ai?subject=${encodeURIComponent(subject)}`,
  };
}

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
const FINANCING_DESCRIPTIONS: Readonly<Record<PiiFinancingPurpose, string>> = {
  change:
    "LangWatch has been paying for your organization's PII redaction. To change its PII settings, your organization pays for it from now on.",
  accept:
    "LangWatch has been paying for PII redaction on your organization's traces. To use PII evaluators, guardrails and the PII API, your organization pays for all of it from now on.",
  restart:
    "LangWatch paid for Strict's model up to this month's limit. To start it again now, your organization pays for PII redaction from the next trace.",
};
const FREE_PLAN_ACCEPT_DESCRIPTION =
  "LangWatch has been paying for PII redaction on your organization's traces. To use the PII API, your organization pays for both from now on.";
const OTHER_USE =
  "PII evaluators, guardrails and the PII API are billed at the same price per character when you use them.";
const FREE_PLAN_OTHER_USE = `The PII API is billed at the same price per character when you use it. ${CHECKS_NEED_PLAN}`;

export function piiFinancingQuestion({
  purpose,
  financing,
  currency,
  credits,
}: {
  purpose: PiiFinancingPurpose;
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
  const about =
    purpose === "accept" && financing.checksNeedPlan
      ? FREE_PLAN_ACCEPT_DESCRIPTION
      : FINANCING_DESCRIPTIONS[purpose];
  if (currency === "unknown" || currency === "loading") {
    return {
      kind: "read-price",
      title: FINANCING_TITLE,
      description: `${about} The price is in your subscription's currency, which hasn't loaded yet. Try again to read it.`,
      confirmLabel: "Try again",
    };
  }
  const price = `${piiRedactionModelPriceIn(currency)} ${piiRedactionModelPriceUnit(currency)}`;
  const payer = strictPayerSentence(credits);
  return {
    kind: "accept",
    title: FINANCING_TITLE,
    description: `${about}${payer ? ` ${payer}` : ""}`,
    estimate:
      financing.estimatedMonthlyNanoUsd === null
        ? null
        : `${monthlyAmount({ nanoUsd: financing.estimatedMonthlyNanoUsd, currency })} a month`,
    basis:
      financing.estimatedMonthlyNanoUsd === null
        ? `${price}. There is no recent use to estimate a monthly cost from.`
        : `Your last 30 days of PII redaction on traces at ${price}.`,
    otherUse: financing.checksNeedPlan ? FREE_PLAN_OTHER_USE : OTHER_USE,
    confirmLabel: purpose === "change" ? "Accept and save" : "Accept the price",
  };
}
