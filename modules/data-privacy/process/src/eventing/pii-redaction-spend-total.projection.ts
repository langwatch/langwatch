/**
 * Priced PII spend per organization toward Strict's free allowance (ADR 002), rebuilt by a replay.
 * A request counts once under the allowance; past it the answer is final, so ids are dropped.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import {
  PII_REDACTION_SPEND_PRICED_EVENT_TYPE,
  PII_STRICT_FREE_ALLOWANCE_NANO_USD,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { StateProjectionDefinition } from "@langwatch/eventing";

import type {
  PiiRedactionSpendTotalRepository,
  PiiRedactionSpendTotalState,
} from "../repositories/pii-redaction-spend-total.repository.ts";
import type {
  PiiChecksMaximumNoticedEvent,
  PiiRedactionSpendPricedEvent,
} from "./pii-redaction-spend.commands.ts";

/** The lane a replay step names. */
export const PII_REDACTION_SPEND_TOTAL_PROJECTION_NAME = "piiRedactionSpendTotals";
export const PII_REDACTION_SPEND_TOTAL_PROJECTION_VERSION = "2026-12-14";

/** The newest request ids a total remembers, so a restaged repeat of a recent call adds nothing. */
const REMEMBERED_REQUEST_IDS = 1_000;

export function applyPiiRedactionSpend(
  state: PiiRedactionSpendTotalState,
  { organizationId, requestId, priceNanoUsd }: PiiRedactionSpendPricedEvent["data"],
): PiiRedactionSpendTotalState {
  if (priceNanoUsd === 0 || state.recentRequestIds.includes(requestId)) return state;
  const spentNanoUsd = state.spentNanoUsd + priceNanoUsd;
  const recentRequestIds =
    spentNanoUsd >= PII_STRICT_FREE_ALLOWANCE_NANO_USD
      ? []
      : [...state.recentRequestIds, requestId].slice(-REMEMBERED_REQUEST_IDS);
  return { organizationId, spentNanoUsd, recentRequestIds };
}

export function piiRedactionSpendTotalProjection({
  store,
}: {
  store: PiiRedactionSpendTotalRepository;
}): StateProjectionDefinition<
  PiiRedactionSpendTotalState,
  PiiRedactionSpendPricedEvent | PiiChecksMaximumNoticedEvent
> {
  return {
    name: PII_REDACTION_SPEND_TOTAL_PROJECTION_NAME,
    version: PII_REDACTION_SPEND_TOTAL_PROJECTION_VERSION,
    eventTypes: [PII_REDACTION_SPEND_PRICED_EVENT_TYPE],
    init: () => ({ organizationId: "", spentNanoUsd: 0, recentRequestIds: [] }),
    // The pipeline also carries maximum notices, which spend nothing.
    apply: (state, event) =>
      event.type === PII_REDACTION_SPEND_PRICED_EVENT_TYPE
        ? applyPiiRedactionSpend(state, event.data)
        : state,
    store,
  };
}
