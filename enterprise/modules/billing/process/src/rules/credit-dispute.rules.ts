// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which Stripe dispute statuses stop a credits purchase (ADR-250 decision 11): only a chargeback,
 * open or lost. An inquiry (`warning_*`), a prevented or a won dispute takes no money back.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */

const CHARGEBACK_STATUSES: ReadonlySet<string> = new Set([
  "needs_response",
  "under_review",
  "lost",
]);

/** Whether a dispute in this status stops the purchase's remaining credit. */
export function disputeStopsCredit(status: string | undefined): boolean {
  return status !== undefined && CHARGEBACK_STATUSES.has(status);
}
