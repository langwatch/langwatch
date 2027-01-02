/**
 * The Instant Evals judge, a dependency leaf that calls no peer (ADR-174 decision 13), and what a
 * judge is asked and answers, portable because the run, the wire and the judge all name them.
 *
 * @see modules/instant-eval/specs/classifier.feature
 */

import { moduleApi } from "@langwatch/module";
import { z } from "zod";

import type {
  InstantEvalJudgeRouteRequest,
  InstantEvalJudgeRouting,
  InstantEvalSearchCeilingRates,
} from "./instant-eval-judge-route.ts";
import type {
  InstantEvalScenarioJudgeAnswer,
  InstantEvalScenarioJudgeCall,
} from "./instant-eval-scenario-judge.ts";

/**
 * The judge call and the cloud classifier behind it (ADR-174 decisions 10, 13). It has no peer:
 * what it checks before each call comes from its own copies of its peers' facts, and the hosted
 * model switches from a channel bound to feature flags.
 */
export interface InstantEvalJudgeApi {
  /**
   * Whether LangWatch's hosted judge answers here: the classifier key, or on Cloud a route table
   * whose search slots can be called. Instant Evals asks this on its first call to choose it or
   * Connect, since a peer Api cannot be called at startup.
   */
  isClassifierConfigured(): Promise<boolean>;
  /**
   * One classification with LangWatch's key, priced by nobody: runs and judged queries record
   * theirs through `recordSpend`, and the search bar records none (ADR-144). Skips as
   * `classifier_not_configured` where there is no key.
   */
  classify(input: InstantEvalClassification): Promise<InstantEvalJudgement>;
  /**
   * One metered judge call: cloud only, unknown project, budget, classify, price, priced event.
   * A refusal is returned, never thrown, and calls no classifier. With an own decision model it
   * only classifies, at no price (ADR-182 decision 7).
   */
  judge(input: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer>;
  /**
   * One metered scenario judge call, on LangWatch Cloud only: each criterion is routed alone as a
   * `scenario_judge` question and the call is recorded as one priced fact. A refusal or an
   * unavailable judge is returned, never thrown, and a verdict is never made up.
   */
  judgeScenario(input: InstantEvalScenarioJudgeCall): Promise<InstantEvalScenarioJudgeAnswer>;
  /**
   * One metered completion in the caller's JSON schema (ADR-004): one `judge` call filled when the
   * schema fits, else one LLM call with the schema as its forced tool. Refusals are returned.
   */
  complete(input: InstantEvalJudgeCompletionCall): Promise<InstantEvalJudgeCompletionAnswer>;
  /**
   * Whether this install's route table can answer a scenario judge: it names a turn decision
   * backend an enabled LLM backend can take. A run is refused before it starts where not.
   */
  isScenarioJudgeConfigured(): Promise<boolean>;
  /**
   * Prices and records what an Instant Evals run or judged query spent, under the organization
   * the caller resolved, so no project is looked up (ADR-174 decision 13). Throws when the priced
   * fact cannot be stored, so a run's finish retries onto the same request id.
   */
  recordSpend(input: InstantEvalJudgeSpendRecord): Promise<void>;
  /**
   * An unrouted judged query's hold rates (ADR-190 d7): the hosted classifier's where it answers
   * the query, else the dearest base input rate a search or LLM-judge route could reach.
   * A routed query is held at its cost ceiling instead (ADR-190 d13).
   */
  queryHoldPricing(): Promise<InstantEvalPricing>;
  /**
   * Whether these questions really route with the search route, and the most it can cost us.
   * Unrouted off Cloud, with no question, for a call `coverage` leaves out, or where the table
   * reaches only the hosted classifier: callers then send no route (ADR-190 decision 18).
   */
  routedSearchCall(input: InstantEvalRoutedSearchCallInput): Promise<InstantEvalRoutedSearchCall>;
  /**
   * What a call is expected to be charged before it runs: its planned legs at the route table's
   * prices, by the charge's own rules (ADR-190 decision 3). A call with no route takes the one
   * `judge` would give it. Unrouted off Cloud, with no question or for a kind the table skips.
   */
  routedJudgeEstimate(
    input: InstantEvalRoutedJudgeEstimateInput,
  ): Promise<InstantEvalRoutedJudgeEstimate>;
  /**
   * Copies one confirmed Instant Evals row of the gateway ledger into the judge's own spend, for
   * the spend catch-up (ADR-174 decision 17). A request the judge already holds is kept as it is.
   */
  copyLedgerSpend(input: InstantEvalJudgeLedgerSpend): Promise<InstantEvalJudgeLedgerSpendCopy>;
  /**
   * What the organization's Instant Evals spend rows add up to, read afresh: the total a run's or
   * a judged query's free budget counts, since a row lands here before the gateway ledger and
   * releases the hold that stood for it (ADR-174 decision 8).
   */
  getSpendTotal(input: { organizationId: string }): Promise<InstantEvalJudgeSpendTotal>;
  /** The monthly maximum staff set; null when none is, or the organization is billed by usage. */
  getMonthlyMaximum(input: {
    organizationId: string;
  }): Promise<{ monthlyMaximumUsd: number | null }>;
  /**
   * Staff's fixed monthly maximum, in place of the free budget an organization has in total; null
   * brings the free budget back. An organization billed by usage stays without a maximum.
   */
  setMonthlyMaximum(
    input: InstantEvalJudgeMonthlyMaximumWrite,
  ): Promise<InstantEvalJudgeMonthlyMaximum>;
}

export const InstantEvalJudgeApi = moduleApi<InstantEvalJudgeApi>()("instant-eval-judge");

/** The request shapes an own decision model speaks, one channel each (ADR-182 decision 8). */
export const INSTANT_EVAL_DECISION_WIRES = [
  "openai_decisions",
  "jev",
  "cloudflare_jev",
  "gemini_decisions",
] as const;

export type InstantEvalDecisionWire = (typeof INSTANT_EVAL_DECISION_WIRES)[number];

/** How the key travels: `Authorization: Bearer`, Azure's `api-key` or Google's `x-goog-api-key`. */
export type InstantEvalDecisionAuthHeader = "bearer" | "api_key" | "goog_api_key";

/**
 * An organization's own decision model, resolved by the caller from Default models. The judge
 * calls it with the organization's key, unmetered and uncapped (ADR-182 decisions 6 and 7).
 */
export interface InstantEvalOwnDecisionModel {
  readonly model: string;
  readonly wire: InstantEvalDecisionWire;
  readonly providerModel: string;
  readonly endpoint: string;
  /** Bearer when absent. */
  readonly authHeader?: InstantEvalDecisionAuthHeader;
  /** Never logged, stored or returned. */
  readonly apiKey: string;
  /**
   * `gateway`: the endpoint is LangWatch's own AI gateway, which rate limits, prices and records
   * the call, so the judge sends it once and writes no spend row of its own (ADR-223).
   */
  readonly meteredBy?: "gateway";
  /** The caller's trace on the gateway: sent only when `meteredBy` is `gateway`, never logged. */
  readonly gatewayTrace?: InstantEvalGatewayTrace;
}

/** A W3C traceparent the gateway's span joins, and its `X-LangWatch-Metadata`: ids, no text. */
export interface InstantEvalGatewayTrace {
  readonly traceparent: string;
  readonly metadata: Readonly<Record<string, string>>;
}

/**
 * The judge's view of an organization's resolved own model; every caller of the judge maps it
 * here. It never carries `meteredBy`: a customer's model always writes its own spend row.
 */
export function instantEvalOwnDecisionModelOf(
  resolved: InstantEvalOwnDecisionModel,
): InstantEvalOwnDecisionModel {
  const { model, wire, providerModel, endpoint, authHeader, apiKey } = resolved;
  return { model, wire, providerModel, endpoint, ...(authHeader ? { authHeader } : {}), apiKey };
}

/** Why an own decision model cannot run; model-provider's list, as no contract imports another. */
export type InstantEvalUnavailableDecisionModelReason =
  | "not_enabled"
  | "provider_missing"
  | "provider_disabled"
  | "key_missing"
  | "endpoint_invalid";

/** The skip an own model that cannot run answers with; never LangWatch's classifier (ADR-182). */
export function instantEvalUnavailableDecisionModelSkipOf({
  reason,
}: {
  reason: InstantEvalUnavailableDecisionModelReason;
}): "classifier_not_configured" | "classifier_key_invalid" {
  return reason === "not_enabled" ? "classifier_not_configured" : "classifier_key_invalid";
}

/** An image or an audio clip a decision model reads beside the text, and the text naming it. */
export type InstantEvalMediaPart =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "image" | "audio"; data: string; mediaType: string }>;

/** One text and every question about it, judged for a project. */
export interface InstantEvalClassification {
  /** Names the share of the rate the request draws on; the classifier never sees it. */
  readonly projectId: string;
  /**
   * The organization a caller authenticated when it names no project, as a license key may not:
   * `classify` reads its hosted model switches for it, and `projectId` is the rate share alone.
   */
  readonly organizationId?: string;
  /** As long as the caller has it: the classifier cuts it to its own budget. */
  readonly text: string;
  readonly questions: readonly InstantEvalQuestion[];
  readonly signal?: AbortSignal;
  /** Present when the project runs on its own decision model instead of LangWatch's. */
  readonly decisionModel?: InstantEvalOwnDecisionModel;
  /** Read by an own model on the `gemini_decisions` wire alone; the caller sends none to others. */
  readonly media?: readonly InstantEvalMediaPart[];
  /** Present when the call is routed; absent, the hosted classifier answers alone, as before. */
  readonly route?: InstantEvalJudgeRouteRequest;
  /** A routed call's spend cap, shared by every call of one judged query (ADR-190 decision 13). */
  readonly costCeiling?: InstantEvalJudgeCostCeiling;
  /**
   * False for a caller with its own short deadline (the sign-up screening, ADR-223): it is held
   * back while the classifier's breaker is open, but its failed sends never open it.
   */
  readonly countsTowardBreaker?: boolean;
  /** Told what a routed LLM send cost when its usage came only after the call gave it up. */
  readonly onLateSpend?: (spend: InstantEvalLateSpend) => void;
  /** Told when the hosted classifier answered and its usage was lost, also when the call throws. */
  readonly onUsageUnread?: () => void;
}

/** What a send given up on, at its time limit or on the caller's stop, turned out to cost us. */
export type InstantEvalLateSpend = Readonly<{
  inputTokens: number;
  outputTokens: number;
  costNanoUsd: number;
}>;

/**
 * What a routed judged query may still spend, in our cost. Each send holds its worst case first
 * and is not sent when that would pass the ceiling, so the query never spends past it.
 */
export interface InstantEvalJudgeCostCeiling {
  /**
   * Holds a send's worst-case cost, waiting for sends in flight to settle when it fits only then;
   * false, and nothing is held, when it cannot fit even with nothing held. Rejects on the stop.
   */
  hold(nanoUsd: number, signal?: AbortSignal): Promise<boolean>;
  /** Swaps a send's hold for what it cost: what it billed, or its whole hold with no usage read. */
  settle(input: { heldNanoUsd: number; costNanoUsd: number }): void;
}

/**
 * The model a judge's settings are saved with to be answered by Instant Evals (ADR-174 decision
 * 11): the id the previous release reads. The -preview ids read the same (ADR-182).
 */
export const INSTANT_EVAL_JUDGE_MODEL_ID = "langwatch/instant-evals";

/** The evaluators Instant Evals answers; no other evaluator is offered a LangWatch model. */
export const INSTANT_EVAL_JUDGE_EVALUATOR_TYPES = [
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
] as const;

export function isInstantEvalJudgeEvaluatorType(evaluatorType: string | undefined): boolean {
  return (INSTANT_EVAL_JUDGE_EVALUATOR_TYPES as readonly (string | undefined)[]).includes(
    evaluatorType,
  );
}

/**
 * Switches LangWatch's hosted judge off for an organization, whatever its plan, switch or license;
 * its own decision models still run. Read by every caller that would reach the hosted judge.
 */
export const INSTANT_EVALS_HOSTED_DISABLED_FLAG = "instant_evals_hosted_disabled";

/**
 * Keeps an organization on the single hosted classifier: its calls are never routed to another
 * model, and what only an LLM answers is refused. Off, nothing changes.
 */
export const INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG = "instant_evals_hosted_classifier_only";

/**
 * Routes every use of LangWatch Instant (runs, judged queries, yes or no LLM judges, the API door)
 * through the judge router with the search route. Read by each caller that would send the route.
 */
export const INSTANT_EVALS_ROUTED_FLAG = "release_instant_evals_routed";

/**
 * Routes what the routed flag leaves out too: scores, categories, mixes, more than 20 questions
 * and guardrail checks. Alone it routes yes or no calls as well (ADR-190 decision 18).
 */
export const INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG = "release_instant_evals_routed_every_call";

/** Which Instant calls may route: small yes or no calls, or every one the table can answer. */
export type InstantEvalRoutedCoverage = "yes_no" | "every_call";

/** The questions and the longest text a routed search call may carry. */
export interface InstantEvalRoutedSearchCallInput {
  readonly text: string;
  readonly questions: readonly InstantEvalQuestion[];
  /** Absent, `yes_no`. An install with no hosted classifier always reads it as `every_call`. */
  readonly coverage?: InstantEvalRoutedCoverage;
}

/**
 * `ceilingNanoUsd`: the most the call's sends can cost us, summed over its plans, in nano-USD.
 * `isOnlyAnswer`: no hosted classifier is here, so the call cannot be answered unrouted instead.
 * `runCeiling`: the deployed prices' own rates for a routed run's maximum, when they name any.
 */
export type InstantEvalRoutedSearchCall =
  | Readonly<{ outcome: "unrouted" }>
  | Readonly<{
      outcome: "routed";
      ceilingNanoUsd: number;
      isOnlyAnswer?: true;
      runCeiling?: InstantEvalSearchCeilingRates;
      /** Where an LLM is asked first, the input tokens it reads, the text once per question. */
      judgedTokens?: number;
    }>;

/** The text and questions of a call to be estimated, and the route it would send, if any. */
export interface InstantEvalRoutedJudgeEstimateInput {
  readonly route?: InstantEvalJudgeRouteRequest | undefined;
  readonly text: string;
  readonly questions: readonly InstantEvalQuestion[];
}

/**
 * `priceUsd`: the customer price of the legs the plan sends first; `judgedTokens` their input.
 * Unpriced where nothing hosted here can answer the call, or what answers it has no price;
 * unrouted only where the single hosted classifier answers.
 */
export type InstantEvalRoutedJudgeEstimate =
  | Readonly<{ outcome: "unrouted" }>
  | Readonly<{ outcome: "unpriced"; judgedTokens: number }>
  | Readonly<{ outcome: "estimated"; priceUsd: number; judgedTokens: number }>;

/** The most questions a `yes_no` routed call takes: Evals' own cap; LLM legs send one each. */
export const INSTANT_EVAL_ROUTED_MAX_QUESTIONS = 20;

/** One judge call. A signal stops the classifier, never the record of what it was paid. */
export interface InstantEvalJudgeCall extends InstantEvalClassification {
  /** The evaluation's retry key: the same key gives the same spend id (ADR-174 decision 9). */
  readonly requestKey?: string;
  /**
   * `model_call`: a LangWatch models API call someone pays for (ADR-252). The free allowance is
   * not checked and the priced fact is marked, so the ledger row is `langwatch_models`.
   */
  readonly billedAs?: InstantEvalBilledAs;
  /** The public model id the spend row names, routed or not; absent, the judge's own name. */
  readonly spendModel?: string;
  /** The gateway key that made the call, so its spend charges that key's budgets (ADR-270). */
  readonly virtualKeyId?: string;
  /** The online evaluation the call is made for, which its spend row names (ADR-275). */
  readonly onlineEvaluation?: InstantEvalJudgeOnlineEvaluation | undefined;
}

/** The online evaluation a judge call is made for, as its spend row names it (ADR-275). */
export type InstantEvalJudgeOnlineEvaluation = Readonly<{
  id: string;
  name: string;
  backfillId?: string | undefined;
}>;

/** How a judge call is billed when it is not in-platform Instant Evals (ADR-252). */
export type InstantEvalBilledAs = "model_call";

/** What one Instant Evals run or judged query spent, as its caller records it. */
export interface InstantEvalJudgeSpendRecord {
  /** The organization the caller resolved; the judge never looks the project up for it. */
  readonly organizationId: string;
  readonly projectId: string;
  /** The run's own id for every attempt of a run, a fresh id for a query (ADR-174 decision 17). */
  readonly requestId: string;
  /** Input tokens the classifier billed for. Zero records nothing. */
  readonly inputTokens: number;
  /** Output tokens the classifications reported: stored on the row, never priced. */
  readonly outputTokens?: number;
  /** The summed cost of routed calls, priced for the routed tokens instead of the rate. */
  readonly costNanoUsd?: number;
  /** The input tokens `costNanoUsd` covers; absent or zero, the spend is unrouted. */
  readonly routedInputTokens?: number;
  /** Classifications made, one per judged text. */
  readonly requests: number;
  /** The run the spend belongs to, when it belongs to one. */
  readonly runId?: string;
  /**
   * The caller's free budget hold standing for this spend: the spend row releases it once it
   * counts, so the caller never does (ADR-174 decision 8).
   */
  readonly holdId?: string;
  /** Epoch milliseconds. */
  readonly occurredAt: number;
}

/** One confirmed ledger row, as the spend catch-up hands it to the judge. */
export interface InstantEvalJudgeLedgerSpend {
  /** The organization whose projects the ledger row was read under. */
  readonly organizationId: string;
  /** The ledger row's request id, which the judge keeps one row for. */
  readonly requestId: string;
  /** The row's customer price, in integer nano USD. */
  readonly spendNanoUsd: number;
  /** Epoch milliseconds. */
  readonly occurredAt: number;
}

/** Whether the row was copied, or the judge already held that request. */
export type InstantEvalJudgeLedgerSpendCopy = Readonly<{ outcome: "copied" | "already_held" }>;

/**
 * An organization's Instant Evals spend so far, in integer nano USD: this UTC month's where a
 * monthly maximum bounds it, all of it otherwise.
 */
export type InstantEvalJudgeSpendTotal = Readonly<{
  spendNanoUsd: number;
  monthlyMaximumUsd?: number;
}>;

export type InstantEvalJudgeMonthlyMaximumWrite = Readonly<{
  organizationId: string;
  monthlyMaximumUsd: number | null;
}>;

/** What staff set, what it bounds so far, and whether usage billing keeps it from applying. */
export type InstantEvalJudgeMonthlyMaximum = Readonly<{
  monthlyMaximumUsd: number | null;
  spendNanoUsd: number;
  isUsageBilled: boolean;
}>;

/** Why a judge call was refused before the classifier was called (ADR-174 decision 7). */
export const INSTANT_EVAL_JUDGE_REFUSAL_CODES = [
  "instant_eval_project_unknown",
  "classifier_not_configured",
  "instant_eval_free_budget_exhausted",
  // LangWatch switched its hosted models off for the organization.
  "instant_eval_hosted_disabled",
  // The organization is kept on the hosted classifier, which cannot answer this call.
  "instant_eval_hosted_classifier_only",
  // The organization's switches could not be read, so nothing was sent; retry.
  "instant_eval_hosted_unreadable",
] as const;

export type InstantEvalJudgeRefusalCode = (typeof INSTANT_EVAL_JUDGE_REFUSAL_CODES)[number];

/** What an organization reads where LangWatch's hosted models are switched off for it. */
export const INSTANT_EVAL_HOSTED_DISABLED_MESSAGE =
  "LangWatch's hosted models are switched off for this organization. Contact LangWatch, or use a model of your own.";
/** What it reads where only the hosted classifier may answer it, and cannot. */
export const INSTANT_EVAL_HOSTED_CLASSIFIER_ONLY_MESSAGE =
  "This organization is kept on LangWatch Instant (preview), which cannot answer this call. Contact LangWatch, or use a model of your own.";

/** A judgement and what it was priced at, or a refusal naming its code. */
export type InstantEvalJudgeAnswer =
  | Readonly<{
      outcome: "judged";
      judgement: InstantEvalJudgement;
      /** The customer price in USD, which the evaluation's cost carries. Zero for no tokens. */
      priceUsd: number;
      /** True when a routed call was answered unrouted: callers must not keep it as routed. */
      isRouteDropped?: true;
    }>
  | (Readonly<{ outcome: "refused"; code: InstantEvalJudgeRefusalCode; message: string }> &
      InstantEvalJudgeRefusedMaximum);

/** Present when the refusal is a monthly maximum's, not the free budget's. */
export type InstantEvalJudgeRefusedMaximum = Readonly<{ monthlyMaximumUsd?: number }>;

/** What a question asks for, which decides how its answer is read. */
export const INSTANT_EVAL_QUESTION_KINDS = ["boolean", "score", "category"] as const;

export type InstantEvalQuestionKind = (typeof INSTANT_EVAL_QUESTION_KINDS)[number];

/** A yes-or-no question, answered with a calibrated probability. */
const instantEvalBooleanQuestionSchema = z
  .object({
    id: z.string(),
    kind: z.literal("boolean"),
    instructions: z.string(),
    /** What counts as yes, then what counts as no. A boundary has two sides. */
    criteria: z.tuple([z.string(), z.string()]).readonly().optional(),
  })
  .readonly();

export type InstantEvalBooleanQuestion = z.infer<typeof instantEvalBooleanQuestionSchema>;

/** A rating on a whole-numbered scale, answered with a weighted mean. */
const instantEvalScoreQuestionSchema = z
  .object({
    id: z.string(),
    kind: z.literal("score"),
    instructions: z.string(),
    /** Inclusive bounds. Every whole number between them is a level. */
    range: z.object({ min: z.number(), max: z.number() }).readonly(),
    /**
     * Named levels, lowest first, sent to the judge in place of the numbers. The score read back
     * is then a level index, so `range` must be 0 to `levels.length - 1`; the wire refuses any
     * other range before a call (`toClassifierQuestions`), as this schema parses nothing.
     */
    levels: z.array(z.string().min(1)).min(2).readonly().optional(),
  })
  .readonly();

export type InstantEvalScoreQuestion = z.infer<typeof instantEvalScoreQuestionSchema>;

/** One named option out of a closed set. */
const instantEvalCategoryQuestionSchema = z
  .object({
    id: z.string(),
    kind: z.literal("category"),
    instructions: z.string(),
    options: z.array(z.object({ name: z.string(), description: z.string() }).readonly()).readonly(),
  })
  .readonly();

export type InstantEvalCategoryQuestion = z.infer<typeof instantEvalCategoryQuestionSchema>;

export type InstantEvalQuestion =
  | InstantEvalBooleanQuestion
  | InstantEvalScoreQuestion
  | InstantEvalCategoryQuestion;

/**
 * Why one text went unjudged. A skip is not an error: the query ran, and the
 * honest answer for that cell is null plus a diagnostic.
 */
export const INSTANT_EVAL_SKIP_REASONS = [
  "classifier_not_configured",
  "classifier_rate_limited",
  "classifier_input_too_large",
  "classifier_failed",
  // An own decision model's key is missing, off or refused; fixed in Model Providers (ADR-182).
  "classifier_key_invalid",
  // An own decision model's provider is down or answered unreadably; retry later (ADR-182).
  "classifier_provider_unavailable",
  // LangWatch's own spending limit on its hosted models is reached: an outage on LangWatch's side.
  "classifier_hosted_limit_reached",
  // A guardrail check ran out of its time before any backend answered (ADR-190 decision 18).
  "classifier_timed_out",
  // A query's or run page's cost ceiling had no room for this send's worst case: nothing sent.
  "query_cost_ceiling",
] as const;

export type InstantEvalSkipReason = (typeof INSTANT_EVAL_SKIP_REASONS)[number];

/** One question's answer. */
export interface InstantEvalVerdict {
  readonly questionId: string;
  /** Probability of yes, for a boolean question. */
  readonly probability?: number;
  /** The probability-weighted mean inside the declared range, for a score. */
  readonly score?: number;
  /**
   * The probability-weighted standard deviation of the levels, for a score read from a
   * distribution: how unsure the score is. Absent when the judge gave no distribution.
   */
  readonly spread?: number;
  /** The most likely option name, for a category. */
  readonly label?: string;
  /** Every option's probability, for a category. Sums to one. */
  readonly probabilities?: Readonly<Record<string, number>>;
  /** A scenario criterion a judge read and could not settle; it carries no probability. */
  readonly isInconclusive?: true;
}

/** The text a judge was given was cut to fit: its size before and after, in estimated tokens. */
export interface InstantEvalTextFitting {
  readonly originalTokens: number;
  readonly fittedTokens: number;
}

/** Everything one classification answered, whether or not it answered. */
export interface InstantEvalJudgement {
  /** One per question asked, in the order asked. Empty when skipped. */
  readonly verdicts: readonly InstantEvalVerdict[];
  readonly skippedReason?: InstantEvalSkipReason;
  /** Set on a routed skip when a model asked for it ran out of its time. */
  readonly isTimedOut?: true;
  /** A send was given up on while it was open, so what it cost may still be charged later. */
  readonly mayStillBeCharged?: true;
  /** Input tokens the classifier billed for. Zero for a skip. */
  readonly inputTokens: number;
  /**
   * Output tokens the backend reported, when it reports them. A routed leg prices them at its
   * backend's output rate; an unrouted judgement is priced from input alone (ADR-174).
   */
  readonly outputTokens?: number;
  readonly isTextTruncated: boolean;
  /**
   * What shortening the text cost, in estimated tokens, from the legs whose verdicts are returned
   * only; `isTextTruncated` counts every leg. So a cut leg escalated to one that read the text
   * whole leaves `isTextTruncated` set with no `textFitting`: the returned verdict saw it all.
   */
  readonly textFitting?: InstantEvalTextFitting;
  /**
   * Time this classification waited for rate-limit capacity. A run whose wall
   * clock is limiter wait and one whose wall clock is provider latency need
   * opposite fixes, and elapsed time alone cannot tell them apart.
   */
  readonly limiterWaitMs?: number;
  /** What every call of a routed judgement cost us, summed; absent when the call was not routed. */
  readonly costNanoUsd?: number;
  /** How a routed judgement was answered; absent when the call was not routed. */
  readonly routing?: InstantEvalJudgeRouting;
  /** The call sent a route and the classifier alone answered: not kept as a routed answer. */
  readonly isRouteDropped?: true;
  /** Nothing was sent, for a reason that passes: a caller that can wait asks again. */
  readonly isUnsent?: true;
}

/** What the classifier charges, and what the customer is charged. */
export interface InstantEvalPricing {
  /** Output tokens are free on the shipped classifier, so only input is priced. */
  readonly usdPerMillionInputTokens: number;
  /** Multiplier from our cost to the customer's price. */
  readonly markup: number;
}

/** A judgement that judged nothing, for the reason given. */
export function instantEvalSkipped(reason: InstantEvalSkipReason): InstantEvalJudgement {
  return { verdicts: [], skippedReason: reason, inputTokens: 0, isTextTruncated: false };
}

/** What the judge takes, and what it answers with. */
export interface InstantEvalClassifierLimits {
  /** Text and questions together may not exceed this. */
  readonly stateTokens: number;
  readonly totalTokens: number;
  readonly maxCategoryOptions: number;
  readonly maxScoreLevels: number;
  /** Covers the envelope and the space the answers need. */
  readonly reserveTokens: number;
  /** Transcripts tokenise denser than prose; measured, not the generic four. */
  readonly bytesPerInputToken: number;
  /** The densest judged text measured (JSON-heavy digests); such text is fitted at this ratio. */
  readonly fitBytesPerInputToken: number;
  /** The densest markdown transcript measured; a transcript is cut to fit at this ratio. */
  readonly transcriptFitBytesPerInputToken: number;
  /** Below any judged text measured; the too-large retry cuts at this ratio. */
  readonly retryBytesPerInputToken: number;
  /**
   * Tokens the judge bills on every request beyond the text and the questions.
   * Provisional: read off e2e bills (190 to 220 per row), not yet measured alone.
   * Must stay under `reserveTokens`, which keeps room for it in every request.
   */
  readonly requestOverheadTokens: number;
}

/** The shipped classifier's caps, measured against the live API. */
export const INSTANT_EVAL_CLASSIFIER_LIMITS: InstantEvalClassifierLimits = {
  stateTokens: 32_000,
  totalTokens: 64_000,
  maxCategoryOptions: 255,
  maxScoreLevels: 10,
  reserveTokens: 768,
  bytesPerInputToken: 2.7,
  fitBytesPerInputToken: 2,
  transcriptFitBytesPerInputToken: 2.4,
  retryBytesPerInputToken: 1.5,
  requestOverheadTokens: 200,
};

// A completion in the caller's own JSON schema (ADR-004).
/** The LangWatch model a completion is asked of, by its job: Instant has no LLM leg. */
export type InstantEvalCompletionJob = "instant" | "evals" | "judge";

export interface InstantEvalJudgeCompletionCall {
  readonly projectId: string;
  readonly job: InstantEvalCompletionJob;
  /** The public model id the spend row names. */
  readonly spendModel: string;
  /** The caller's system, developer or `instructions` text, as one block. */
  readonly instructions: string;
  /** The other turns, one per line as "role: text". */
  readonly transcript: string;
  /** The caller's `json_schema`: its name and the schema itself, parsed. */
  readonly schema: Readonly<{ name: string; schema: unknown }>;
  readonly requestKey?: string;
  readonly signal?: AbortSignal;
  /** The gateway key that made the call, so its spend row names that key (ADR-270, ADR-271). */
  readonly virtualKeyId?: string;
  readonly billedAs?: InstantEvalBilledAs;
  /** Instant only: the project's routed Instant flag is on, so a routable call sends `search`. */
  readonly isInstantRouted?: boolean;
  /** Instant only: the project's every-call flag is on, so a score or category routes too. */
  readonly isEveryCallRouted?: boolean;
}

/** Why a charged completion has no answer: nothing writable, or written outside the schema. */
export type InstantEvalCompletionIncompleteReason = "decision_unwritable" | "answer_not_in_schema";

/** Refusals that charge nothing: Instant cannot write it, no LLM is here, or none can take it. */
export type InstantEvalCompletionRefusalCode =
  | InstantEvalJudgeRefusalCode
  | "schema_needs_llm"
  | "llm_unavailable"
  | "schema_unusable";

type Spent = Readonly<{ inputTokens: number; outputTokens: number; priceUsd: number }>;
type LateCharge = Pick<InstantEvalJudgement, "mayStillBeCharged">;

export type InstantEvalJudgeCompletionAnswer =
  | (Spent & Readonly<{ outcome: "completed"; json: string; route: "decision" | "llm" }>)
  | (Spent &
      LateCharge &
      Readonly<{ outcome: "incomplete"; reason: InstantEvalCompletionIncompleteReason }>)
  | (LateCharge &
      InstantEvalJudgeRefusedMaximum &
      Readonly<{ outcome: "refused"; code: InstantEvalCompletionRefusalCode; message: string }>)
  /** The judge gave no answer and charged nothing so far, for a System One call's reasons. */
  | (LateCharge & Readonly<{ outcome: "skipped"; reason: InstantEvalSkipReason }>);
