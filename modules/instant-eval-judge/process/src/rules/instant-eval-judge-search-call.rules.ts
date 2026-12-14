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
  INSTANT_EVAL_JUDGE_MODES,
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
  if (!isSearchReachingAnLlm({ table })) return UNROUTED;
  let plan: InstantEvalJudgeRoutePlan;
  try {
    plan = instantEvalJudgeRoutePlanOf({ route: SEARCH_ROUTE, text, questions, table });
  } catch {
    return UNROUTED;
  }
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
 * Whether any search slot, in a mode the route can reach, has a backend that is not the hosted
 * classifier. The route names no mode, so only modes up to the default one are ever used.
 */
function isSearchReachingAnLlm({ table }: { table: InstantEvalJudgeRouteTable }): boolean {
  const reachableModes = INSTANT_EVAL_JUDGE_MODES.slice(
    0,
    INSTANT_EVAL_JUDGE_MODES.indexOf(table.defaultMode.search) + 1,
  );
  return Object.values(table.routes.search).some((slot) =>
    reachableModes.some((mode) => {
      const entry = slot[mode];
      if (!entry) return false;
      return instantEvalJudgeEntryBackends(entry).some(
        (name) =>
          table.backends[name]?.enabled === true &&
          [name, ...instantEvalJudgeEnabledFallbacksOf({ backend: name, table })].some(
            (member) => table.backends[member]?.kind !== "jev",
          ),
      );
    }),
  );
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
