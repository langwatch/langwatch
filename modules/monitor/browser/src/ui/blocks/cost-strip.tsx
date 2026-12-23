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
import { promptCacheShareText } from "../../model/online-evaluation-price.ts";
import { DailyCapHelp } from "../elements/daily-cap-help.tsx";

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

/** The daily spend cap the strip ends on: typed as text, checked on save (ADR-275). */
export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
  /** The evaluator is a workflow, whose inner evaluators the cap does not count. */
  isWorkflow?: boolean | undefined;
}>;

function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" marginLeft="auto" flexShrink={0}>
      <HStack gap={2} color="fg.muted">
        <Shield size={14} />
        <Field.Label textStyle="xs" fontWeight="normal" marginBottom={0} whiteSpace="nowrap">
          Daily cap
        </Field.Label>
        <DailyCapHelp isWorkflow={cap.isWorkflow} />
        <InputGroup startElement="$" width="96px">
          <Input
            size="sm"
            fontWeight="semibold"
            fontVariantNumeric="tabular-nums"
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
  promptCacheShare,
}: {
  estimate: CostEstimate;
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
      as="output"
      aria-live="polite"
      gap={4}
      flexWrap={{ base: "wrap", md: "nowrap" }}
      minHeight="56px"
      paddingLeft={6}
      // Clears the Langy orb the shell pins to the bottom right corner.
      paddingRight={20}
      paddingY={2}
      borderTopWidth="1px"
      borderColor="border"
      bg="bg.panel"
      flexShrink={0}
    >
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
        value={figures ? costPerDay(figures.costPerDayUsd) : empty}
        isLoading={isLoading}
      />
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
      <HStack gap={1.5} color="fg.muted" minWidth={0} flex={1}>
        <Clock size={12} aria-hidden />
        <Text textStyle="xs" truncate data-testid="cost-strip-note">
          {noteOf(estimate)}
        </Text>
      </HStack>
      {dailyCap && <DailyCap cap={dailyCap} />}
    </HStack>
  );
}
