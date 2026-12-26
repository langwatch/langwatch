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
import { instantEvalJudgeKindGroupsOf } from "./instant-eval-judge-route-merge.rules.ts";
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
  const sends: Send[] = groups.flatMap(({ kind, questions: ofKind }) =>
    sendsOfKind({
      plan: instantEvalJudgeRoutePlanOf({ route, text, questions: ofKind, table, kind }),
      table,
      pricing,
      text,
      questions: ofKind,
    }),
  );
  const spend = sends.reduce<InstantEvalJudgeSpend>(
    (sofar, send) => instantEvalJudgeSpendAfterCall({ spend: sofar, pricing, ...send }).spend,
    { inputTokens: 0, outputTokens: 0, costNanoUsd: 0 },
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
  pricing,
  text,
  questions,
}: {
  plan: ReturnType<typeof instantEvalJudgeRoutePlanOf>;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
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
    sends.push(...sendsOf({ backend, plan, table, pricing, questions }));
  }
  return sends;
}

/** One backend's sends: an LLM per question, Jev once for all, Decisions per question. */
function sendsOf({
  backend,
  plan,
  table,
  pricing,
  questions,
}: {
  backend: string;
  plan: ReturnType<typeof instantEvalJudgeRoutePlanOf>;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  questions: readonly InstantEvalQuestion[];
}): Send[] {
  const kind = table.backends[backend]?.kind;
  if (kind !== undefined && isInstantEvalJudgeLlmKind(kind)) {
    // An answer a threshold compares is asked how sure it is, in a longer prompt and tool.
    const asksSureness = isInstantEvalJudgeFirstSendCompared(plan);
    return questions.map((question) => {
      const { system, user, tool } = instantEvalLlmJudgePromptOf({
        job: plan.job,
        question,
        text: plan.text,
        asksSureness,
      });
      return {
        backend,
        inputTokens: estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) }),
        outputTokens:
          pricing.backends[backend]?.expectedOutputTokens ?? LLM_OUTPUT_ALLOWANCE_TOKENS,
      };
    });
  }
  const asks = kind === "jev" ? [questions] : questions.map((question) => [question]);
  return asks.map((asked) => ({
    backend,
    inputTokens: estimateInstantEvalRequestTokens({ text: plan.text, questions: asked }),
    outputTokens: 0,
  }));
}
