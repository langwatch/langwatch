import {
  INSTANT_EVAL_PRICING,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalJudgeSpendPricedEventData,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { vi } from "vitest";

import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import type { InstantEvalJudgeHoldRepository } from "../../repositories/instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { instantEvalJudgeHeldPriceNanoUsdOf } from "../../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import { InstantEvalJudgeFactsService } from "../../services/instant-eval-judge-facts.service.ts";
import { InstantEvalJudgeRouterService } from "../../services/instant-eval-judge-router.service.ts";
import type { InstantEvalJudgeSpendOutbox } from "../../services/instant-eval-judge-spend-append.service.ts";
import { InstantEvalJudgeService } from "../../services/instant-eval-judge.service.ts";
import { MemoryInstantEvalClassifierChannel } from "./instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "./instant-eval-decision-model.test-fakes.ts";
import { syntheticRouteTable } from "./instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "./instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "./instant-eval-rate-limiter.test-fakes.ts";

const PROJECT_ID = "project-1";
export const ORGANIZATION_ID = "organization-1";
export const MARKUP = INSTANT_EVAL_PRICING.markup;
/** What a call's plan comes to at its worst: 0.39 USD at the published markup of 1.3. */
const WORST_CASE_NANO = 300_000_000;
export const HELD_NANO = Math.ceil(WORST_CASE_NANO * MARKUP);
/** The spend already on the books: half a dollar, so one worst case fits and two do not. */
const SPENT_NANO = 500_000_000n;

const QUESTION: InstantEvalQuestion = {
  id: "verdict",
  kind: "boolean",
  instructions: "The output answers the input",
};
export const call = {
  projectId: PROJECT_ID,
  text: "Input: hi\nOutput: hello",
  questions: [QUESTION],
};
export const routed = { ...call, route: SEARCH_ROUTE };
/** Long enough for the slot that asks the two decision models alone, whose throw is rethrown. */
export const routedPair = { ...routed, text: "hello there ".repeat(400) };
/** What the same call holds unrouted: the classifier's one send at its worst. */
export const UNROUTED_HELD_NANO = instantEvalJudgeHeldPriceNanoUsdOf({
  costNanoUsd: instantEvalJudgeUnroutedWorstCaseNanoUsd(call),
  markup: MARKUP,
});

/** Every backend's price, so a token costs 1,000 nano-USD whichever leg bills it. */
const PRICE = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 1 };
export const ROUTE_PRICING = {
  version: "test",
  backends: { "decision-a": PRICE, "decision-b": PRICE, "llm-a": PRICE, "llm-b": PRICE },
};
/** What the routed primary bills by default, and what that costs us. */
const PRIMARY_TOKENS = 5;
export const PRIMARY_COST_NANO = 5_000;

/** One verdict, sure enough not to escalate unless told otherwise. */
export function answered({
  inputTokens = PRIMARY_TOKENS,
  probability = 0.98,
}: { inputTokens?: number; probability?: number } = {}): InstantEvalJudgement {
  return {
    verdicts: [{ questionId: QUESTION.id, probability }],
    inputTokens,
    isTextTruncated: false,
  };
}

/** A promise a test settles by hand, so calls stay in flight while it looks at the store. */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

type DecisionsAnswer = Parameters<
  typeof ScriptedInstantEvalHostedDecisionsChannel.create
>[0]["answer"];
type LlmAnswer = Parameters<typeof ScriptedInstantEvalLlmJudgeChannel.create>[0]["answer"];
type ClassifierAnswer = Parameters<typeof MemoryInstantEvalClassifierChannel.create>[0]["answer"];

/**
 * The judge over the real router and the memory stores. Only the providers are scripted: the plan
 * asks `decisions` first, escalates an unsure answer to `llm`, and falls back to `classifier`,
 * which also answers every unrouted call.
 */
export function routedHoldHarness({
  usageBilled,
  searchCeilingNanoUsd = WORST_CASE_NANO,
  hasClassifier = true,
  isDefaultRouted = false,
  isKeptOnClassifier = false,
  holds,
  clock = { now: 0 },
  isSpendRowLate = false,
  table = syntheticRouteTable(),
  routePricing = ROUTE_PRICING,
}: {
  usageBilled?: boolean;
  /** Null is a call the leaf names no worst case for. */
  searchCeilingNanoUsd?: number | null;
  hasClassifier?: boolean;
  /** A call that carries no route takes the search route, as where no hosted classifier is. */
  isDefaultRouted?: boolean;
  /** The organization's switch that keeps it on the hosted classifier is on. */
  isKeptOnClassifier?: boolean;
  holds?: (store: MemoryInstantEvalJudgeHoldRepository) => InstantEvalJudgeHoldRepository;
  clock?: { now: number };
  /** Leaves each priced fact unprojected until `landRows`, as a lagging spend pipeline does. */
  isSpendRowLate?: boolean;
  table?: InstantEvalJudgeRouteTable;
  routePricing?: InstantEvalJudgeRoutePricing;
} = {}) {
  const now = () => Temporal.Instant.fromEpochMilliseconds(clock.now);
  const store = MemoryInstantEvalJudgeHoldRepository.create({ now });
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
    }),
    holds: holds ? holds(store) : store,
  };
  const classify = vi.fn<ClassifierAnswer>(async () => answered({ inputTokens: 1_000 }));
  const decisions = vi.fn<DecisionsAnswer>(() => answered());
  const llm = vi.fn<LlmAnswer>(() => ({
    outcome: "answered",
    verdict: true,
    inputTokens: 1,
    outputTokens: 1,
  }));
  const classifier = hasClassifier
    ? MemoryInstantEvalClassifierChannel.create({ answer: classify })
    : undefined;
  const limiter = MemoryInstantEvalRateLimiter.create();
  const { logger, lines } = createTestLogger();
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: routePricing,
    classifier,
    hostedDecisions: ScriptedInstantEvalHostedDecisionsChannel.create({ answer: decisions }),
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({ answer: llm }),
    limiter,
    logger,
  });
  let minted = 0;
  const facts = InstantEvalJudgeFactsService.create({ repositories });
  const unprojected: InstantEvalJudgeSpendPricedEventData[] = [];
  const charged: number[] = [];
  const landRows = async () => {
    for (const fact of unprojected.splice(0)) {
      await facts.recordSpend({
        organizationId: fact.organizationId,
        requestId: fact.requestId,
        spendNanoUsd: BigInt(fact.priceNanoUsd),
        occurredAtMs: fact.occurredAt,
        holdId: fact.holdId,
      });
    }
  };
  const flags = MemoryInstantEvalHostedSwitchesChannel.create();
  if (isKeptOnClassifier) {
    flags.set({
      flag: INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
      organizationId: ORGANIZATION_ID,
      state: "on",
    });
  }
  const service = InstantEvalJudgeService.create({
    flags,
    decisionModels: ScriptedInstantEvalDecisionModelChannel.create({ answer: () => answered() }),
    repositories,
    classifier,
    router,
    routePricing,
    limiter,
    isCloud: true,
    defaultRoute: isDefaultRouted ? SEARCH_ROUTE : undefined,
    routedSearchCeilingNanoUsd: () => searchCeilingNanoUsd ?? undefined,
    recordSpendPriced: async (fact) => {
      unprojected.push(fact);
      charged.push(fact.priceNanoUsd);
      if (!isSpendRowLate) await landRows();
    },
    spendOutbox: createApiFixture<InstantEvalJudgeSpendOutbox>(),
    mintRequestId: () => `minted-${++minted}`,
    now,
    logger,
  });
  const seed = async ({
    spentNanoUsd = SPENT_NANO,
    monthlyMaximumNanoUsd,
  }: { spentNanoUsd?: bigint; monthlyMaximumNanoUsd?: bigint } = {}) => {
    if (monthlyMaximumNanoUsd !== undefined) {
      await repositories.usageBilling.setMonthlyMaximum({
        organizationId: ORGANIZATION_ID,
        monthlyMaximumNanoUsd,
      });
    }
    if (usageBilled !== undefined) {
      await repositories.usageBilling.upsert({
        organizationId: ORGANIZATION_ID,
        usageBilled,
        occurredAtMs: 1,
        fromCatchUp: false,
      });
    }
    await repositories.spend.create({
      organizationId: ORGANIZATION_ID,
      requestId: "earlier",
      spendNanoUsd: spentNanoUsd,
      occurredAtMs: 1,
    });
  };
  const held = () => store.heldNanoUsd({ organizationId: ORGANIZATION_ID });
  return {
    service,
    decisions,
    llm,
    classifier: classify,
    store,
    held,
    seed,
    lines,
    clock,
    landRows,
    charged,
  };
}

/** The memory store with some of its operations replaced. */
export function overriding({
  store,
  replaced,
}: {
  store: MemoryInstantEvalJudgeHoldRepository;
  replaced: Partial<InstantEvalJudgeHoldRepository>;
}): InstantEvalJudgeHoldRepository {
  return {
    reserve: (input) => store.reserve(input),
    release: (input) => store.release(input),
    getPosted: (input) => store.getPosted(input),
    post: (input) => store.post(input),
    ...replaced,
  };
}
