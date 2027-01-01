/**
 * What an organization's PII checks may cost it, from its admins' acceptances and what staff set.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import {
  type PiiCheckTerms,
  type PiiCheckTermsWrite,
  PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD,
  PII_CHECKS_WARNING_SHARE,
} from "@langwatch/data-privacy-contract";
import type { PiiPriceAcceptances } from "@langwatch/organization-contract";

import type { PiiCheckMarks } from "../repositories/pii-model-financing.repository.ts";

const NANO_USD_PER_USD = 1_000_000_000;

/** An organization's terms as they are stored: who pays, and up to how much a month. */
export type StoredCheckTerms = Readonly<{
  terms: Exclude<PiiCheckTerms["terms"], { kind: "licensed" }>;
  maximumNanoUsd: number;
}>;

/** An accepted price wins over free checks; the first of two says since when. */
export function storedCheckTermsOf({
  acceptances: { organizationAcceptedAt, checksAcceptedAt, checksSetByStaff },
  marks: { freeMonthlyNanoUsd, maximumNanoUsd },
}: {
  acceptances: PiiPriceAcceptances;
  marks: PiiCheckMarks;
}): StoredCheckTerms {
  const maximum = maximumNanoUsd ?? PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD;
  const checksFirst =
    checksAcceptedAt !== null &&
    (organizationAcceptedAt === null || checksAcceptedAt < organizationAcceptedAt);
  if (checksFirst) {
    return {
      terms: {
        kind: "charged",
        by: checksSetByStaff ? "staff" : "checks_price",
        since: checksAcceptedAt,
      },
      maximumNanoUsd: maximum,
    };
  }
  if (organizationAcceptedAt !== null) {
    return {
      terms: { kind: "charged", by: "organization_price", since: organizationAcceptedAt },
      maximumNanoUsd: maximum,
    };
  }
  if (freeMonthlyNanoUsd !== null) {
    return { terms: { kind: "kept_free" }, maximumNanoUsd: freeMonthlyNanoUsd };
  }
  return { terms: { kind: "not_accepted" }, maximumNanoUsd: maximum };
}

/** Whether an admin accepted a price for checks, which staff can no longer take away. */
export function isAcceptedByAdmin({
  organizationAcceptedAt,
  checksAcceptedAt,
  checksSetByStaff,
}: PiiPriceAcceptances): boolean {
  return organizationAcceptedAt !== null || (checksAcceptedAt !== null && !checksSetByStaff);
}

/** The marks a staff write stands for: one at a time, and none for the default maximum. */
export function checkMarksOf(write: PiiCheckTermsWrite): PiiCheckMarks {
  if (write.kind === "none" || write.monthlyMaximumUsd === undefined) {
    return { freeMonthlyNanoUsd: null, maximumNanoUsd: null };
  }
  const amount = Math.round(write.monthlyMaximumUsd * NANO_USD_PER_USD);
  return write.kind === "kept_free"
    ? { freeMonthlyNanoUsd: amount, maximumNanoUsd: null }
    : { freeMonthlyNanoUsd: null, maximumNanoUsd: amount };
}

/** Whether the month's use calls for a notice; at the maximum the checks pause. */
export function checksAlertOf({
  usedNanoUsd,
  maximumNanoUsd,
}: {
  usedNanoUsd: number;
  maximumNanoUsd: number;
}): "none" | "warning" | "maximum" {
  if (usedNanoUsd >= maximumNanoUsd) return "maximum";
  return usedNanoUsd >= maximumNanoUsd * PII_CHECKS_WARNING_SHARE ? "warning" : "none";
}
