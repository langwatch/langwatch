/**
 * The organisation's credits for the Credits box and the Usage card: read only on Cloud with
 * release_strict_credits or release_model_credits on, shown only when billing says available.
 */

import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import type {
  AutoTopUpRequest,
  CreditReturnTo,
  CreditsSummary,
  Currency,
} from "@langwatch/enterprise-billing-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { nowEpochMs } from "@langwatch/time";
import { useEffect, useState } from "react";

import { useBillingHost } from "../model/billing-host.ts";
import {
  CREDITS_POLL_INTERVAL_MS,
  CREDITS_POLL_WINDOW_MS,
  type CreditUses,
  paidCreditsLanded,
} from "../model/credits-box.ts";
import { billingApi } from "./billing-api.ts";

/** Which credits releases are on: each names a use the Credits box may promise. */
export function useCreditUses(): CreditUses {
  const flags = useUiFlags();
  return {
    strict: flags.flag(FrontendFlags.release_strict_credits) === true,
    models: flags.flag(FrontendFlags.release_model_credits) === true,
  };
}

/** Credits show on Cloud with either credits release flag on (ADR-252); reads render only then. */
export function useCreditsReleased(): boolean {
  const host = useBillingHost();
  const { strict, models } = useCreditUses();
  return (strict || models) && host.isSaaS();
}

/** The summary once billing says credits are available; a failed read is said, never hidden. */
export function useCreditsSummary({
  organizationId,
  awaitingPurchaseSince,
  checkoutSessionId = null,
}: {
  organizationId: string;
  /** Set on return from a paid checkout: the read repeats, for a bounded time, until it lands. */
  awaitingPurchaseSince?: number;
  /** The checkout session that paid checkout came back with, when the address names one. */
  checkoutSessionId?: string | null;
}): {
  summary: CreditsSummary | null;
  failed: boolean;
  retry: () => void;
} {
  const read = billingApi.credits.summary.useQuery(
    { organizationId },
    {
      retry: false,
      refetchInterval:
        awaitingPurchaseSince === undefined
          ? false
          : (query) => {
              const data = query.state.data;
              const landed =
                data?.available === true &&
                paidCreditsLanded({
                  purchases: data.purchases,
                  openedAt: awaitingPurchaseSince,
                  checkoutSessionId,
                });
              const expired = nowEpochMs() - awaitingPurchaseSince > CREDITS_POLL_WINDOW_MS;
              return landed || expired ? false : CREDITS_POLL_INTERVAL_MS;
            },
    },
  );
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
      autoTopUp,
    }: {
      amountUsd: number;
      currency: Currency;
      returnTo: CreditReturnTo;
      /** Ticked in the dialog: the checkout saves the card and turns auto top-up on (ADR-253). */
      autoTopUp?: AutoTopUpRequest;
    }) => {
      if (!organizationId) return;
      buy.mutate(
        { organizationId, amountUsd, currency, returnTo, ...(autoTopUp ? { autoTopUp } : {}) },
        {
          onSuccess: ({ url }) => host.leaveTo(url),
          onError: (error) => host.failed({ error, fallbackTitle: "Couldn't start the checkout" }),
        },
      );
    },
  };
}

/** Turns auto top-up off (ADR-253 decision 10), then reads the credits again. */
export function useTurnOffAutoTopUp({
  organizationId,
  onDone,
}: {
  organizationId: string;
  /** Runs once it is off, to read the summary again. */
  onDone: () => void;
}) {
  const host = useBillingHost();
  const turnOff = billingApi.credits.turnOffAutoTopUp.useMutation();
  return {
    isPending: turnOff.isPending,
    turnOff: ({ onSettled }: { onSettled: () => void }) =>
      turnOff.mutate(
        { organizationId },
        {
          onSuccess: () => {
            onSettled();
            onDone();
            host.succeeded({ title: "Auto top-up is off" });
          },
          onError: (error) => {
            onSettled();
            host.failed({ error, fallbackTitle: "Couldn't turn off auto top-up" });
          },
        },
      ),
  };
}

/** True once the bounded wait for a paid checkout's purchase has passed without it landing. */
export function useCreditsWaitEnded({ since }: { since: number | undefined }): boolean {
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    if (since === undefined) return;
    const left = Math.max(since + CREDITS_POLL_WINDOW_MS - nowEpochMs(), 0);
    const timer = setTimeout(() => setEnded(true), left);
    return () => clearTimeout(timer);
  }, [since]);
  return ended;
}
