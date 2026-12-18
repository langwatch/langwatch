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
} as const;

/** One name for the hosted model, the one the model picker shows. */
const HOSTED_NAME = "Instant (preview)";

function pricedAs({ estimate, engine }: Extract<CostEstimate, { status: "estimated" }>): string {
  const kind = engine ?? "decision";
  if (estimate.pricing.basis === "own_model") {
    return "your own decision model is billed by its provider";
  }
  if (estimate.pricing.basis === "unpriced") {
    // No call size means the size could not be read, whatever the engine; else no rate is known.
    return estimate.pricing.tokensPerCall === null
      ? "the size of a call could not be read"
      : "this model has no known price";
  }
  let priced: string = PRICED_AS[kind];
  if (estimate.pricing.basis === "routed_decision_average") {
    priced = `priced at the ${HOSTED_NAME} average rate`;
  } else if (estimate.pricing.basis === "routed_judge_price") {
    priced = `priced at the ${HOSTED_NAME} rate`;
  }
  // The price is per call; the size of a call lets it be set against a price per million tokens.
  const { tokensPerCall } = estimate.pricing;
  return tokensPerCall === null || kind === "code" || kind === "query"
    ? priced
    : `${priced}, about ${COUNT.format(tokensPerCall)} tokens a call`;
}

const WITHHELD_NOTE = {
  no_decision_model: "Turn on Instant Evals in the trace search bar to see a cost",
  no_model_picked: "Pick a decision model to see a cost",
  model_not_callable: "Pick a model your project can call to see a cost",
} as const;

function noteOf(estimate: CostEstimate): string {
  switch (estimate.status) {
    case "estimated":
      if (estimate.withheld) return WITHHELD_NOTE[estimate.withheld];
      return [
        `Estimated on the last ${estimate.estimate.window.days === 1 ? "24 hours" : "7 days"}`,
        ...(estimate.engine ? [pricedAs(estimate)] : []),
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

/** The daily spend cap the strip ends on: typed as text, checked on save (ADR-241). */
export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
}>;

function DailyCap({ cap, order }: { cap: DailyCapField; order: { base: number; xl: number } }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" marginLeft="auto" flexShrink={0} order={order}>
      <HStack gap={2} color="fg.muted">
        <Shield size={14} />
        <Field.Label textStyle="xs" fontWeight="normal" marginBottom={0} whiteSpace="nowrap">
          Daily cap
        </Field.Label>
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
  const note = noteOf(estimate);

  return (
    <HStack
      data-testid="cost-strip"
      as="output"
      aria-live="polite"
      gap={4}
      flexWrap={{ base: "wrap", xl: "nowrap" }}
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
        value={
          figures && estimate.status === "estimated" && !estimate.withheld
            ? costPerDay(figures.costPerDayUsd)
            : empty
        }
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
      <HStack
        gap={1.5}
        color="fg.muted"
        minWidth={0}
        flex={{ base: "1 1 100%", xl: 1 }}
        // Below xl the note takes its own line, above the cap, so it is read whole, not cut.
        order={{ base: 1, xl: 0 }}
        alignItems="flex-start"
      >
        <Clock size={12} aria-hidden style={{ flexShrink: 0, marginTop: 3 }} />
        <Text textStyle="xs" title={note} data-testid="cost-strip-note">
          {note}
        </Text>
      </HStack>
      {dailyCap && <DailyCap cap={dailyCap} order={{ base: 0, xl: 1 }} />}
    </HStack>
  );
}
