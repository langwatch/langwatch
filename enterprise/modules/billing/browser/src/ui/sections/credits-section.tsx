/**
 * The Credits box with its Add credits dialog and checkout's answer, on Plan & billing for every
 * Cloud organisation while either credits release flag is on (ADR-250, ADR-252). Spec:
 * enterprise/modules/billing/specs/credits-screens.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { PLAN_AND_BILLING_PATH } from "@langwatch/enterprise-billing-client";
import type { Currency } from "@langwatch/enterprise-billing-contract";
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import {
  useBuyCredits,
  useTurnOffAutoTopUp,
  useCreditUses,
  useCreditsReleased,
  useCreditsSummary,
  useCreditsWaitEnded,
} from "../../behavior/use-credits.ts";
import { useBillingHost } from "../../model/billing-host.ts";
import {
  AUTO_TOP_UP_TURN_OFF_TITLE,
  autoTopUpBannerOf,
  autoTopUpRowOf,
  autoTopUpTurnOffText,
  showsRunningLow,
} from "../../model/credits-auto-top-up.ts";
import {
  CREDITS_APPEARING_SOON,
  CREDITS_CANCELLED,
  CREDITS_PAYMENT_RECEIVED,
  CREDITS_PAYMENT_UNCONFIRMED,
  CREDITS_UNCONFIRMED_DETAIL,
  CREDITS_UNREADABLE,
  creditPlanText,
  creditPurchaseRows,
  creditsAddressStateOf,
  formatCreditUsd,
  paidCreditsLanded,
} from "../../model/credits-box.ts";
import { AddCreditsDialog } from "../blocks/add-credits-dialog.tsx";
import { CreditsBox } from "../blocks/credits-box.tsx";
import { UsageCreditsCard } from "../blocks/usage-credits-card.tsx";

type CreditsSectionProps = {
  organizationId: string;
  /** The plan card's name, for an organisation neither free nor billed for usage. */
  planName: string;
  /** The page's currency: a purchase is charged in it. */
  currency: Currency;
  /** Holds subscription:manage. */
  canBuy: boolean;
};

/** The credits read failed: said in place of the box, with a retry. */
function CreditsUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner
      status="error"
      data-testid="credits-unavailable"
      action={<BannerAction onClick={onRetry}>Try again</BannerAction>}
    >
      {CREDITS_UNREADABLE}
    </Banner>
  );
}

/** Back from a paid checkout: landed, still waiting, or not confirmed once the wait ended. */
function PaidCheckoutBanner({
  landed,
  waitEnded,
  balanceUsd,
}: {
  landed: boolean;
  waitEnded: boolean;
  balanceUsd: number;
}) {
  if (landed) {
    return (
      <Banner status="success" title="Credits added" data-testid="credits-paid">
        Your balance is {formatCreditUsd(balanceUsd)}.
      </Banner>
    );
  }
  if (waitEnded) {
    return (
      <Banner status="info" title={CREDITS_PAYMENT_UNCONFIRMED} data-testid="credits-paid">
        {CREDITS_UNCONFIRMED_DETAIL}
      </Banner>
    );
  }
  return (
    <Banner status="info" title={CREDITS_PAYMENT_RECEIVED} data-testid="credits-paid">
      {CREDITS_APPEARING_SOON}
    </Banner>
  );
}

/** Nothing, and no read, unless credits are released for this organisation on Cloud. */
export function CreditsSection(props: CreditsSectionProps) {
  return useCreditsReleased() ? <ReleasedCreditsSection {...props} /> : null;
}

function ReleasedCreditsSection({
  organizationId,
  planName,
  currency,
  canBuy,
}: CreditsSectionProps) {
  const host = useBillingHost();
  const address = creditsAddressStateOf(host.routeQuery());
  const [isDialogOpen, setIsDialogOpen] = useState(address.openDialog);
  const [openedAt] = useState(() => nowEpochMs());
  const { summary, failed, retry } = useCreditsSummary({
    organizationId,
    awaitingPurchaseSince: address.outcome === "paid" ? openedAt : undefined,
    checkoutSessionId: address.checkoutSessionId,
  });
  const waitEnded = useCreditsWaitEnded({
    since: address.outcome === "paid" ? openedAt : undefined,
  });
  const buy = useBuyCredits({ organizationId });
  const uses = useCreditUses();
  const [isTurnOffOpen, setIsTurnOffOpen] = useState(false);
  const turnOff = useTurnOffAutoTopUp({ organizationId, onDone: retry });
  if (failed) return <CreditsUnavailable onRetry={retry} />;
  if (!summary) return null;

  const closeDialog = () => {
    setIsDialogOpen(false);
    if (address.openDialog) host.replace(PLAN_AND_BILLING_PATH);
  };

  return (
    <>
      {address.outcome === "paid" && (
        <PaidCheckoutBanner
          landed={paidCreditsLanded({
            purchases: summary.purchases,
            openedAt,
            checkoutSessionId: address.checkoutSessionId,
          })}
          waitEnded={waitEnded}
          balanceUsd={summary.balanceUsd}
        />
      )}
      {address.outcome === "cancelled" && (
        <Banner status="info" data-testid="credits-cancelled">
          {CREDITS_CANCELLED}
        </Banner>
      )}
      <CreditsBox
        balanceUsd={summary.balanceUsd}
        runningLow={showsRunningLow({
          runningLow: summary.runningLow,
          autoTopUp: summary.autoTopUp,
        })}
        planText={creditPlanText({ planLabel: summary.planLabel, planName })}
        spentThisMonthUsd={summary.spentFromCreditsThisMonthUsd}
        expiringIn30DaysUsd={summary.expiringIn30DaysUsd}
        purchases={creditPurchaseRows(summary.purchases)}
        canBuy={canBuy}
        onAddCredits={() => setIsDialogOpen(true)}
        uses={uses}
        autoTopUp={{
          row: autoTopUpRowOf({ autoTopUp: summary.autoTopUp, canBuy }),
          banner: autoTopUpBannerOf({ autoTopUp: summary.autoTopUp, canBuy, now: nowEpochMs() }),
          chargesAgain: summary.autoTopUp.status === "on" || summary.autoTopUp.status === "paused",
        }}
        onTurnOffAutoTopUp={() => setIsTurnOffOpen(true)}
      />
      <AddCreditsDialog
        open={isDialogOpen && canBuy}
        onClose={closeDialog}
        currency={currency}
        strictAfterPayment={address.returnTo === "data_privacy"}
        autoTopUpOffered={summary.autoTopUp.offered}
        onContinue={(purchase) => buy.buy({ ...purchase, currency, returnTo: address.returnTo })}
        isLoading={buy.isPending}
      />
      <ConfirmDialog
        open={isTurnOffOpen && canBuy}
        onClose={() => setIsTurnOffOpen(false)}
        title={AUTO_TOP_UP_TURN_OFF_TITLE}
        description={autoTopUpTurnOffText(summary.autoTopUp)}
        confirmLabel="Turn off"
        tone="default"
        loading={turnOff.isPending}
        onConfirm={() => turnOff.turnOff({ onSettled: () => setIsTurnOffOpen(false) })}
      />
    </>
  );
}

/** The Usage page's Paid from credits card, under the same release as the Credits box. */
export function UsageCreditsSection({ organizationId }: { organizationId: string }) {
  return useCreditsReleased() ? <ReleasedUsageCredits organizationId={organizationId} /> : null;
}

function ReleasedUsageCredits({ organizationId }: { organizationId: string }) {
  const { summary, failed, retry } = useCreditsSummary({ organizationId });
  if (failed) return <CreditsUnavailable onRetry={retry} />;
  if (!summary) return null;
  return (
    <UsageCreditsCard
      spentThisMonthUsd={summary.spentFromCreditsThisMonthUsd}
      balanceUsd={summary.balanceUsd}
    />
  );
}
