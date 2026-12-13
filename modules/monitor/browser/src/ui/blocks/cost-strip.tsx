/**
 * The strip under the editor: matched traces, model calls and cost a day for the statement, and
 * what they were counted on. ADR-243.
 */
import { HStack, Separator, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { Clock } from "lucide-react";

import type { CostEstimate } from "../../behavior/use-online-evaluation-estimate.ts";

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function perDay({ perDay, isAtLeast }: { perDay: number; isAtLeast: boolean }): string {
  return `${isAtLeast ? "at least " : ""}${COUNT.format(perDay)} a day`;
}

function costPerDay(cost: number | null): string {
  if (cost === null) return "Not priced";
  if (cost > 0 && cost < 0.01) return "under $0.01 a day";
  return `${USD.format(cost)} a day`;
}

function Cell({ label, value, isLoading }: { label: string; value: string; isLoading: boolean }) {
  return (
    <VStack align="start" gap={0} minWidth="120px">
      <Text textStyle="xs" color="fg.muted">
        {label}
      </Text>
      {isLoading ? (
        <Skeleton height="20px" width="80px" marginTop={0.5} />
      ) : (
        <Text textStyle="md" fontWeight="semibold" fontVariantNumeric="tabular-nums">
          {value}
        </Text>
      )}
    </VStack>
  );
}

function noteOf(estimate: CostEstimate): string {
  switch (estimate.status) {
    case "estimated":
      return `Estimated on the last ${estimate.estimate.window.days === 1 ? "24 hours" : "7 days"}, priced as the Decision model`;
    case "refused":
      return estimate.message;
    case "failed":
      return "Couldn't estimate the cost. It is counted again on your next edit.";
    case "waiting":
      return "Estimated once the query parses";
    case "counting":
      return "Counting matching traces";
  }
}

export function CostStrip({ estimate }: { estimate: CostEstimate }) {
  const figures = estimate.status === "estimated" ? estimate.estimate : undefined;
  const isLoading = estimate.status === "counting";
  const empty = "None yet";

  return (
    <HStack
      data-testid="cost-strip"
      as="output"
      aria-live="polite"
      gap={5}
      paddingX={5}
      paddingY={3}
      borderTopWidth="1px"
      borderColor="border"
      bg="bg.panel"
      flexWrap="wrap"
    >
      <Cell
        label="Matched"
        value={figures ? perDay(figures.matched) : empty}
        isLoading={isLoading}
      />
      <Separator orientation="vertical" height="32px" />
      <Cell
        label="Model calls"
        value={figures ? perDay(figures.calls) : empty}
        isLoading={isLoading}
      />
      <Separator orientation="vertical" height="32px" />
      <Cell
        label="Estimated cost"
        value={figures ? costPerDay(figures.costPerDayUsd) : empty}
        isLoading={isLoading}
      />
      <HStack gap={1.5} color="fg.muted" minWidth={0}>
        <Clock size={14} />
        <Text textStyle="xs" data-testid="cost-strip-note">
          {noteOf(estimate)}
        </Text>
      </HStack>
    </HStack>
  );
}
