/**
 * The strip under the editor: matched traces, model calls and cost a day for the statement, and
 * what they were counted on. ADR-243.
 */
import { InputGroup } from "@langwatch/design-system/input-group";
import {
  Field,
  HStack,
  Input,
  Separator,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Clock, Shield } from "lucide-react";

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

const PRICED_AS = {
  llm_judge: "priced as the LLM judge's model",
  decision: "priced as the Decision model",
  code: "code calls no model",
  query: "the query's own result calls no model",
} as const;

function noteOf(estimate: CostEstimate): string {
  switch (estimate.status) {
    case "estimated":
      return `Estimated on the last ${estimate.estimate.window.days === 1 ? "24 hours" : "7 days"}, ${PRICED_AS[estimate.engine ?? "decision"]}`;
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

/** The daily spend cap the strip ends on: typed as text, checked on save (ADR-241). */
export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
}>;

function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" marginLeft="auto">
      <HStack gap={2}>
        <Shield size={14} />
        <Field.Label textStyle="sm" marginBottom={0} whiteSpace="nowrap">
          Daily cap
        </Field.Label>
        <InputGroup startElement="$" width="110px">
          <Input
            size="sm"
            inputMode="decimal"
            placeholder="No cap"
            value={cap.value}
            onChange={(event) => cap.onChange(event.target.value)}
            data-testid="daily-cap"
          />
        </InputGroup>
      </HStack>
      {cap.error && <Field.ErrorText>{cap.error}</Field.ErrorText>}
    </Field.Root>
  );
}

export function CostStrip({
  estimate,
  dailyCap,
}: {
  estimate: CostEstimate;
  dailyCap?: DailyCapField | undefined;
}) {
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
      {dailyCap && <DailyCap cap={dailyCap} />}
    </HStack>
  );
}
