/**
 * Every way the judge can pay a provider, over the real LLM channel and a stand-in socket that
 * keeps what each send was charged: the priced facts always add up to that charge plus the markup.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-pricing.feature
 */
import {
  INSTANT_EVAL_PRICING,
  instantEvalJudgeRouteRateVersion,
  type InstantEvalJudgeCall,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  BILLING_PRICING,
  billingHarness,
  billingRouteTable,
  type BillingHarness,
  type ProviderSend,
} from "../../__tests__/support/instant-eval-judge-billing.test-fakes.ts";
import {
  completion,
  REASONING,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";
import {
  finishTestInput,
  scenarioJudgeCall,
} from "../../__tests__/support/instant-eval-scenario-judge.test-fakes.ts";

const YES_NO: InstantEvalQuestion = { id: "upset", kind: "boolean", instructions: "Upset?" };
const SCORE: InstantEvalQuestion = {
  id: "tone",
  kind: "score",
  instructions: "How polite?",
  range: { min: 1, max: 10 },
};
const CATEGORY: InstantEvalQuestion = {
  id: "topic",
  kind: "category",
  instructions: "Which topic?",
  options: [
    { name: "refund", description: "about money" },
    { name: "delivery", description: "about parcels" },
  ],
};
const LLM_JUDGE = { job: "llm_judge" as const };
const GUARDRAIL = { ...LLM_JUDGE, isGuardrail: true };

const yes = { reasoning: "r", result: true };
const finish = finishTestInput({
  criterion_0: "passed",
  criterion_1: "passed",
  criterion_2: "failed",
});

const call = (overrides: Partial<InstantEvalJudgeCall> = {}): InstantEvalJudgeCall => ({
  projectId: "project-1",
  text: "user: my order is late",
  questions: [YES_NO],
  ...overrides,
});

/** Charged for an answer with no readable verdict, so the call moves on to the next leg. */
const unread = (model: string): ProviderSend => ({ model, tokens: [900, 77], args: undefined });
const answers = (model: string, args: unknown = yes): ProviderSend => ({
  model,
  tokens: [1_234, 56],
  args,
});
/** Charged, but only after the send's time limit. */
const late = (model: string): ProviderSend => ({ ...answers(model), delayMs: 450 });
const decides = (probability: number | "unanswered"): ProviderSend => ({
  model: "decision",
  tokens: [640, 9],
  probability,
});
const refuses = (model: string): ProviderSend => ({ model, status: 503, tokens: [0, 0] });

/** The escalation's own model answers when the decision model does not. */
const standsInFor = (table: ReturnType<typeof billingRouteTable>) => ({
  ...table,
  backends: {
    ...table.backends,
    decision: { ...table.backends.decision!, fallbacks: ["medium"] },
  },
});

interface PaidPath {
  readonly name: string;
  readonly sends: readonly ProviderSend[];
  readonly run: (harness: BillingHarness) => Promise<unknown>;
  readonly stopsDuringSend?: number;
  readonly rows?: number;
  readonly table?: ReturnType<typeof billingRouteTable>;
}

const PAID_PATHS: readonly PaidPath[] = [
  {
    name: "a call that names no route",
    sends: [answers("small")],
    run: ({ judge }) => judge.judge(call()),
  },
  {
    name: "a search question",
    sends: [answers("small")],
    run: ({ judge }) => judge.judge(call({ route: SEARCH_ROUTE })),
  },
  {
    name: "three questions in one call",
    sends: [answers("small"), answers("small"), answers("small")],
    run: ({ judge }) =>
      judge.judge(call({ questions: ["a", "b", "c"].map((id) => ({ ...YES_NO, id })) })),
  },
  {
    name: "a yes or no evaluator",
    sends: [answers("medium")],
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE })),
  },
  {
    name: "a score evaluator",
    sends: [answers("thinking", { reasoning: "r", score: 7 })],
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE, questions: [SCORE] })),
  },
  {
    name: "a category evaluator",
    sends: [answers("thinking", { reasoning: "r", label: "refund" })],
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE, questions: [CATEGORY] })),
  },
  {
    name: "a guardrail check",
    sends: [answers("medium")],
    run: ({ judge }) => judge.judge(call({ route: GUARDRAIL })),
  },
  {
    name: "a guardrail check whose first leg was charged for nothing",
    sends: [unread("medium"), answers("thinking")],
    run: ({ judge }) => judge.judge(call({ route: GUARDRAIL })),
  },
  {
    name: "a guardrail check whose first send ran past its time limit",
    sends: [late("medium"), answers("thinking")],
    run: ({ judge }) => judge.judge(call({ route: GUARDRAIL })),
    rows: 2,
  },
  {
    name: "a guardrail check whose caller stops before the answer lands",
    sends: [late("medium")],
    stopsDuringSend: 1,
    run: ({ judge, stopSignal }) => judge.judge(call({ route: GUARDRAIL, signal: stopSignal })),
  },
  {
    name: "a decision that ran past its time limit",
    sends: [{ ...decides(0.9), delayMs: 450 }, answers("small")],
    table: billingRouteTable({ escalates: true }),
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE })),
    rows: 2,
  },
  {
    name: "a late decision whose stand-in is the escalation's own model, asked once",
    sends: [{ ...decides(0.9), delayMs: 450 }, answers("medium")],
    table: standsInFor(billingRouteTable({ escalates: true })),
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE })),
    rows: 2,
  },
  {
    name: "a caller that stops before a decision lands",
    sends: [{ ...decides(0.9), delayMs: 450 }],
    table: billingRouteTable({ escalates: true }),
    stopsDuringSend: 1,
    run: ({ judge, stopSignal }) => judge.judge(call({ route: LLM_JUDGE, signal: stopSignal })),
  },
  {
    name: "a fallback after a charged answer with no verdict",
    sends: [unread("small"), answers("backup")],
    run: ({ judge }) => judge.judge(call()),
  },
  {
    name: "a fallback after a refusal, which no provider charges",
    sends: [refuses("small"), answers("backup")],
    run: ({ judge }) => judge.judge(call()),
  },
  {
    name: "a call every leg was charged for and none answered",
    sends: [unread("small"), unread("backup")],
    run: ({ judge }) => judge.judge(call()),
  },
  {
    name: "an escalation of an unsure decision",
    sends: [decides(0.6), answers("medium")],
    table: billingRouteTable({ escalates: true }),
    run: ({ judge }) => judge.judge(call({ route: LLM_JUDGE })),
  },
  {
    name: "a fallback after a send that ran past its time limit",
    sends: [late("small"), answers("backup")],
    run: ({ judge }) => judge.judge(call()),
    rows: 2,
  },
  {
    name: "a caller that stops before the answer lands",
    sends: [late("small")],
    stopsDuringSend: 1,
    run: ({ judge, stopSignal }) => judge.judge(call({ signal: stopSignal })),
  },
  {
    name: "a caller that stops after one paid leg, during the next",
    sends: [unread("small"), late("backup")],
    stopsDuringSend: 2,
    run: ({ judge, stopSignal }) => judge.judge(call({ signal: stopSignal })),
    rows: 2,
  },
  {
    name: "an evaluation delivered twice under one retry key",
    sends: [answers("medium"), answers("medium")],
    run: async ({ judge }) => {
      await judge.judge(call({ route: LLM_JUDGE, requestKey: "evaluation-1" }));
      await judge.judge(call({ route: LLM_JUDGE, requestKey: "evaluation-1" }));
    },
    rows: 2,
  },
  {
    name: "a run's page, recorded by the run from its summed usage",
    sends: [unread("small"), answers("backup")],
    run: async ({ judge }) => {
      const { inputTokens, costNanoUsd } = await judge.classifyUnmetered(
        call({ route: SEARCH_ROUTE }),
      );
      await judge.recordSpend({
        organizationId: "organization-1",
        projectId: "project-1",
        requestId: "run-1",
        inputTokens,
        costNanoUsd,
        routedInputTokens: inputTokens,
        requests: 1,
        occurredAt: 1,
      });
    },
  },
  {
    name: "a scenario verdict whose first send was charged for nothing",
    sends: [unread("small"), answers("backup", finish)],
    run: ({ scenarioJudge }) => scenarioJudge.judge(scenarioJudgeCall()),
  },
  {
    name: "a scenario verdict whose first send ran past its time limit",
    sends: [{ ...late("small"), args: finish }, answers("backup", finish)],
    run: ({ scenarioJudge }) => scenarioJudge.judge(scenarioJudgeCall()),
    rows: 2,
  },
  {
    name: "a scenario turn decision, with its fallback",
    sends: [unread("backup"), { ...answers("medium", {}), tool: "continue_test" }],
    run: ({ scenarioJudge }) => scenarioJudge.judge(scenarioJudgeCall({ phase: "decision" })),
  },
  {
    name: "a completion written by an LLM, with its fallback",
    sends: [unread("medium"), answers("thinking", { verdict: "pass", reasoning: "r" })],
    run: ({ completions }) =>
      completions.complete(completion({ schema: { name: "verdict", schema: REASONING } })),
  },
  {
    name: "a completion filled from one verdict",
    sends: [answers("medium")],
    run: ({ completions }) => completions.complete(completion()),
  },
];

const ROUTED_RATE = instantEvalJudgeRouteRateVersion({
  routePricing: BILLING_PRICING,
  pricing: INSTANT_EVAL_PRICING,
});

describe("given a route table with no flat-price backend", () => {
  describe.each([
    ["an organization that pays for usage", true],
    ["an organization on its free budget", false],
  ])("when %s takes a path that pays a provider", (_who, usageBilled) => {
    /** @scenario "Every send a provider charges for is billed at our cost plus the markup" */
    it.each(PAID_PATHS)("bills $name", async ({ run, rows = 1, name: _name, ...scripted }) => {
      await using harness = billingHarness({ ...scripted, usageBilled });

      const ended = await run(harness).then(
        () => "answered",
        () => "stopped",
      );
      expect(ended).toBe(scripted.stopsDuringSend === undefined ? "answered" : "stopped");
      await harness.settled({ rows });

      const models = scripted.sends.map((send) => send.model);
      expect(harness.answeredModels().toSorted()).toEqual(models.toSorted());
      const charged = harness.chargedNanoUsd();
      expect(charged).toBeGreaterThan(0);
      const billed = harness.recorded.reduce((sum, fact) => sum + fact.priceNanoUsd, 0);
      // Each fact is rounded to a whole nano-USD, so the sum is off by less than one per fact.
      expect(Math.abs(billed - charged * INSTANT_EVAL_PRICING.markup)).toBeLessThan(rows);
      expect(new Set(harness.recorded.map((fact) => fact.rateVersion))).toEqual(
        new Set([ROUTED_RATE]),
      );
      expect(new Set(harness.recorded.map((fact) => fact.requestId)).size).toBe(rows);
    });
  });
});
