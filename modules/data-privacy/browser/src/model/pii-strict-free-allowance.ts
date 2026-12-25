/**
 * What a free organisation on Cloud is told about Strict's first $1.00 (data-privacy ADR 002).
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */

import type { PiiStrictFreeAllowanceShown } from "@langwatch/data-privacy-contract";
import {
  PII_REDACTION_NANO_USD_PER_CHARACTER,
  PII_STRICT_FREE_ALLOWANCE_NANO_USD,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";

import type { OrganizationPiiLevel } from "./pii-redaction-level-offer.ts";

const NANO_USD_PER_USD = 1_000_000_000;

/** "$1.00", in dollars: the allowance is counted in the dollars the model is priced in. */
export function dollarsOf(nanoUsd: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(nanoUsd / NANO_USD_PER_USD);
}

const ALLOWANCE = dollarsOf(PII_STRICT_FREE_ALLOWANCE_NANO_USD);
const ALLOWANCE_MILLION_CHARACTERS =
  PII_STRICT_FREE_ALLOWANCE_NANO_USD / PII_REDACTION_NANO_USD_PER_CHARACTER / 1_000_000;

export const STRICT_FIRST_DOLLAR_FREE = `First ${ALLOWANCE} free (about ${ALLOWANCE_MILLION_CHARACTERS}M characters)`;
export const STRICT_FREE_ALLOWANCE_DIALOG_NOTE = `Your first ${ALLOWANCE} is free. After that, Strict goes back to the basic check unless you upgrade.`;
export const STRICT_FREE_ALLOWANCE_SPENT_DIALOG_NOTE = `Your free ${ALLOWANCE} of Strict is used, so Strict stays on the basic check unless you upgrade.`;
export const STRICT_FREE_ALLOWANCE_FOOTNOTE = `Strict uses your free ${ALLOWANCE} from the next trace.`;
export const STRICT_FREE_ALLOWANCE_USED_TITLE = `Your free ${ALLOWANCE} of Strict is used.`;
export const STRICT_FREE_ALLOWANCE_USED_BODY =
  "Strict is back on the basic check. Upgrade to Growth to keep Strict.";
export const UPGRADE_TO_GROWTH_LABEL = "Upgrade to Growth";
/** Billing's Growth dialog, by its address, so this module needs nothing of billing's browser. */
export const UPGRADE_TO_GROWTH_HREF = "/settings/subscription?checkout=growth";

/** "Free allowance: $0.62 of $1.00 left". */
export function freeAllowanceLeftLabel({
  leftNanoUsd,
  allowanceNanoUsd,
}: {
  leftNanoUsd: number;
  allowanceNanoUsd: number;
}): string {
  return `Free allowance: ${dollarsOf(leftNanoUsd)} of ${dollarsOf(allowanceNanoUsd)} left`;
}

/**
 * What the page shows: nothing; the offer, on Essential; the allowance counting down, on Strict;
 * on Strict with nothing left, that it is used and Strict is back on the basic check; or, off
 * Strict with nothing left, only a word in the Turn on Strict dialog.
 */
export type FreeAllowanceView =
  | { kind: "none" }
  | { kind: "offer" }
  | { kind: "counting"; label: string; percentLeft: number }
  | { kind: "used" }
  | { kind: "spent" };

/** The Turn on Strict dialog's extra line, while some of the free $1.00 is left. */
export function freeAllowanceDialogNoteOf({
  turnsOnPricedStrict,
  view,
}: {
  turnsOnPricedStrict: boolean;
  view: FreeAllowanceView;
}): string | undefined {
  if (!turnsOnPricedStrict) return undefined;
  if (view.kind === "spent") return STRICT_FREE_ALLOWANCE_SPENT_DIALOG_NOTE;
  return view.kind === "offer" || view.kind === "counting"
    ? STRICT_FREE_ALLOWANCE_DIALOG_NOTE
    : undefined;
}

export function freeAllowanceViewOf({
  shown,
  level,
}: {
  shown: PiiStrictFreeAllowanceShown;
  level: OrganizationPiiLevel | null;
}): FreeAllowanceView {
  if (shown.kind === "none") return { kind: "none" };
  if (level !== "strict") return shown.leftNanoUsd > 0 ? { kind: "offer" } : { kind: "spent" };
  if (shown.leftNanoUsd === 0) return { kind: "used" };
  return {
    kind: "counting",
    label: freeAllowanceLeftLabel(shown),
    percentLeft: Math.round((shown.leftNanoUsd / shown.allowanceNanoUsd) * 100),
  };
}
