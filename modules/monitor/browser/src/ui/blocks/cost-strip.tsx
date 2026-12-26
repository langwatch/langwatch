/**
 * The strip under the editor: matched traces, model calls and cost a day for the statement, the
 * daily cap, and what they were counted on. ADR-243.
 */
import { HStack, Separator, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { Clock } from "lucide-react";

import type { CostEstimate } from "../../behavior/use-online-evaluation-estimate.ts";
import { promptCacheShareText } from "../../model/online-evaluation-price.ts";
import { DailyCap, type DailyCapField } from "./daily-cap.tsx";

type Estimated = Extract<CostEstimate, { status: "estimated" }>;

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

function costPerDay({ estimate, engine }: Pick<Estimated, "estimate" | "engine">): string {
  const { costPerDayUsd: cost, costPerCallUsd, calls } = estimate;
  if (cost === null) return "Not priced";
  // Calls counted as a floor cost at least this, unless a call is free or, as for PII detection,
  // priced at the most it can cost.
  const isFloor = calls.isAtLeast && costPerCallUsd !== 0 && engine !== "pii";
  if (isFloor) return `at least ${USD.format(cost)} a day`;
  if (cost > 0 && cost < 0.01) return "under $0.01 a day";
  return `${USD.format(cost)} a day`;
}

function Cell({
  label,
  value,
  isLoading,
  testId,
}: {
  label: string;
  value: string;
  isLoading: boolean;
  testId?: string;
}) {
  return (
    <VStack align="start" gap={0} flexShrink={0} data-testid={testId}>
      <Text textStyle="2xs" color="fg.muted" lineHeight="1.4">
        {label}
      </Text>
      {isLoading ? (
        <Skeleton height="18px" width="72px" marginTop={0.5} />
      ) : (
        <Text
          textStyle="sm"
          fontWeight="semibold"
          fontVariantNumeric="tabular-nums"
          lineHeight="1.4"
          whiteSpace="nowrap"
        >
          {value}
        </Text>
      )}
    </VStack>
  );
}

const PRICED_AS = {
  llm_judge: "priced as the LLM judge's model",
  decision: "priced as the Decision model",
  code: "code calls no model",
  query: "the query's own result calls no model",
  pii: "at most the LangWatch PII model's rate per character read; free-listed and self-hosted organizations pay nothing",
  specialised: "topic clustering uses the project's topic models",
} as const;

function noteOf(estimate: CostEstimate): string {
  switch (estimate.status) {
    case "estimated":
      return [
        `Estimated on the last ${estimate.estimate.window.days === 1 ? "24 hours" : "7 days"}`,
        ...(estimate.engine ? [PRICED_AS[estimate.engine]] : []),
      ].join(", ");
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

export function CostStrip({
  estimate,
  dailyCap,
  promptCacheShare,
}: {
  estimate: CostEstimate;
  /** The spend cap; absent for a judge that calls no model. */
  dailyCap?: DailyCapField | undefined;
  /** The share of the judge's input its saved runs read from the prompt cache (ADR-249). */
  promptCacheShare?: number | null | undefined;
}) {
  const figures = estimate.status === "estimated" ? estimate.estimate : undefined;
  const cached = promptCacheShareText(promptCacheShare);
  const isLoading = estimate.status === "counting";
  const empty = "None yet";

  return (
    <HStack
      data-testid="cost-strip"
      gap={4}
      flexWrap={{ base: "wrap", md: "nowrap" }}
      minHeight="56px"
      paddingLeft={6}
      // Clears the Ask Langy pill the shell pins to the bottom right corner.
      paddingRight={40}
      paddingY={2}
      borderTopWidth="1px"
      borderColor="border"
      bg="bg.panel"
      flexShrink={0}
    >
      <HStack as="output" aria-live="polite" gap={4} flexShrink={0}>
        <Cell
          label="Matched"
          value={figures ? perDay(figures.matched) : empty}
          isLoading={isLoading}
        />
        <Separator orientation="vertical" height="28px" />
        <Cell
          label="Model calls"
          value={figures ? perDay(figures.calls) : empty}
          isLoading={isLoading}
        />
        <Separator orientation="vertical" height="28px" />
        <Cell
          label="Estimated cost"
          value={estimate.status === "estimated" ? costPerDay(estimate) : empty}
          isLoading={isLoading}
        />
      </HStack>
      {dailyCap && (
        <>
          <Separator orientation="vertical" height="28px" />
          <DailyCap cap={dailyCap} />
        </>
      )}
      {cached && (
        <>
          <Separator orientation="vertical" height="28px" />
          <Cell
            label="Prompt cache"
            value={cached}
            isLoading={false}
            testId="cost-strip-prompt-cache"
          />
        </>
      )}
      <HStack as="output" aria-live="polite" gap={1.5} color="fg.muted" minWidth={0} flex={1}>
        <Clock size={12} aria-hidden />
        <Text textStyle="xs" truncate data-testid="cost-strip-note">
          {noteOf(estimate)}
        </Text>
      </HStack>
    </HStack>
  );
}
