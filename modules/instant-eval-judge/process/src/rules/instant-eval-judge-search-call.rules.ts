/**
 * Whether a call of yes or no questions really routes with the search route, and the most its
 * sends can cost us. The caller sends the route only on `routed`, so a kept answer is never named
 * as a routed one when the deployed table sends every search slot to the hosted classifier.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  INSTANT_EVAL_ROUTED_MAX_QUESTIONS,
  instantEvalJudgeEnabledFallbacksOf,
  instantEvalJudgeEntryBackends,
  SEARCH_ROUTE,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  type InstantEvalRoutedSearchCall,
} from "@langwatch/instant-eval-judge-contract";

import {
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "./instant-eval-judge-gate.rules.ts";
import { instantEvalJudgeSendWorstCaseNanoUsd } from "./instant-eval-judge-route-cost.rules.ts";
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
  text,
  questions,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  isCloud: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalRoutedSearchCall {
  if (!isCloud) return UNROUTED;
  if (questions.length === 0 || questions.length > INSTANT_EVAL_ROUTED_MAX_QUESTIONS) {
    return UNROUTED;
  }
  if (!questions.every((question) => question.kind === "boolean")) return UNROUTED;
  const plan = instantEvalJudgeRoutePlanOf({ route: SEARCH_ROUTE, text, questions, table });
  if (!isPlanReachingAnLlm({ plan, table })) return UNROUTED;
  const ceilingNanoUsd = instantEvalJudgeSearchCeilingNanoUsd({
    plan,
    table,
    pricing,
    text,
    questions,
  });
  if (!Number.isFinite(ceilingNanoUsd)) return UNROUTED;
  return { outcome: "routed", ceilingNanoUsd };
}

/**
 * Whether the call's own plan can be sent and reaches a backend that is not the hosted
 * classifier: its first send (the gate, else the primary) is switched on, and one of its enabled
 * backends, or an enabled fallback of one, is not the hosted classifier.
 */
function isPlanReachingAnLlm({
  plan,
  table,
}: {
  plan: InstantEvalJudgeRoutePlan;
  table: InstantEvalJudgeRouteTable;
}): boolean {
  const isOn = (name: string | undefined): name is string =>
    name !== undefined && table.backends[name]?.enabled === true;
  if (!isOn(plan.gate?.backend ?? plan.primary)) return false;
  return [plan.primary, plan.pairWith, plan.escalateTo]
    .filter(isOn)
    .some((name) =>
      [name, ...(plan.fallbacks[name] ?? [])].some(
        (member) => table.backends[member]?.kind !== "jev",
      ),
    );
}

/**
 * Whether any search slot's entry, the one the router selects for the default mode, has an enabled
 * backend, or an enabled fallback of one, that is not the hosted classifier.
 */
export function isSearchReachingAnLlm({ table }: { table: InstantEvalJudgeRouteTable }): boolean {
  return Object.values(table.routes.search).some((slot) => {
    const { entry } = usableEntryOf({ slot, requested: table.defaultMode.search, table });
    return instantEvalJudgeEntryBackends(entry).some(
      (name) =>
        table.backends[name]?.enabled === true &&
        [name, ...instantEvalJudgeEnabledFallbacksOf({ backend: name, table })].some(
          (member) => table.backends[member]?.kind !== "jev",
        ),
    );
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
  const worstCase = (backend: string, asked: readonly InstantEvalQuestion[], on = longest) =>
    instantEvalJudgeSendWorstCaseNanoUsd({
      backend,
      table,
      pricing,
      job,
      text: on,
      questions: asked,
    });
  const repeats = plan.gate ? 2 : 1;
  let total = 0;
  if (plan.gate) {
    const { gate } = plan;
    for (const question of questions) {
      const asked = instantEvalJudgeGateQuestionOf({ name: gate.question, id: question.id });
      const on = instantEvalJudgeGateInputOf({ job, task: question.instructions, text });
      total += worstCase(gate.backend, [asked], on);
    }
  }
  for (const member of [plan.primary, plan.pairWith, plan.escalateTo]) {
    if (member === undefined) continue;
    for (const backend of [member, ...(plan.fallbacks[member] ?? [])]) {
      total += repeats * worstCase(backend, questions);
    }
  }
  return total;
}
