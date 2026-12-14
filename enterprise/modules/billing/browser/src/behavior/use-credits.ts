/**
 * The organisation's credits for the Credits box and the Usage card: read only on Cloud with
 * release_strict_credits on, and shown only when billing says they are available (ADR-250).
 */

import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import type {
  CreditReturnTo,
  CreditsSummary,
  Currency,
} from "@langwatch/enterprise-billing-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { useBillingHost } from "../model/billing-host.ts";
import { billingApi } from "./billing-api.ts";

/** Credits show on Cloud with release_strict_credits on; a gate renders their reads only then. */
export function useCreditsReleased(): boolean {
  const host = useBillingHost();
  const released = useUiFlags().flag(FrontendFlags.release_strict_credits) === true;
  return released && host.isSaaS();
}

/** The summary once billing says credits are available; a failed read is said, never hidden. */
export function useCreditsSummary({ organizationId }: { organizationId: string }): {
  summary: CreditsSummary | null;
  failed: boolean;
  retry: () => void;
} {
  const read = billingApi.credits.summary.useQuery({ organizationId }, { retry: false });
  return {
    summary: read.data?.available === true ? read.data : null,
    failed: read.isError,
    retry: () => void read.refetch(),
  };
}

/** Starts a credits checkout and leaves for it; a refusal is told through the host. */
export function useBuyCredits({ organizationId }: { organizationId: string | undefined }) {
  const host = useBillingHost();
  const buy = billingApi.credits.buy.useMutation();
  return {
    isPending: buy.isPending,
    buy: ({
      amountUsd,
      currency,
      returnTo,
    }: {
      amountUsd: number;
      currency: Currency;
      returnTo: CreditReturnTo;
    }) => {
      if (!organizationId) return;
      buy.mutate(
        { organizationId, amountUsd, currency, returnTo },
        {
          onSuccess: ({ url }) => host.leaveTo(url),
          onError: (error) => host.failed({ error, fallbackTitle: "Couldn't start the checkout" }),
        },
      );
    },
  };
}
