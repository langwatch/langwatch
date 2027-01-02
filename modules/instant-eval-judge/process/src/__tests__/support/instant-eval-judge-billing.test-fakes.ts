/**
 * The judge, scenario judge and completions over the real LLM channel and a stand-in socket that
 * plays one scripted send at a time and keeps what the provider charged for it. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-pricing.feature
 */
import {
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalJudgeSpendPricedEventData,
  instantEvalJudgeRouteTableSchema,
  instantEvalJudgeSpendPricedEventDataSchema,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { MockAgent } from "undici";
import { expect, vi } from "vitest";
import { z } from "zod";

import { HttpInstantEvalHostedDecisionsChannel } from "../../channels/http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../../channels/http/http.instant-eval-llm-judge.channel.ts";
import { MemoryInstantEvalDecisionModelChannel } from "../../channels/memory/memory.instant-eval-decision-model.channel.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
  MemoryInstantEvalJudgeUsageBillingRepository,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeCompletionService } from "../../services/instant-eval-judge-completion.service.ts";
import { InstantEvalJudgeRouterService } from "../../services/instant-eval-judge-router.service.ts";
import type { InstantEvalJudgeSpendOutbox } from "../../services/instant-eval-judge-spend-append.service.ts";
import { InstantEvalJudgeService } from "../../services/instant-eval-judge.service.ts";
import { InstantEvalScenarioJudgeService } from "../../services/instant-eval-scenario-judge.service.ts";
import { MemoryInstantEvalRateLimiter } from "./instant-eval-rate-limiter.test-fakes.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const GATEWAY = "https://gateway.example.com";

/** One send a test expects, in order, and the tokens the provider charges for it. */
export interface ProviderSend {
  readonly model: string;
  readonly tokens: readonly [input: number, output: number];
  /** The arguments of the tool the answer calls; absent, it calls none. */
  readonly args?: unknown;
  /** The tool it calls; absent, the one the request forces. */
  readonly tool?: string;
  readonly status?: number;
  readonly delayMs?: number;
  /** A Decisions send, answered with this probability of yes, or charged and left unanswered. */
  readonly probability?: number | "unanswered";
}

/** Uneven prices, so a leg billed at another leg's rate, or at none, does not add up. */
export const BILLING_PRICING: InstantEvalJudgeRoutePricing = {
  version: "billing-test",
  backends: {
    small: { usdPerMillionInputTokens: 0.11, usdPerMillionOutputTokens: 0.33 },
    medium: { usdPerMillionInputTokens: 0.23, usdPerMillionOutputTokens: 0.66 },
    thinking: { usdPerMillionInputTokens: 0.7, usdPerMillionOutputTokens: 5 },
    backup: { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.5 },
    decision: { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0.07 },
  },
};

/** No classifier backend, each with a fallback; every model is named after its backend. */
export function billingRouteTable({
  escalates = false,
}: {
  /** The yes or no evaluator asks a decision backend first and escalates an unsure answer. */
  escalates?: boolean;
} = {}): InstantEvalJudgeRouteTable {
  const llm = (model: string, fallback: string) => ({
    kind: "openai_responses",
    model,
    timeoutMs: 300,
    fallbacks: [fallback],
  });
  const slots = (primary: string) => {
    const slot = { instant: { primary } };
    return { short: slot, long: slot, arithmetic: slot };
  };
  const escalating = {
    instant: { primary: "decision", escalateTo: "medium", threshold: 0.98 },
  };
  return instantEvalJudgeRouteTableSchema.parse({
    version: 1,
    defaultMode: { search: "instant", llm_judge: "instant", scenario_judge: "instant" },
    buckets: [
      { name: "short", maxTokens: 7999 },
      { name: "long", maxTokens: null },
    ],
    arithmetic: {
      maxTokens: 0,
      source: { search: "request", llm_judge: "request", scenario_judge: "request" },
    },
    backends: {
      small: llm("small", "backup"),
      medium: llm("medium", "thinking"),
      thinking: llm("thinking", "medium"),
      backup: llm("backup", "medium"),
      decision: {
        kind: "decisions",
        model: "decision",
        timeoutMs: 300,
        fallbacks: ["small", "backup"],
      },
    },
    routes: {
      search: slots("small"),
      llm_judge: escalates
        ? { short: escalating, long: escalating, arithmetic: escalating }
        : slots("medium"),
      scenario_judge: slots("small"),
    },
    kinds: {
      score: { sureness: "spread", default: { instant: { primary: "thinking" } } },
      category: { sureness: "margin", default: { instant: { primary: "thinking" } } },
    },
    scenarioDecision: { backend: "backup" },
  });
}

const sentSchema = z.object({
  model: z.string(),
  tool_choice: z.union([z.string(), z.object({ name: z.string() })]).optional(),
  questions: z.array(z.object({ name: z.string() })).optional(),
});

/** What the provider answers: the scripted tool call, or a probability for each question. */
function answerOf({ send, asked }: { send: ProviderSend; asked: z.infer<typeof sentSchema> }) {
  const { args, probability } = send;
  const usage = { input_tokens: send.tokens[0], output_tokens: send.tokens[1] };
  if (probability !== undefined) {
    const names = probability === "unanswered" ? [] : (asked.questions ?? []);
    return { answers: names.map(({ name }) => ({ type: "predicate", name, probability })), usage };
  }
  const forced = typeof asked.tool_choice === "object" ? asked.tool_choice.name : "";
  const toolCall = {
    type: "function_call",
    name: send.tool ?? forced,
    arguments: JSON.stringify(args),
  };
  return { output: args === undefined ? [{ type: "message" }] : [toolCall], usage };
}

export type BillingHarness = ReturnType<typeof billingHarness>;

export function billingHarness({
  sends,
  usageBilled,
  stopsDuringSend,
  table = billingRouteTable(),
}: {
  sends: readonly ProviderSend[];
  usageBilled: boolean;
  /** The send, counted from one, whose answer the caller's stop does not wait for. */
  stopsDuringSend?: number;
  table?: InstantEvalJudgeRouteTable;
}) {
  const sent: string[] = [];
  const stop = new AbortController();
  let started = 0;
  let charged = 0;
  const charge = ({ model, tokens }: ProviderSend) => {
    const rate = BILLING_PRICING.backends[model];
    if (!rate) throw new Error(`no price for ${model}`);
    charged += tokens[0] * rate.usdPerMillionInputTokens * 1_000;
    charged += tokens[1] * rate.usdPerMillionOutputTokens * 1_000;
  };
  const agent = new MockAgent();
  agent.disableNetConnect();
  for (const send of sends) {
    const path = send.probability === undefined ? "/v1/responses" : "/v1/decisions";
    agent
      .get(GATEWAY)
      .intercept({ path, method: "POST" })
      .reply(send.status ?? 200, ({ body }) => {
        const asked = sentSchema.parse(JSON.parse(typeof body === "string" ? body : ""));
        sent.push(asked.model);
        charge(send);
        return answerOf({ send, asked });
      })
      .delay(send.delayMs ?? 1);
  }
  const { logger } = createTestLogger();
  const gatewayGuard = async () => {
    started += 1;
    if (started === stopsDuringSend) setTimeout(() => stop.abort(), 1);
    return true;
  };
  const llmJudge = HttpInstantEvalLlmJudgeChannel.create({
    keys: { openai_responses: "key" },
    dispatcher: agent,
    gatewayBaseUrl: GATEWAY,
    gatewayGuard,
    logger,
  });
  const hostedDecisions = HttpInstantEvalHostedDecisionsChannel.create({
    apiKey: "key",
    dispatcher: agent,
    gatewayBaseUrl: GATEWAY,
    gatewayGuard,
    logger,
  });
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    holds: MemoryInstantEvalJudgeHoldRepository.create(),
    usageBilling: MemoryInstantEvalJudgeUsageBillingRepository.create({
      rows: new Map([
        [
          ORGANIZATION_ID,
          { organizationId: ORGANIZATION_ID, usageBilled, occurredAtMs: 1, fromCatchUp: false },
        ],
      ]),
    }),
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
    }),
  };
  const limiter = MemoryInstantEvalRateLimiter.create();
  const pricing = BILLING_PRICING;
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing,
    classifier: undefined,
    hostedDecisions,
    llmJudge,
    limiter,
    logger,
  });
  const recorded: InstantEvalJudgeSpendPricedEventData[] = [];
  let minted = 0;
  const judge = InstantEvalJudgeService.create({
    isScenarioJudgeConfigured: () => true,
    flags: MemoryInstantEvalHostedSwitchesChannel.create(),
    decisionModels: MemoryInstantEvalDecisionModelChannel.create(),
    repositories,
    classifier: undefined,
    defaultRoute: SEARCH_ROUTE,
    router,
    routePricing: pricing,
    limiter,
    isCloud: true,
    recordSpendPriced: async (fact) => {
      recorded.push(instantEvalJudgeSpendPricedEventDataSchema.parse(fact));
    },
    spendOutbox: createApiFixture<InstantEvalJudgeSpendOutbox>(),
    mintRequestId: () => `minted-${++minted}`,
    now: () => Temporal.Instant.fromEpochMilliseconds(1_760_000_000_000),
    logger,
  });
  const over = { judge, table, pricing, llmJudge, limiter, logger };

  return {
    judge,
    scenarioJudge: InstantEvalScenarioJudgeService.create({ ...over, router }),
    completions: InstantEvalJudgeCompletionService.create({
      ...over,
      searchCall: () => ({ outcome: "unrouted" }),
    }),
    recorded,
    stopSignal: stop.signal,
    /** The models that answered, in the order their answers landed. */
    answeredModels: () => sent,
    chargedNanoUsd: () => charged,
    /** Waits for every scripted send to be charged and every expected fact to be written. */
    settled: ({ rows }: { rows: number }) =>
      vi.waitFor(
        () => {
          expect(sent).toHaveLength(sends.length);
          expect(recorded).toHaveLength(rows);
        },
        { timeout: 5_000 },
      ),
    [Symbol.asyncDispose]: () => agent.close(),
  };
}
