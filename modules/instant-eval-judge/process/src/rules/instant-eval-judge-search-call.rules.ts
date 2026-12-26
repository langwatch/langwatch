/**
 * Whether a call really routes with the search route, and the most its sends can cost us. The
 * caller sends the route only on `routed`, so a kept answer is never named as a routed one when
 * the deployed table sends every search slot to the hosted classifier.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  GUARDRAIL_ROUTE,
  INSTANT_EVAL_ROUTED_MAX_QUESTIONS,
  instantEvalJudgeEnabledFallbacksOf,
  SEARCH_ROUTE,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  type InstantEvalRoutedSearchCall,
  type InstantEvalRoutedSearchCallInput,
} from "@langwatch/instant-eval-judge-contract";

import {
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "./instant-eval-judge-gate.rules.ts";
import { instantEvalJudgeSendWorstCaseNanoUsd } from "./instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeKindGroupsOf } from "./instant-eval-judge-route-merge.rules.ts";
import { isInstantEvalJudgeFirstSendCompared } from "./instant-eval-judge-route-sureness.rules.ts";
import {
  instantEvalJudgeRoutePlanOf,
  type InstantEvalJudgeRoutePlan,
  usableEntryOf,
} from "./instant-eval-judge-route.rules.ts";

const UNROUTED: InstantEvalRoutedSearchCall = { outcome: "unrouted" };

export function instantEvalJudgeSearchCallOf({
  table,
  pricing,
  isCloud,
  hasHostedClassifier = true,
  text,
  questions,
  coverage = "yes_no",
  isGuardrail = false,
  route = isGuardrail ? GUARDRAIL_ROUTE : SEARCH_ROUTE,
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
  if (!isEveryCall && (isGuardrail || !isSmallYesNoCall(questions))) return UNROUTED;
  // No group where nothing is asked, or where the table routes no slot for a kind that is.
  const groups = instantEvalJudgeKindGroupsOf({ questions, table });
  if (groups.length === 0) return UNROUTED;
  let ceilingNanoUsd = 0;
  let isAnyReachingAnLlm = false;
  for (const { kind, questions: asked } of groups) {
    const plan = instantEvalJudgeRoutePlanOf({ route, text, questions: asked, table, kind });
    isAnyReachingAnLlm ||= isReachingAnLlm({ legs: plan, table });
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
  const isRoutedAnyway = !hasHostedClassifier && (isGuardrail || isSearchReachingAnLlm({ table }));
  const isKept = isAnyReachingAnLlm || isRoutedAnyway;
  if (!isKept || !Number.isFinite(ceilingNanoUsd)) return UNROUTED;
  return {
    outcome: "routed",
    ceilingNanoUsd,
    ...(hasHostedClassifier ? {} : { isOnlyAnswer: true }),
    ...(pricing.searchCeiling ? { runCeiling: pricing.searchCeiling } : {}),
  };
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
  legs: Pick<InstantEvalJudgeRoutePlan, "primary" | "pairWith" | "escalateTo">;
  table: InstantEvalJudgeRouteTable;
}): boolean {
  return [legs.primary, legs.pairWith, legs.escalateTo]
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
  const longest = plan.text.length > plan.fullText.length ? plan.text : plan.fullText;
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
  // Only the first sends are compared, so only they carry the longer sureness prompt.
  const allIds = isInstantEvalJudgeFirstSendCompared(plan)
    ? new Set(questions.map(({ id }) => id))
    : undefined;
  for (const member of [plan.primary, plan.pairWith, plan.escalateTo]) {
    if (member === undefined) continue;
    const comparedIds = member === plan.escalateTo ? undefined : allIds;
    for (const backend of [member, ...(plan.fallbacks[member] ?? [])]) {
      total += repeats * worstCase({ backend, comparedIds });
    }
  }
  return total;
}
