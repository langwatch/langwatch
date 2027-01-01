/**
 * The strip under the editor: matched traces, model calls and cost a day for the statement, the
 * daily cap, and what stops them from being priced. A judge without a model shows no calls.
 * ADR-243.
 */
import { HStack, Separator, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import type { CostEstimate, KeptCounts } from "../../behavior/use-online-evaluation-estimate.ts";
import { LANGWATCH_JUDGE_MODEL } from "../../model/decision-models.ts";
import { promptCacheShareText } from "../../model/online-evaluation-price.ts";
import { CostHelp } from "../elements/cost-help.tsx";
import { LangyLight } from "../elements/langy-light.tsx";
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
  help,
}: {
  label: string;
  value: string;
  isLoading: boolean;
  testId?: string;
  /** What explains the figure, beside its label. */
  help?: ReactNode;
}) {
  return (
    // The room of a usual figure, so one that is worked out again moves nothing beside it.
    <VStack align="start" gap={0} flexShrink={0} minWidth="84px" data-testid={testId}>
      <HStack gap={0.5}>
        <Text textStyle="2xs" color="fg.muted" lineHeight="1.4">
          {label}
        </Text>
        {help}
      </HStack>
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
  pii: "at most the LangWatch PII model's rate per character read; free-listed and self-hosted organizations pay nothing",
  specialised: "topic clustering uses the project's topic models",
} as const;

/** Why a Decision model's call is skipped, said in place of the days counted. */
const SKIPPED_NOTE: Partial<Record<string, string>> = {
  hosted_off: "Hosted models are off for this organization",
  own_unavailable: "This model can't run here",
};

/** What the calls are priced as, once an engine that calls a model is picked. */
function pricedAs({
  estimate,
  engine: kind,
  modelName,
}: Estimated & { modelName: string }): string | undefined {
  if (!kind || kind === "code" || kind === "query") return undefined;
  if (kind === "specialised") return PRICED_AS.specialised;
  if (estimate.pricing.detail === "own_model") {
    return "your own decision model is billed by its provider";
  }
  if (estimate.pricing.basis === "unpriced") {
    // No call size means the size could not be read, whatever the engine; else no rate is known.
    return estimate.pricing.tokensPerCall === null
      ? "the size of a call could not be read"
      : "this model has no known price";
  }
  let priced: string = PRICED_AS[kind];
  if (estimate.pricing.detail === "routed_judge_price") {
    priced = `priced at the ${modelName} rate`;
  }
  // The price is per call; the size of a call lets it be set against a price per million tokens.
  const { tokensPerCall } = estimate.pricing;
  return tokensPerCall === null
    ? priced
    : `${priced}, about ${COUNT.format(tokensPerCall)} tokens a call`;
}

const WITHHELD_NOTE = {
  no_decision_model: "Set up a decision model to see a cost",
  no_model_picked: "Choose a model to see a cost",
  model_not_callable: "Choose a model your project can call to see a cost",
} as const;

/** Why there is no cost to show, said on the strip; nothing while there is one or it is coming. */
function problemOf({
  estimate,
  modelName,
}: {
  estimate: CostEstimate;
  modelName: string;
}): string | undefined {
  switch (estimate.status) {
    case "estimated": {
      if (estimate.withheld) return WITHHELD_NOTE[estimate.withheld];
      const { detail } = estimate.estimate.pricing;
      if (detail === "hosted_off" && modelName === LANGWATCH_JUDGE_MODEL.label) {
        return `${modelName} is not turned on for this organization`;
      }
      return estimate.engine && SKIPPED_NOTE[detail ?? ""];
    }
    case "refused":
      return estimate.message;
    case "failed":
      return "Couldn't estimate the cost. It is counted again on your next edit.";
    default:
      return undefined;
  }
}

/** What the figures were counted on and priced as; nothing where the strip says what is wrong. */
function helpOf({
  estimate,
  modelName,
}: {
  estimate: CostEstimate;
  modelName: string;
}): string | undefined {
  if (problemOf({ estimate, modelName }) !== undefined) return undefined;
  switch (estimate.status) {
    case "estimated": {
      const counted = `Estimated on the last ${estimate.estimate.window.days === 1 ? "24 hours" : "7 days"}`;
      const priced = pricedAs({ ...estimate, modelName });
      return priced ? `${counted}, ${priced}` : counted;
    }
    case "waiting":
      return "Estimated once the query parses";
    case "counting":
      return estimate.kept ? "Working out the cost" : "Counting matching traces";
    default:
      return undefined;
  }
}

/** The counts to show: the estimate's own, or those a new estimate of the same matches keeps. */
function countsOf(estimate: CostEstimate): KeptCounts | undefined {
  if (estimate.status === "estimated") return estimate.estimate;
  return estimate.status === "counting" ? estimate.kept : undefined;
}

export function CostStrip({
  estimate,
  hasModelCalls,
  modelName,
  dailyCap,
  promptCacheShare,
}: {
  estimate: CostEstimate;
  /** Whether the judge picked calls a model; its calls are not shown when it calls none. */
  hasModelCalls: boolean;
  /** The picked model as its picker names it. */
  modelName: string;
  /** The spend cap; absent for a judge that calls no model. */
  dailyCap?: DailyCapField | undefined;
  /** The share of the judge's input its saved runs read from the prompt cache (ADR-249). */
  promptCacheShare?: number | null | undefined;
}) {
  const figures = countsOf(estimate);
  const cached = promptCacheShareText(promptCacheShare);
  const isLoading = estimate.status === "counting";
  const empty = "None yet";
  const problem = problemOf({ estimate, modelName });
  const help = helpOf({ estimate, modelName });

  return (
    <HStack
      data-testid="cost-strip"
      gap={4}
      flexWrap="wrap"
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
          isLoading={isLoading && !figures?.matched}
        />
        <Separator orientation="vertical" height="28px" />
        {hasModelCalls && (
          <>
            <Cell
              label="Model calls"
              value={figures?.calls ? perDay(figures.calls) : empty}
              isLoading={isLoading && !figures?.calls}
            />
            <Separator orientation="vertical" height="28px" />
          </>
        )}
        <Cell
          label="Estimated cost"
          value={
            estimate.status === "estimated" && !estimate.withheld ? costPerDay(estimate) : empty
          }
          isLoading={isLoading}
          help={help && <CostHelp text={help} />}
        />
      </HStack>
      {dailyCap && (
        <>
          <Separator orientation="vertical" height="28px" />
          <LangyLight mark={dailyCap.mark} label="daily cap" testId="langy-daily-cap">
            <DailyCap cap={dailyCap} />
          </LangyLight>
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
      <HStack
        as="output"
        aria-live="polite"
        color="fg.muted"
        minWidth={0}
        // Takes its own line where little room is left, as beside Langy's panel.
        flex={problem ? "1 1 240px" : undefined}
      >
        {problem && (
          <Text textStyle="xs" title={problem} data-testid="cost-strip-note">
            {problem}
          </Text>
        )}
      </HStack>
    </HStack>
  );
}
