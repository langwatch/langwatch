/**
 * What LangWatch's own models cost this month and what is left of the free allowance, on the
 * Usage page. A figure that could not be read is said, never shown as zero.
 * @see specs/licensing/usage-page.feature
 */
import { Card } from "@langwatch/design-system/card";
import { Button, Text } from "@langwatch/design-system/primitives";
import { SettingList, SettingRow } from "@langwatch/design-system/settings-card";
import { FREE_ALLOWANCE_LABEL, freeAllowanceText } from "@langwatch/instant-eval-client";

import type { ModelsFigure } from "../../behavior/use-models-spend.ts";
import { modelsSpendText } from "../../model/usage-models-spend.ts";

export type UsageModelsCardProps = {
  spent: ModelsFigure<{ usd: number; isPartial: boolean }>;
  allowance: ModelsFigure<{ budgetUsd: number; remainingUsd: number } | null>;
};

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

/** The failure is the row's hint so the label keeps its column; only the button is the value. */
function UnavailableRow({
  label,
  what,
  retry,
}: {
  label: string;
  what: string;
  retry: () => void;
}) {
  return (
    <SettingRow label={label} hint={`${what} could not be read just now.`}>
      <Button
        size="xs"
        variant="outline"
        aria-label={`Retry ${what.toLowerCase()}`}
        onClick={retry}
      >
        Retry
      </Button>
    </SettingRow>
  );
}

export function UsageModelsCard({ spent, allowance }: UsageModelsCardProps) {
  // A reader without the grant, or an organisation without the Models release, sees no money and
  // is not told of a failure. With no row to draw the card is left out, not shown as a title alone.
  const hasAllowanceRow =
    allowance.state === "unavailable" || (allowance.state === "read" && allowance.value !== null);
  if (spent.state === "forbidden" && !hasAllowanceRow) return null;
  // Only an organisation known to be on the free allowance is told its spend is not money owed.
  const isOnFreeAllowance = allowance.state === "read" && allowance.value !== null;
  const spendHint = (isPartial: boolean) =>
    `Strict checks, Instant Evals and model calls${isPartial ? ", for the projects you can access" : ""}.${
      isOnFreeAllowance ? " Includes what the free allowance covered, not money owed." : ""
    }`;
  return (
    <Card data-testid="usage-models-card" title="LangWatch models">
      <SettingList variant="boxed">
        {spent.state === "read" && (
          <SettingRow label="Spent this month" hint={spendHint(spent.value.isPartial)}>
            <Value testId="usage-models-spent">{modelsSpendText({ usd: spent.value.usd })}</Value>
          </SettingRow>
        )}
        {spent.state === "loading" && (
          <SettingRow label="Spent this month">
            <Text textStyle="bodySm" color="fg.muted" aria-busy="true">
              Loading
            </Text>
          </SettingRow>
        )}
        {spent.state === "unavailable" && (
          <UnavailableRow label="Spent this month" what="Spend this month" retry={spent.retry} />
        )}
        {allowance.state === "read" && allowance.value !== null && (
          <SettingRow
            label="One-off free allowance"
            hint={`${FREE_ALLOWANCE_LABEL}. Not renewed each month.`}
          >
            <Value testId="usage-models-allowance">{freeAllowanceText(allowance.value)}</Value>
          </SettingRow>
        )}
        {allowance.state === "unavailable" && (
          <UnavailableRow
            label="One-off free allowance"
            what="The free allowance"
            retry={allowance.retry}
          />
        )}
      </SettingList>
    </Card>
  );
}
