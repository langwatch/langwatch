/**
 * Whether a call really routes with the search route, and the most its sends can cost us. The
 * caller sends the route only on `routed`, so a kept answer is never named as a routed one when
 * the deployed table sends every search slot to the hosted classifier.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  INSTANT_EVAL_ROUTED_MAX_QUESTIONS,
  instantEvalJudgeEnabledFallbacksOf,
  instantEvalJudgeStepsOf,
  instantEvalQuestionTokens,
  isInstantEvalJudgeLlmKind,
  SEARCH_ROUTE,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  type InstantEvalRoutedSearchCall,
  type InstantEvalRoutedSearchCallInput,
} from "@langwatch/instant-eval-judge-contract";

import { prepareInstantEvalText } from "./instant-eval-classifier-text.rules.ts";
import {
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "./instant-eval-judge-gate.rules.ts";
import {
  instantEvalJudgeLongestTextOf,
  instantEvalJudgeSendWorstCaseNanoUsd,
} from "./instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeKindGroupsOf } from "./instant-eval-judge-route-merge.rules.ts";
import {
  instantEvalJudgeRoutePlanOf,
  type InstantEvalJudgeRoutePlan,
  isInstantEvalJudgeFirstSendCompared,
  usableEntryOf,
} from "./instant-eval-judge-route.rules.ts";
import { instantEvalLlmContentBudgetTokensOf } from "./instant-eval-llm-tool-call-wire.rules.ts";

const UNROUTED: InstantEvalRoutedSearchCall = { outcome: "unrouted" };

export function instantEvalJudgeSearchCallOf({
  table,
  pricing,
  isCloud,
  hasHostedClassifier = true,
  text,
  questions,
  coverage = "yes_no",
  route = SEARCH_ROUTE,
}: InstantEvalRoutedSearchCallInput & {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  isCloud: boolean;
  /** False where the table names none: a call left unrouted there would have no answer. */
  hasHostedClassifier?: boolean;
  /** The route a call already carries, whose own mode and token count choose the backends. */
  route?: InstantEvalJudgeRouteRequest;
}): InstantEvalRoutedSearchCall {
  if (!isCloud) return UNROUTED;
  const isEveryCall = coverage === "every_call" || !hasHostedClassifier;
  if (!isEveryCall && !isSmallYesNoCall(questions)) return UNROUTED;
  // No group where nothing is asked, or where the table routes no slot for a kind that is.
  const groups = instantEvalJudgeKindGroupsOf({ questions, table });
  if (groups.length === 0) return UNROUTED;
  let ceilingNanoUsd = 0;
  let isAnyReachingAnLlm = false;
  let isAnyAskingAnLlmFirst = false;
  let judgedTokens = 0;
  for (const { kind, questions: asked } of groups) {
    const plan = instantEvalJudgeRoutePlanOf({ route, text, questions: asked, table, kind });
    isAnyReachingAnLlm ||= isReachingAnLlm({ legs: plan, table });
    const budgetTokens = firstLlmBudgetTokensOf({ plan, table });
    isAnyAskingAnLlmFirst ||= budgetTokens > 0;
    judgedTokens += judgedTokensOf({ text, questions: asked, budgetTokens });
    ceilingNanoUsd += instantEvalJudgeSearchCeilingNanoUsd({
      plan,
      table,
      pricing,
      text,
      questions: asked,
    });
  }
  // With no classifier the judge routes a call anyway, so one whose own backends are off is held
  // as routed too: this text may be a probe whose length bucket is not the one the rows fall in.
  const isRoutedAnyway = !hasHostedClassifier && isSearchReachingAnLlm({ table });
  const isKept = isAnyReachingAnLlm || isRoutedAnyway;
  if (!isKept || !Number.isFinite(ceilingNanoUsd)) return UNROUTED;
  return {
    outcome: "routed",
    ceilingNanoUsd,
    ...(hasHostedClassifier ? {} : { isOnlyAnswer: true }),
    ...(pricing.searchCeiling ? { runCeiling: pricing.searchCeiling } : {}),
    ...(isAnyAskingAnLlmFirst ? { judgedTokens } : {}),
  };
}

/**
 * The most text tokens an LLM keeps among the backends every question is asked of: the first step
 * with a backend switched on, the primary's pair and a gate's other branch. Zero with no LLM.
 */
function firstLlmBudgetTokensOf({
  plan,
  table,
}: {
  plan: InstantEvalJudgeRoutePlan;
  table: InstantEvalJudgeRouteTable;
}): number {
  const askedOf = (name: string | undefined) =>
    name === undefined
      ? undefined
      : [name, ...instantEvalJudgeEnabledFallbacksOf({ backend: name, table })]
          .map((candidate) => table.backends[candidate])
          .find((backend) => backend?.enabled);
  const first = instantEvalJudgeStepsOf(plan)
    .map(({ backend }) => askedOf(backend))
    .find((backend) => backend !== undefined);
  const beside = [plan.pairWith, plan.gate ? plan.escalateTo : undefined].map(askedOf);
  const budgets = [first, ...beside].map((asked) =>
    asked && isInstantEvalJudgeLlmKind(asked.kind)
      ? instantEvalLlmContentBudgetTokensOf(asked.kind)
      : 0,
  );
  return Math.max(...budgets);
}

/** The input tokens of a text read once per question, as the LLM cuts it, else the classifier. */
function judgedTokensOf({
  text,
  questions,
  budgetTokens,
}: {
  text: string;
  questions: readonly InstantEvalQuestion[];
  budgetTokens: number;
}): number {
  const perQuestion = (count: (question: InstantEvalQuestion) => number) =>
    questions.reduce((sum, question) => sum + count(question), 0);
  if (budgetTokens === 0) {
    return perQuestion((question) =>
      estimateInstantEvalRequestTokens({ text, questions: [question] }),
    );
  }
  const read = estimateJudgedTextTokens({
    text: prepareInstantEvalText({ text, budgetTokens }).text,
  });
  const { requestOverheadTokens } = INSTANT_EVAL_CLASSIFIER_LIMITS;
  return perQuestion(
    (question) => read + instantEvalQuestionTokens([question]) + requestOverheadTokens,
  );
}

function isSmallYesNoCall(questions: readonly InstantEvalQuestion[]): boolean {
  return (
    questions.length <= INSTANT_EVAL_ROUTED_MAX_QUESTIONS &&
    questions.every((question) => question.kind === "boolean")
  );
}

/**
 * Whether any search slot's entry, the one the router selects for the default mode, can be
 * answered by a backend that is not the hosted classifier.
 */
export function isSearchReachingAnLlm({ table }: { table: InstantEvalJudgeRouteTable }): boolean {
  return Object.values(table.routes.search).some((slot) => {
    const { entry } = usableEntryOf({ slot, requested: table.defaultMode.search, table });
    return isReachingAnLlm({ legs: entry, table });
  });
}

/**
 * Whether a leg of the entry, or an enabled fallback of one, is switched on and is not the hosted
 * classifier. A switched-off leg still passes to its fallbacks, then to the escalation, as the
 * route run asks them; the gate only picks a branch and never answers.
 */
function isReachingAnLlm({
  legs,
  table,
}: {
  legs: Pick<
    InstantEvalJudgeRoutePlan,
    "primary" | "pairWith" | "escalateTo" | "threshold" | "steps"
  >;
  table: InstantEvalJudgeRouteTable;
}): boolean {
  return [legs.pairWith, ...instantEvalJudgeStepsOf(legs).map((step) => step.backend)]
    .filter((name) => name !== undefined)
    .flatMap((name) => [name, ...instantEvalJudgeEnabledFallbacksOf({ backend: name, table })])
    .some((name) => {
      const backend = table.backends[name];
      return backend?.enabled === true && backend.kind !== "jev";
    });
}

/**
 * The sum of the worst case of every send the plan may make: the gate once per question, then each
 * planned backend with its enabled fallbacks. A gated plan asks a backend for its own branch and
 * again for the other's failed one, so its backends count twice; no other plan asks one twice.
 */
function instantEvalJudgeSearchCeilingNanoUsd({
  plan,
  table,
  pricing,
  text,
  questions,
}: {
  plan: InstantEvalJudgeRoutePlan;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): number {
  const { job } = plan;
  const longest = instantEvalJudgeLongestTextOf(plan);
  // A switched-off backend sends nothing, so it holds nothing, as the route run reads it.
  const worstCase = ({
    backend,
    asked = questions,
    on = longest,
    comparedIds,
  }: {
    backend: string;
    asked?: readonly InstantEvalQuestion[];
    on?: string;
    comparedIds?: ReadonlySet<string> | undefined;
  }) =>
    table.backends[backend]?.enabled === false
      ? 0
      : instantEvalJudgeSendWorstCaseNanoUsd({
          backend,
          table,
          pricing,
          job,
          text: on,
          questions: asked,
          comparedIds,
        });
  const repeats = plan.gate ? 2 : 1;
  let total = 0;
  if (plan.gate) {
    const { gate } = plan;
    for (const question of questions) {
      const asked = instantEvalJudgeGateQuestionOf({ name: gate.question, id: question.id });
      const on = instantEvalJudgeGateInputOf({ job, task: question.instructions, text });
      total += worstCase({ backend: gate.backend, asked: [asked], on });
    }
  }
  // Every send but the last step's is compared, so only they carry the longer sureness prompt.
  const allIds = isInstantEvalJudgeFirstSendCompared(plan)
    ? new Set(questions.map(({ id }) => id))
    : undefined;
  const later = instantEvalJudgeStepsOf(plan)
    .slice(1)
    .map((step) => step.backend);
  for (const member of [plan.primary, plan.pairWith, ...later]) {
    if (member === undefined) continue;
    const comparedIds = member === later.at(-1) ? undefined : allIds;
    for (const backend of [member, ...(plan.fallbacks[member] ?? [])]) {
      total += repeats * worstCase({ backend, comparedIds });
    }
  }
  return total;
}
