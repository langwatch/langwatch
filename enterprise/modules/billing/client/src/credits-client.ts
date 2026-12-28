/**
 * Prepaid credits for screens billing does not own (ADR-250): the hooks derived from billing's
 * `credits` contract, and the address that opens Add credits on Plan & billing.
 */

import { type ContractApiMap, createModuleApi, type ModuleApi } from "@langwatch/api/web";
import type { creditsTrpc } from "@langwatch/enterprise-billing-contract";

type CreditsApiMap = ContractApiMap<typeof creditsTrpc>;

export const creditsClient: ModuleApi<CreditsApiMap> = createModuleApi<CreditsApiMap>();

/** The query key Plan & billing and Data privacy read: checkout's answer, or a request to buy. */
export const CREDITS_QUERY_KEY = "credits";

/** `add` opens Add credits; `paid` and `cancelled` are where checkout sends the buyer back. */
export const CreditsQueryValue = { add: "add", paid: "paid", cancelled: "cancelled" } as const;

/** Where Add credits was asked from, so checkout returns there. */
export const CREDITS_FROM_QUERY_KEY = "from";

/** The checkout session a paid checkout came back with, filled in by Stripe. */
export const CREDITS_SESSION_QUERY_KEY = "session_id";

export const PLAN_AND_BILLING_PATH = "/settings/subscription";

/** Plan & billing with Add credits open, started from Data privacy's Turn on Strict dialog. */
export function addCreditsFromDataPrivacyAddress(): string {
  const query = new URLSearchParams({
    [CREDITS_QUERY_KEY]: CreditsQueryValue.add,
    [CREDITS_FROM_QUERY_KEY]: "data_privacy",
  });
  return `${PLAN_AND_BILLING_PATH}?${query.toString()}`;
}
