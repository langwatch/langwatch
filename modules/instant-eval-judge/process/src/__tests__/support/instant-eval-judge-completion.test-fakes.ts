/**
 * A completion service over scripted channels and memory repositories, for the completion unit
 * tests and the corpus run through it. No network unless a test passes its own LLM channel.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */
import {
  type InstantEvalJudgeCompletionCall,
  type InstantEvalRoutedSearchCallInput,
  type InstantEvalJudgeRouteTable,
  type InstantEvalJudgeSpendPricedEventData,
  instantEvalJudgeRouteTableSchema,
  instantEvalJudgeSpendPricedEventDataSchema,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";

import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmToolCallAnswer,
} from "../../channels/instant-eval-llm-judge.channel.ts";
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
import { MemoryInstantEvalClassifierChannel } from "./instant-eval-classifier.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "./instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "./instant-eval-rate-limiter.test-fakes.ts";
import { SYNTHETIC_SCENARIO_PRICING } from "./instant-eval-scenario-judge.test-fakes.ts";

export const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const NOW = 1_760_000_000_000;

export const POLITE = {
  type: "object",
  properties: { passed: { type: "boolean", description: "True when the reply is polite." } },
  required: ["passed"],
};

export const POLITE_WITH_PROBABILITY = {
  type: "object",
  properties: {
    passed: { type: "boolean", description: "True when the reply is polite." },
    score: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: 'The probability that "passed" is true.',
    },
  },
  required: ["passed", "score"],
};

export const REASONING = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    reasoning: { type: "string" },
  },
  required: ["verdict", "reasoning"],
  additionalProperties: false,
};

/** llm_judge escalates an unsure decision to llm-a; the scenario decision backend is llm-b. */
export function completionRouteTable({
  withLlm = true,
  llmKind = "openai_responses",
  llmModel = "llm-model-a",
  llmOnlyAsFallback = false,
  llmFallsBack = false,
}: {
  withLlm?: boolean;
  llmKind?: string;
  llmModel?: string;
  /** The LLM is reached only as the decision backend's fallback, never escalated to. */
  llmOnlyAsFallback?: boolean;
  /** The first LLM falls back to a second one. */
  llmFallsBack?: boolean;
} = {}): InstantEvalJudgeRouteTable {
  const entry =
    withLlm && !llmOnlyAsFallback
      ? { instant: { primary: "decision-a", escalateTo: "llm-a", threshold: 0.98 } }
      : { instant: { primary: "decision-a" } };
  const jev = { instant: { primary: "decision-b" } };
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
      "decision-a": {
        kind: "decisions",
        model: "decision-model-a",
        ...(llmOnlyAsFallback ? { fallbacks: ["llm-a"] } : {}),
      },
      "decision-b": { kind: "jev" },
      "llm-a": {
        kind: llmKind,
        model: llmModel,
        timeoutMs: 5000,
        ...(llmFallsBack ? { fallbacks: ["llm-b"] } : {}),
      },
      "llm-b": { kind: "anthropic_messages", model: "llm-model-b", timeoutMs: 5000 },
    },
    routes: {
      search: { short: jev, long: jev, arithmetic: jev },
      llm_judge: { short: entry, long: entry, arithmetic: entry },
      scenario_judge: { short: jev, long: jev, arithmetic: jev },
    },
    scenarioDecision: { backend: "llm-b" },
  });
}

export const written = (input: unknown): InstantEvalLlmToolCallAnswer => ({
  outcome: "answered",
  tool: "verdict",
  input,
  inputTokens: 2_000,
  outputTokens: 80,
});

export function completionHarness({
  probability = 0.995,
  decisionFails = false,
  decisionRefuses = false,
  llmVerdict = true,
  toolCall = () => written({ verdict: "fail", reasoning: "The policy says 30 days." }),
  table = completionRouteTable(),
  usageBilled = true,
  spentNanoUsd = 0n,
  realLlmJudge,
  decision,
  isSearchRoutable = false,
}: {
  /** What the routed-Instant check says of a call: routable sends `search`. */
  isSearchRoutable?: boolean;
  /** Every decision backend answers nothing and bills nothing. */
  decisionFails?: boolean;
  /** Every decision backend refuses the text, and bills it. */
  decisionRefuses?: boolean;
  /** The decision backend's answer: a probability, or a choice by its label. */
  decision?: Readonly<{ probability: number }> | Readonly<{ label: string }>;
  /** A real channel (over a stand-in socket) in place of the scripted one. */
  realLlmJudge?: InstantEvalLlmJudgeChannel;
  /** What the decision backend says yes is; under the threshold the router escalates. */
  probability?: number;
  llmVerdict?: boolean;
  toolCall?: () => InstantEvalLlmToolCallAnswer;
  table?: InstantEvalJudgeRouteTable;
  usageBilled?: boolean;
  spentNanoUsd?: bigint;
} = {}) {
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
  const decide = async ({ questions }: { questions: readonly { id: string }[] }) => {
    if (decisionFails) return { verdicts: [], inputTokens: 0, isTextTruncated: false };
    if (decisionRefuses) {
      const skippedReason = "classifier_refused" as const;
      return { verdicts: [], skippedReason, inputTokens: 600, isTextTruncated: false };
    }
    return decideWith({ questions });
  };
  const decideWith = ({ questions }: { questions: readonly { id: string }[] }) => ({
    verdicts: questions.map((question) =>
      decision && "label" in decision
        ? { questionId: question.id, label: decision.label }
        : { questionId: question.id, probability: decision?.probability ?? probability },
    ),
    inputTokens: 600,
    isTextTruncated: false,
  });
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({ answer: decide });
  /** The question ids the classifier was asked, one entry per send. */
  const classifierRequests: string[] = [];
  const classifier = MemoryInstantEvalClassifierChannel.create({
    answer: async (input) => {
      classifierRequests.push(...input.questions.map((question) => question.id));
      return decide(input);
    },
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({
    answer: (): InstantEvalLlmJudgeAnswer => ({
      outcome: "answered",
      verdict: llmVerdict,
      inputTokens: 700,
      outputTokens: 30,
    }),
    toolCall,
  });
  const limiter = MemoryInstantEvalRateLimiter.create();
  const { logger } = createTestLogger();
  const pricing = SYNTHETIC_SCENARIO_PRICING;
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing,
    classifier,
    hostedDecisions,
    llmJudge: realLlmJudge ?? llmJudge,
    limiter,
    logger,
  });
  const recorded: InstantEvalJudgeSpendPricedEventData[] = [];
  const searchCalls: InstantEvalRoutedSearchCallInput[] = [];
  let minted = 0;
  const judge = InstantEvalJudgeService.create({
    flags: MemoryInstantEvalHostedSwitchesChannel.create(),
    decisionModels: MemoryInstantEvalDecisionModelChannel.create(),
    repositories,
    classifier,
    router,
    routePricing: pricing,
    limiter,
    isCloud: true,
    recordSpendPriced: async (fact) => {
      recorded.push(instantEvalJudgeSpendPricedEventDataSchema.parse(fact));
    },
    spendOutbox: createApiFixture<InstantEvalJudgeSpendOutbox>(),
    mintRequestId: () => `minted-${++minted}`,
    now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
    logger,
  });
  const service = InstantEvalJudgeCompletionService.create({
    judge,
    table,
    pricing,
    llmJudge: realLlmJudge ?? llmJudge,
    limiter,
    searchCall: (input) => {
      searchCalls.push(input);
      return isSearchRoutable ? { outcome: "routed", ceilingNanoUsd: 1 } : { outcome: "unrouted" };
    },
    logger,
  });
  const seed = async () => {
    if (spentNanoUsd === 0n) return;
    await repositories.spend.create({
      organizationId: ORGANIZATION_ID,
      requestId: "earlier",
      spendNanoUsd: spentNanoUsd,
      occurredAtMs: 1,
    });
  };
  return {
    service,
    judge,
    hostedDecisions,
    classifierRequests,
    llmJudge,
    recorded,
    seed,
    searchCalls,
  };
}

export function completion(
  overrides: Partial<InstantEvalJudgeCompletionCall> = {},
): InstantEvalJudgeCompletionCall {
  return {
    projectId: PROJECT_ID,
    job: "evals",
    spendModel: "langwatch/evals-preview",
    instructions: "Was the agent polite?",
    transcript: "user: thanks!\nassistant: you are welcome",
    schema: { name: "verdict", schema: POLITE },
    billedAs: "model_call",
    ...overrides,
  };
}
