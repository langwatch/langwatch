/**
 * What LangWatch's own models cost this month and what is left of the free allowance, on the
 * Usage page. A figure that could not be read is said, never shown as zero.
 * @see specs/licensing/usage-page.feature
 */
import { Card } from "@langwatch/design-system/card";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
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

function Unavailable({ what, retry }: { what: string; retry: () => void }) {
  return (
    <HStack gap={2}>
      <Text textStyle="bodySm" color="fg.muted">
        {`${what} could not be read just now.`}
      </Text>
      <Button
        size="xs"
        variant="outline"
        aria-label={`Retry ${what.toLowerCase()}`}
        onClick={retry}
      >
        Retry
      </Button>
    </HStack>
  );
}

export function UsageModelsCard({ spent, allowance }: UsageModelsCardProps) {
  // A reader without the grant sees no money, and is not told of a failure either.
  if (spent.state === "forbidden" && allowance.state === "forbidden") return null;
  return (
    <Card data-testid="usage-models-card" title="LangWatch models">
      <SettingList variant="boxed">
        {spent.state === "read" && (
          <SettingRow
            label="Spent this month"
            hint={
              spent.value.isPartial
                ? "Strict checks, Instant Evals and model calls, for the projects you can access"
                : "Strict checks, Instant Evals and model calls"
            }
          >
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
          <SettingRow label="Spent this month">
            <Unavailable what="Spend this month" retry={spent.retry} />
          </SettingRow>
        )}
        {allowance.state === "read" && allowance.value !== null && (
          <SettingRow label="Free allowance" hint={FREE_ALLOWANCE_LABEL}>
            <Value testId="usage-models-allowance">{freeAllowanceText(allowance.value)}</Value>
          </SettingRow>
        )}
        {allowance.state === "unavailable" && (
          <SettingRow label="Free allowance">
            <Unavailable what="The free allowance" retry={allowance.retry} />
          </SettingRow>
        )}
      </SettingList>
    </Card>
  );
}
