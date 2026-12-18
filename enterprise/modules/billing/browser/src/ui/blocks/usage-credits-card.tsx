/**
 * What prepaid credits paid this month on the Usage page, and what is left (ADR-250).
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */

import { Link } from "@langwatch/browser-host/link";
import { Card } from "@langwatch/design-system/card";
import { HStack, Text } from "@langwatch/design-system/primitives";
import { SettingList, SettingRow } from "@langwatch/design-system/settings-card";
import { PLAN_AND_BILLING_PATH } from "@langwatch/enterprise-billing-client";
import { ArrowRight } from "lucide-react";

import { CREDITS_LAG_NOTE, formatCreditUsd } from "../../model/credits-box.ts";

function Value({ children, testId }: { children: string; testId: string }) {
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

export function UsageCreditsCard({
  spentThisMonthUsd,
  balanceUsd,
}: {
  spentThisMonthUsd: number;
  balanceUsd: number;
}) {
  return (
    <Card
      data-testid="usage-credits-card"
      title="Paid from credits"
      actions={
        <Link href={PLAN_AND_BILLING_PATH} textStyle="bodySm" data-testid="usage-credits-link">
          <HStack as="span" gap={1}>
            Credits on Plan & billing <ArrowRight size={14} aria-hidden />
          </HStack>
        </Link>
      }
    >
      <SettingList variant="boxed">
        <SettingRow label="Strict checks and model calls" hint="Used from credits this month">
          <Value testId="usage-credits-spent">{formatCreditUsd(spentThisMonthUsd)}</Value>
        </SettingRow>
        <SettingRow label="Balance" hint={CREDITS_LAG_NOTE}>
          <Value testId="usage-credits-balance">{formatCreditUsd(balanceUsd)}</Value>
        </SettingRow>
      </SettingList>
    </Card>
  );
}
