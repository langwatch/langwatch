/**
 * What a routed call is expected to be charged: its first legs at the table's prices, priced by
 * the charge's own functions. An escalation is not counted.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  instantEvalPriceUsd,
  instantEvalSpentCostUsd,
  isInstantEvalJudgeLlmKind,
  type InstantEvalJudgeRouteGate,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  type InstantEvalRoutedJudgeEstimate,
} from "@langwatch/instant-eval-judge-contract";

import {
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "./instant-eval-judge-gate.rules.ts";
import {
  instantEvalJudgeSpendAfterCall,
  type InstantEvalJudgeSpend,
} from "./instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalJudgeFirstSendLeadsOf,
  instantEvalJudgeKindGroupsOf,
} from "./instant-eval-judge-route-merge.rules.ts";
import {
  instantEvalJudgeRoutePlanOf,
  isInstantEvalJudgeFirstSendCompared,
} from "./instant-eval-judge-route.rules.ts";
import { instantEvalLlmJudgePromptOf } from "./instant-eval-llm-judge-wire.rules.ts";

/** What an LLM leg's answer is taken to write where the prices name no measured number for it. */
const LLM_OUTPUT_ALLOWANCE_TOKENS = 256;

const UNROUTED: InstantEvalRoutedJudgeEstimate = { outcome: "unrouted" };

export function instantEvalJudgeRoutedEstimateOf({
  route,
  table,
  pricing,
  isCloud,
  text,
  questions,
}: {
  /** Absent, the call takes the single hosted classifier. */
  route: InstantEvalJudgeRouteRequest | undefined;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  isCloud: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalRoutedJudgeEstimate {
  if (!isCloud || route === undefined) return UNROUTED;
  // No questions, or a kind the table does not route, take the single classifier call.
  const groups = instantEvalJudgeKindGroupsOf({ questions, table });
  if (groups.length === 0) return UNROUTED;
  const plans = groups.map(({ kind, questions: ofKind }) =>
    instantEvalJudgeRoutePlanOf({ route, text, questions: ofKind, table, kind }),
  );
  // Kinds whose plans make the same first send share it, as the router sends it.
  const leads = instantEvalJudgeFirstSendLeadsOf({ plans, table });
  const sends = plans.flatMap((plan, at) => {
    if (leads[at] !== at) return [];
    const shared = groups.flatMap(({ questions: ofKind }, other) =>
      leads[other] === at ? [{ plan: plans[other]!, questions: ofKind }] : [],
    );
    return sendsOfPlan({
      plan,
      table,
      pricing,
      questions: shared.flatMap(({ questions: asked }) => asked),
      comparedIds: new Set(
        shared.flatMap(({ plan: own, questions: asked }) =>
          isInstantEvalJudgeFirstSendCompared(own) ? asked.map(({ id }) => id) : [],
        ),
      ),
    });
  });
  let isUnpriced = sends.length === 0;
  let spend: InstantEvalJudgeSpend = { inputTokens: 0, outputTokens: 0, costNanoUsd: 0 };
  for (const send of sends) {
    const after = instantEvalJudgeSpendAfterCall({ spend, pricing, ...send });
    spend = after.spend;
    isUnpriced ||= after.isUnpriced;
  }
  if (isUnpriced) return { outcome: "unpriced", judgedTokens: spend.inputTokens };
  // The charge's own steps: every routed token is covered by the summed cost, then the markup.
  const costUsd = instantEvalSpentCostUsd({
    inputTokens: spend.inputTokens,
    costNanoUsd: spend.costNanoUsd,
    routedInputTokens: spend.inputTokens,
  });
  return {
    outcome: "estimated",
    judgedTokens: spend.inputTokens,
    priceUsd: instantEvalPriceUsd({ costUsd }),
  };
}

type Send = { backend: string; inputTokens: number; outputTokens: number };

type Plan = ReturnType<typeof instantEvalJudgeRoutePlanOf>;

/** A plan's first legs: its gate per question, then its primary and its pair, or what stands in. */
function sendsOfPlan({
  plan,
  table,
  pricing,
  questions,
  comparedIds,
}: {
  plan: Plan;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  questions: readonly InstantEvalQuestion[];
  comparedIds: ReadonlySet<string>;
}): Send[] {
  const { gate, primary, pairWith, escalateTo } = plan;
  const isGateOff = gate !== undefined && table.backends[gate.backend]?.enabled !== true;
  const ask = { plan, table, pricing, questions };
  const gateSends = gate && !isGateOff ? gateSendsOf({ plan, gate, questions }) : [];
  // A gate that is switched off rates nothing, so every question goes the hard way.
  const legs = isGateOff
    ? []
    : [
        ...askedBackendsOf({
          backend: primary,
          skip: pairWith ?? (gate && escalateTo),
          plan,
          table,
        }),
        ...askedBackendsOf({ backend: pairWith, skip: primary, plan, table }),
      ];
  if (legs.length > 0) {
    return [...gateSends, ...legs.flatMap((backend) => sendsOf({ ...ask, backend, comparedIds }))];
  }
  // With no first leg to ask, the escalation answers, and its answer is compared with nothing.
  const last = [
    ...askedBackendsOf({ backend: escalateTo, plan, table }),
    ...(gate ? askedBackendsOf({ backend: primary, plan, table }) : []),
  ].slice(0, 1);
  return [
    ...gateSends,
    ...last.flatMap((backend) => sendsOf({ ...ask, backend, comparedIds: new Set() })),
  ];
}

/** The backend a leg asks, or none: its own if switched on, else its first fallback but `skip`. */
function askedBackendsOf({
  backend,
  skip,
  plan,
  table,
}: {
  backend: string | undefined;
  skip?: string | undefined;
  plan: Plan;
  table: InstantEvalJudgeRouteTable;
}): string[] {
  if (backend === undefined) return [];
  return [backend, ...(plan.fallbacks[backend] ?? [])]
    .filter((name) => name !== skip && table.backends[name]?.enabled === true)
    .slice(0, 1);
}

/** The gate rates each question in a send of its own. */
function gateSendsOf({
  plan,
  gate,
  questions,
}: {
  plan: Plan;
  gate: InstantEvalJudgeRouteGate;
  questions: readonly InstantEvalQuestion[];
}): Send[] {
  return questions.map((question) => {
    const asked = instantEvalJudgeGateQuestionOf({ name: gate.question, id: question.id });
    const text = instantEvalJudgeGateInputOf({
      job: plan.job,
      task: question.instructions,
      text: plan.fullText,
    });
    return {
      backend: gate.backend,
      inputTokens: estimateInstantEvalRequestTokens({ text, questions: [asked] }),
      outputTokens: 0,
    };
  });
}

/** One backend's sends: an LLM per question, a decision model one with all its questions. */
function sendsOf({
  backend,
  plan,
  table,
  pricing,
  questions,
  comparedIds,
}: {
  backend: string;
  plan: Plan;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  questions: readonly InstantEvalQuestion[];
  comparedIds: ReadonlySet<string>;
}): Send[] {
  if (!isInstantEvalJudgeLlmKind(table.backends[backend]?.kind)) {
    const inputTokens = estimateInstantEvalRequestTokens({ text: plan.text, questions });
    return [{ backend, inputTokens, outputTokens: 0 }];
  }
  return questions.map((question) => {
    const { system, user, tool } = instantEvalLlmJudgePromptOf({
      job: plan.job,
      question,
      text: plan.fullText,
      // An answer a threshold compares is asked how sure it is, in a longer prompt and tool.
      asksSureness: comparedIds.has(question.id),
    });
    return {
      backend,
      inputTokens: estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) }),
      outputTokens: pricing.backends[backend]?.expectedOutputTokens ?? LLM_OUTPUT_ALLOWANCE_TOKENS,
    };
  });
}
