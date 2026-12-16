/**
 * What a routed call is expected to be charged: its first legs at the table's prices, priced by
 * the charge's own functions. An escalation is not counted.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  INSTANT_EVAL_ROUTED_MAX_QUESTIONS,
  instantEvalPriceUsd,
  instantEvalSpentCostUsd,
  isInstantEvalJudgeLlmKind,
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
  INSTANT_EVAL_JUDGE_DECISION_OUTPUT_TOKENS_PER_QUESTION,
  instantEvalJudgeSpendAfterCall,
  type InstantEvalJudgeSpend,
} from "./instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeKindGroupsOf } from "./instant-eval-judge-route-merge.rules.ts";
import { instantEvalJudgeRoutePlanOf } from "./instant-eval-judge-route.rules.ts";
import { instantEvalLlmJudgePromptOf } from "./instant-eval-llm-judge-wire.rules.ts";

const UNROUTED: InstantEvalRoutedJudgeEstimate = { outcome: "unrouted" };

export function instantEvalJudgeRoutedEstimateOf({
  route,
  table,
  pricing,
  isCloud,
  text,
  questions,
}: {
  route: InstantEvalJudgeRouteRequest;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  isCloud: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalRoutedJudgeEstimate {
  if (!isCloud) return UNROUTED;
  if (questions.length === 0 || questions.length > INSTANT_EVAL_ROUTED_MAX_QUESTIONS) {
    return UNROUTED;
  }
  // A kind the table does not route sends the whole call down the single classifier call.
  const groups = instantEvalJudgeKindGroupsOf({ questions, table });
  if (groups.length === 0) return UNROUTED;
  const sends: Send[] = groups.flatMap(({ kind, questions: ofKind }) =>
    sendsOfKind({
      plan: instantEvalJudgeRoutePlanOf({ route, text, questions: ofKind, table, kind }),
      table,
      text,
      questions: ofKind,
    }),
  );
  const spend = sends.reduce<InstantEvalJudgeSpend>(
    (sofar, send) => instantEvalJudgeSpendAfterCall({ spend: sofar, pricing, ...send }).spend,
    { inputTokens: 0, costNanoUsd: 0 },
  );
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

/** One kind's first legs: its gate per question, then its primary and its pair. */
function sendsOfKind({
  plan,
  table,
  text,
  questions,
}: {
  plan: ReturnType<typeof instantEvalJudgeRoutePlanOf>;
  table: InstantEvalJudgeRouteTable;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): Send[] {
  const sends: Send[] = [];
  if (plan.gate) {
    const { gate } = plan;
    for (const question of questions) {
      const asked = instantEvalJudgeGateQuestionOf({ name: gate.question, id: question.id });
      const input = instantEvalJudgeGateInputOf({
        job: plan.job,
        task: question.instructions,
        text,
      });
      sends.push({
        backend: gate.backend,
        inputTokens: estimateInstantEvalRequestTokens({ text: input, questions: [asked] }),
        outputTokens: 0,
      });
    }
  }
  for (const backend of [plan.primary, plan.pairWith]) {
    if (backend === undefined) continue;
    sends.push(...sendsOf({ backend, plan, table, questions }));
  }
  return sends;
}

/** One backend's sends: an LLM per question, Jev once for all, Decisions per question. */
function sendsOf({
  backend,
  plan,
  table,
  questions,
}: {
  backend: string;
  plan: ReturnType<typeof instantEvalJudgeRoutePlanOf>;
  table: InstantEvalJudgeRouteTable;
  questions: readonly InstantEvalQuestion[];
}): Send[] {
  const kind = table.backends[backend]?.kind;
  if (kind !== undefined && isInstantEvalJudgeLlmKind(kind)) {
    return questions.map((question) => {
      const { system, user, tool } = instantEvalLlmJudgePromptOf({
        job: plan.job,
        question,
        text: plan.text,
      });
      return {
        backend,
        inputTokens: estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) }),
        outputTokens: INSTANT_EVAL_JUDGE_DECISION_OUTPUT_TOKENS_PER_QUESTION,
      };
    });
  }
  const asks = kind === "jev" ? [questions] : questions.map((question) => [question]);
  return asks.map((asked) => ({
    backend,
    inputTokens: estimateInstantEvalRequestTokens({ text: plan.text, questions: asked }),
    outputTokens: asked.length * INSTANT_EVAL_JUDGE_DECISION_OUTPUT_TOKENS_PER_QUESTION,
  }));
}
