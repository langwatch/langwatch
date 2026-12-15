/**
 * The Credits box on Plan & billing: the balance with Add credits, auto top-up, the plan that
 * pays after it, this month's spend and what expires soon, then every purchase. Spec:
 * enterprise/modules/billing/specs/credits-screens.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Box, Button, Heading, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { SettingList, SettingRow, StatusChip } from "@langwatch/design-system/settings-card";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Wallet } from "lucide-react";

import {
  AUTO_TOP_UP_LABEL,
  type AutoTopUpBanner,
  type AutoTopUpRow,
} from "../../model/credits-auto-top-up.ts";
import {
  CREDITS_ADMIN_ONLY,
  CREDITS_LAG_NOTE,
  type CreditPurchaseRow,
  type CreditUses,
  creditsPromiseOf,
  formatCreditUsd,
} from "../../model/credits-box.ts";

function Amount({ children, testId }: { children: string; testId?: string }) {
  return (
    <Text
      textStyle="bodySm"
      fontWeight={600}
      fontVariantNumeric="tabular-nums"
      data-testid={testId}
    >
      {children}
    </Text>
  );
}

function AddCreditsButton({ canBuy, onAddCredits }: { canBuy: boolean; onAddCredits: () => void }) {
  const button = (
    <Button
      size="sm"
      colorPalette="orange"
      data-emphasis="primary"
      onClick={onAddCredits}
      disabled={!canBuy}
      data-testid="add-credits-button"
    >
      Add credits
    </Button>
  );
  if (canBuy) return button;
  return (
    <Tooltip content={CREDITS_ADMIN_ONLY} showArrow>
      <Box as="span">{button}</Box>
    </Tooltip>
  );
}

function AutoTopUpNotice({ banner }: { banner: AutoTopUpBanner }) {
  return (
    <Banner
      status={banner.status}
      data-testid="credits-auto-top-up-banner"
      action={
        banner.action ? (
          <BannerAction asChild>
            <a href={banner.action.url} target="_blank" rel="noopener noreferrer">
              {banner.action.label}
            </a>
          </BannerAction>
        ) : undefined
      }
    >
      {banner.text}
    </Banner>
  );
}

function AutoTopUpSettingRow({ row, onTurnOff }: { row: AutoTopUpRow; onTurnOff: () => void }) {
  return (
    <SettingRow
      label={AUTO_TOP_UP_LABEL}
      hint={row.detail ?? undefined}
      data-testid="credits-auto-top-up"
    >
      <StatusChip label={row.state} tone={row.tone} data-testid="credits-auto-top-up-state" />
      {row.canTurnOff && (
        <Button size="sm" variant="outline" onClick={onTurnOff}>
          Turn off
        </Button>
      )}
    </SettingRow>
  );
}

function PurchaseTitle({ row }: { row: CreditPurchaseRow }) {
  if (!row.tag) return row.title;
  return (
    <>
      {row.title} <StatusChip label={row.tag} tone="neutral" />
    </>
  );
}

function PurchaseRow({ row }: { row: CreditPurchaseRow }) {
  return (
    <SettingRow
      label={<PurchaseTitle row={row} />}
      hint={row.detail}
      data-testid="credit-purchase-row"
    >
      <Text
        textStyle="bodySm"
        fontVariantNumeric="tabular-nums"
        textDecoration={row.struck ? "line-through" : undefined}
        color={row.struck ? "fg.muted" : undefined}
        data-struck={row.struck || undefined}
      >
        {row.value}
      </Text>
      {row.chip && <StatusChip label={row.chip.label} tone={row.chip.tone} />}
    </SettingRow>
  );
}

export function CreditsBox({
  balanceUsd,
  runningLow,
  planText,
  spentThisMonthUsd,
  expiringIn30DaysUsd,
  purchases,
  canBuy,
  onAddCredits,
  uses,
  autoTopUp,
  onTurnOffAutoTopUp,
}: {
  balanceUsd: number;
  runningLow: boolean;
  /** "Pay as you go", "Free" or the plan's name. */
  planText: string;
  spentThisMonthUsd: number;
  expiringIn30DaysUsd: number;
  purchases: CreditPurchaseRow[];
  /** Holds subscription:manage; anyone else sees the balance and cannot buy. */
  canBuy: boolean;
  onAddCredits: () => void;
  /** The released uses: the box promises only those. */
  uses: CreditUses;
  /** Its row (null: not mentioned), its notice, and whether the card is still charged again. */
  autoTopUp: { row: AutoTopUpRow | null; banner: AutoTopUpBanner | null; chargesAgain: boolean };
  /** Asks before turning auto top-up off. */
  onTurnOffAutoTopUp: () => void;
}) {
  return (
    <VStack as="section" align="stretch" gap={3} data-testid="credits-box" aria-label="Credits">
      <HStack gap={2} align="center">
        <Wallet size={18} aria-hidden />
        <Heading as="h2" size="md">
          Credits
        </Heading>
      </HStack>
      <Text color="fg.muted" textStyle="bodySm" data-testid="credits-promise">
        {creditsPromiseOf({ ...uses, autoTopUpOn: autoTopUp.chargesAgain })}
      </Text>
      {autoTopUp.banner && <AutoTopUpNotice banner={autoTopUp.banner} />}
      <SettingList variant="boxed" data-testid="credits-rows">
        <SettingRow label="Current balance" hint={CREDITS_LAG_NOTE} data-testid="credits-balance">
          {runningLow && (
            <StatusChip label="Running low" tone="warning" data-testid="credits-running-low" />
          )}
          <Amount testId="credits-balance-amount">{formatCreditUsd(balanceUsd)}</Amount>
          <AddCreditsButton canBuy={canBuy} onAddCredits={onAddCredits} />
        </SettingRow>
        {autoTopUp.row && (
          <AutoTopUpSettingRow row={autoTopUp.row} onTurnOff={onTurnOffAutoTopUp} />
        )}
        <SettingRow label="Your current plan" data-testid="credits-plan">
          <Amount testId="credits-plan-name">{planText}</Amount>
        </SettingRow>
        <SettingRow
          label="Usage this month"
          hint="Spent from credits"
          data-testid="credits-spent-this-month"
        >
          <Amount>{formatCreditUsd(spentThisMonthUsd)}</Amount>
        </SettingRow>
        <SettingRow label="Credits expiring in the next 30 days" data-testid="credits-expiring">
          <Amount>{formatCreditUsd(expiringIn30DaysUsd)}</Amount>
        </SettingRow>
      </SettingList>
      {!canBuy && (
        <Text textStyle="bodySm" color="fg.muted" data-testid="credits-admin-only">
          {CREDITS_ADMIN_ONLY}.
        </Text>
      )}
      {purchases.length > 0 && (
        <SettingList variant="boxed" data-testid="credit-purchases">
          {purchases.map((row) => (
            <PurchaseRow key={row.id} row={row} />
          ))}
        </SettingList>
      )}
    </VStack>
  );
}
