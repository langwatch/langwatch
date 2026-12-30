/**
 * What an Instant Eval costs us and what it costs the customer. An unrouted judgement is priced
 * from its input tokens at the classifier's published rate; a routed one from the summed cost of
 * its calls (input and output tokens at per-backend prices), at the same markup.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 * @see modules/instant-eval-judge/specs/instant-eval-judge-pricing.feature
 */

import type {
  InstantEvalJudgeRoutePricing,
  InstantEvalSearchCeilingRates,
} from "./instant-eval-judge-route.ts";
import type { InstantEvalPricing } from "./instant-eval-judge.api.ts";

/** The shipped rate, measured September 2026. The markup applies to every plan. */
export const INSTANT_EVAL_PRICING: InstantEvalPricing = {
  usdPerMillionInputTokens: 0.042,
  markup: 1.3,
};

/**
 * The model the ledger names for an unrouted judgement: the public id Instant is listed under.
 * Earlier rows keep `langwatch-instant-preview`, `langwatch-evals-preview` or `jev`; no backfill.
 */
export const INSTANT_EVAL_SPEND_MODEL = "langwatch/instant-preview";

/**
 * The request type every Instant Eval spend row carries on `gateway_spend`, the one the meter
 * and the run check sum. Gateway writes it on a judge call's ledger row, so the leaf owns it.
 */
export const INSTANT_EVAL_REQUEST_TYPE = "instant_eval";

/**
 * The request type of a paid API call to LangWatch models (ADR-252 decision 5): billed from credits
 * or the Instant Evals meter, never counted against the $1 free allowance.
 */
export const LANGWATCH_MODELS_REQUEST_TYPE = "langwatch_models";

/**
 * The rate identity stamped on an outcome. A judgement has no model registry,
 * so it stamps the two published numbers it was priced with: a price change
 * changes the stamp, which tells a replay from a re-rating.
 */
export function instantEvalRateVersion(pricing: InstantEvalPricing = INSTANT_EVAL_PRICING): string {
  return `instant_eval@${pricing.usdPerMillionInputTokens}x${pricing.markup}`;
}

const TOKENS_PER_MILLION = 1_000_000;

/** The ledger keeps integer nano-USD, so amounts round to nine decimals. */
export const NANO_USD_PER_USD = 1_000_000_000;

/** A dollar amount rounded to the ledger's nano-USD unit, with no float noise past it. */
export function toNanoUsdPrecision(usd: number): number {
  return Math.round(usd * NANO_USD_PER_USD) / NANO_USD_PER_USD;
}

/** What the judge charged us for these input tokens. */
export function instantEvalCostUsd({
  inputTokens,
  pricing = INSTANT_EVAL_PRICING,
}: {
  inputTokens: number;
  pricing?: InstantEvalPricing;
}): number {
  if (inputTokens <= 0) return 0;
  return toNanoUsdPrecision((inputTokens / TOKENS_PER_MILLION) * pricing.usdPerMillionInputTokens);
}

/** What the customer is charged for a cost of ours. */
export function instantEvalPriceUsd({
  costUsd,
  pricing = INSTANT_EVAL_PRICING,
}: {
  costUsd: number;
  pricing?: InstantEvalPricing;
}): number {
  return toNanoUsdPrecision(costUsd * pricing.markup);
}

/**
 * The one dollar an organization the meter does not bill may spend on Instant Evals. The judge
 * owns the check (ADR-174 decisions 12, 13); runs and judged queries read the same figure.
 */
export const INSTANT_EVAL_FREE_BUDGET_USD = 1;

/** The public prices: the hosted classifier's published rate only. */
export const INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING: InstantEvalJudgeRoutePricing = {
  version: "default",
  backends: {
    jev: {
      usdPerMillionInputTokens: INSTANT_EVAL_PRICING.usdPerMillionInputTokens,
      usdPerMillionOutputTokens: 0,
    },
  },
};

/**
 * A routed query's or run's cost ceiling per million judged tokens, in our cost (ADR-190
 * decision 13, the one home of the number). The default 4,000,000-token query budget gives a
 * flat 0.60 USD ceiling, 0.78 USD held at the markup.
 */
const INSTANT_EVAL_ROUTED_CEILING_USD_PER_MILLION = 0.15;

/** What a judged query sends, and what the deployed prices say one request can cost at worst. */
export type InstantEvalRoutedQueryAsk = Readonly<{
  /** Input tokens, each text counted once per question. */
  judgedTokens: number;
  /** Questions summed over the requests. */
  askedQuestions: number;
  requests: number;
  oneRequestNanoUsd: number;
  rates?: InstantEvalSearchCeilingRates | undefined;
}>;

/**
 * A routed judged query's cost ceiling, in nano-USD (ADR-190 decision 13): what its own requests
 * cost at the deployed rates plus one worst case, or room to send them all at once up to the token
 * budget's flat ceiling, whichever is more. With no `ask`, the flat ceiling.
 */
export function instantEvalRoutedQueryCeilingNanoUsd({
  queryTokenBudget,
  ask,
}: {
  queryTokenBudget: number;
  ask?: InstantEvalRoutedQueryAsk | undefined;
}): number {
  const flatNanoUsd = Math.round(
    (queryTokenBudget / TOKENS_PER_MILLION) *
      INSTANT_EVAL_ROUTED_CEILING_USD_PER_MILLION *
      NANO_USD_PER_USD,
  );
  if (!ask) return flatNanoUsd;
  const { oneRequestNanoUsd, requests, ...asked } = ask;
  return Math.max(
    instantEvalRoutedRunCeilingNanoUsd({ ...asked, oneRowHeadroomNanoUsd: oneRequestNanoUsd }),
    Math.min(Math.ceil(oneRequestNanoUsd) * requests, flatNanoUsd),
  );
}

/**
 * A routed run's cost ceiling in nano-USD, frozen at creation (ADR-190 decision 14): a query's
 * rate per million judged tokens plus one row's worst case, so a one-row run can hold its first
 * send. `judgedTokens` counts the text once per question; `rates` are the deployed prices' own.
 */
export function instantEvalRoutedRunCeilingNanoUsd({
  judgedTokens,
  askedQuestions = 0,
  oneRowHeadroomNanoUsd,
  rates = {
    usdPerMillionTokens: INSTANT_EVAL_ROUTED_CEILING_USD_PER_MILLION,
    usdPerMillionQuestions: 0,
  },
}: {
  judgedTokens: number;
  /** Questions times rows: an LLM leg pays its prompt and answer once for each. */
  askedQuestions?: number;
  oneRowHeadroomNanoUsd: number;
  rates?: InstantEvalSearchCeilingRates | undefined;
}): number {
  const usd =
    (judgedTokens / TOKENS_PER_MILLION) * rates.usdPerMillionTokens +
    (askedQuestions / TOKENS_PER_MILLION) * rates.usdPerMillionQuestions;
  return Math.round(usd * NANO_USD_PER_USD) + Math.ceil(oneRowHeadroomNanoUsd);
}

/** The model the ledger names for a routed judgement: one product, whichever backend answered. */
export const INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL = "langwatch-judge";

/** The rate identity a routed judgement's priced fact carries: the route prices and the markup. */
export function instantEvalJudgeRouteRateVersion({
  routePricing,
  pricing = INSTANT_EVAL_PRICING,
}: {
  routePricing: InstantEvalJudgeRoutePricing;
  pricing?: InstantEvalPricing;
}): string {
  return `instant_eval_judge_router@${routePricing.version}x${pricing.markup}`;
}

/**
 * What a judgement, page or run cost us: the routed calls' summed cost, plus the tokens no route
 * covered at the published rate. Zero routed tokens is an unrouted spend, priced as before.
 */
export function instantEvalSpentCostUsd({
  inputTokens,
  costNanoUsd = 0,
  routedInputTokens = 0,
  pricing = INSTANT_EVAL_PRICING,
}: {
  inputTokens: number;
  costNanoUsd?: number | undefined;
  /** The tokens `costNanoUsd` covers; the rest are priced at the published rate. */
  routedInputTokens?: number | undefined;
  pricing?: InstantEvalPricing;
}): number {
  const unroutedUsd = instantEvalCostUsd({ inputTokens: inputTokens - routedInputTokens, pricing });
  return toNanoUsdPrecision(costNanoUsd / NANO_USD_PER_USD + unroutedUsd);
}

/** The routed part of a spend: the summed routed cost and the input tokens it covers. */
export type InstantEvalRoutedSpend = Readonly<{ costNanoUsd: number; routedInputTokens: number }>;

/**
 * The routed part of a page's, run's or query's spend, or undefined when nothing was routed. Routed
 * tokens or a routed cost above zero mark it, so a cost that covers no input tokens (a backend
 * that bills output alone) is billed too. The one rule for "routed" past a single judgement.
 */
export function pickInstantEvalRoutedSpend({
  costNanoUsd = 0,
  routedInputTokens = 0,
}: {
  costNanoUsd?: number | undefined;
  routedInputTokens?: number | undefined;
}): InstantEvalRoutedSpend | undefined {
  if (costNanoUsd <= 0 && routedInputTokens <= 0) return undefined;
  return { costNanoUsd, routedInputTokens };
}

/**
 * Whether a judgement's, page's, run's or query's spend has anything to bill: input tokens, or a
 * routed cost above zero, which a leg billed for output alone carries with no input tokens. The
 * one gate every judge call, run and query records its spend behind; unrouted, it is tokens > 0.
 */
export function isInstantEvalSpendBillable({
  inputTokens,
  costNanoUsd = 0,
}: {
  inputTokens: number;
  costNanoUsd?: number | undefined;
}): boolean {
  return inputTokens > 0 || costNanoUsd > 0;
}

/**
 * One judgement's routed part. The router prices every judgement it returns, so a cost, zero
 * included, routes all of its input tokens; no cost is an unrouted judgement.
 */
export function pickInstantEvalJudgementRoutedSpend({
  inputTokens,
  costNanoUsd,
}: {
  inputTokens: number;
  costNanoUsd?: number | undefined;
}): InstantEvalRoutedSpend | undefined {
  if (costNanoUsd === undefined) return undefined;
  return pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens: inputTokens });
}

/** What the customer is charged for a judgement, page or run: its spent cost at the markup. */
export function instantEvalSpentPriceUsd({
  inputTokens,
  costNanoUsd,
  routedInputTokens,
  pricing = INSTANT_EVAL_PRICING,
}: {
  inputTokens: number;
  costNanoUsd?: number | undefined;
  routedInputTokens?: number | undefined;
  pricing?: InstantEvalPricing;
}): number {
  const costUsd = instantEvalSpentCostUsd({ inputTokens, costNanoUsd, routedInputTokens, pricing });
  return instantEvalPriceUsd({ costUsd, pricing });
}

/** Tokens added to every classifier send's bytes, for overhead and dense text. */
export const INSTANT_EVAL_CLASSIFIER_SEND_SLACK_TOKENS = 1_024;

/** The most input tokens a classifier send can bill: a token per byte, plus slack. */
export function instantEvalClassifierSendWorstCaseTokens({
  textBytes,
  questionsBytes,
}: {
  textBytes: number;
  questionsBytes: number;
}): number {
  return textBytes + questionsBytes + INSTANT_EVAL_CLASSIFIER_SEND_SLACK_TOKENS;
}
