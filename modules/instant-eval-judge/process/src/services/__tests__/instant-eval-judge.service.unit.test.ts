/**
 * The judge call's fixed order (ADR-174 decisions 8, 9, 12, 14, 15): cloud only, unknown project,
 * budget, classify, price, priced fact. Refusals are returned and call no classifier.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { QueueStagingClosedError } from "@langwatch/group-queue";
import {
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgeCall,
  InstantEvalJudgeStoppedError,
  instantEvalSkipped,
  type InstantEvalJudgement,
  type InstantEvalJudgeSpendPricedEventData,
  instantEvalJudgeSpendPricedEventDataSchema,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { NODE_LOG_SERIALIZERS } from "@langwatch/observability";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "../../__tests__/support/instant-eval-decision-model.test-fakes.ts";
import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  hangUntilAborted,
  publicInstantEvalJudgeRouter,
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import type { InstantEvalClassifyRequest } from "../../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelAnswer } from "../../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalProviderSpend } from "../../channels/instant-eval-judge.channels.ts";
import { MemoryInstantEvalDecisionModelChannel } from "../../channels/memory/memory.instant-eval-decision-model.channel.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import type { InstantEvalJudgeHoldRepository } from "../../repositories/instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT,
  RedisInstantEvalJudgeHoldRepository,
} from "../../repositories/redis/redis.instant-eval-judge-hold.repository.ts";
import { instantEvalJudgeHeldPriceNanoUsdOf } from "../../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeSpendPricedOf } from "../../rules/instant-eval-judge-spend.rules.ts";
import { InstantEvalJudgeFactsService } from "../instant-eval-judge-facts.service.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";
import {
  InstantEvalJudgeSpendNotConnectedError,
  type InstantEvalJudgeSpendOutbox,
} from "../instant-eval-judge-spend-append.service.ts";
import { InstantEvalJudgeService } from "../instant-eval-judge.service.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const NOW = 1_760_000_000_000;
const NANO_PER_USD = 1_000_000_000n;
const ONE_DOLLAR = NANO_PER_USD;

const QUESTION: InstantEvalQuestion = {
  id: "verdict",
  kind: "boolean",
  instructions: "The output answers the input",
};

function answered(inputTokens: number): InstantEvalJudgement {
  return {
    verdicts: [{ questionId: QUESTION.id, probability: 0.9 }],
    inputTokens,
    isTextTruncated: false,
  };
}

/** The classifier's answer a moment later, so a burst is all admitted before any is priced. */
function answeredLater(inputTokens: number) {
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return answered(inputTokens);
  };
}

type Classify = (
  request: InstantEvalClassifyRequest,
  signal?: AbortSignal,
) => Promise<InstantEvalJudgement>;

function harness({
  isCloud = true,
  hasClassifier = true,
  classify = async () => answered(500),
  isProjectKnown = true,
  usageBilled,
  spentNanoUsd = 0n,
  routeUsdPerMillion = 1,
  mint,
  decisionAnswer,
  spend,
  searchCeilingNanoUsd,
  holdStore,
  decisionsInputTokens = 1_000_000,
  decisionsProbability = 0.05,
  llmUsdPerMillion,
  llmAnswer,
  isSpendRowLate = false,
}: {
  /** Leaves each priced fact unprojected until `landRows`, as a lagging spend pipeline does. */
  isSpendRowLate?: boolean;
  isCloud?: boolean;
  hasClassifier?: boolean;
  classify?: Classify;
  isProjectKnown?: boolean;
  /** Absent leaves the organization never folded, which reads as not billed. */
  usageBilled?: boolean;
  spentNanoUsd?: bigint;
  /** The Decisions backend's price; zero is a valid, self-hosted price. */
  routeUsdPerMillion?: number;
  /** Stands in for the request id source; a counter otherwise. */
  mint?: () => string;
  decisionAnswer?: () => InstantEvalDecisionModelAnswer;
  /** The hold store; the memory one otherwise. */
  holdStore?: InstantEvalJudgeHoldRepository;
  /** What the hosted Decisions backend bills per send. */
  decisionsInputTokens?: number;
  /** How sure the Decisions backend is; under the table's threshold escalates to an LLM. */
  decisionsProbability?: number;
  /** The escalation LLM's price; absent, it has none and can never be held. */
  llmUsdPerMillion?: number;
  llmAnswer?: Parameters<typeof ScriptedInstantEvalLlmJudgeChannel.create>[0]["answer"];
  spend?: InstantEvalProviderSpend;
  /** What the leaf says a routed search call can cost; absent means it does not route. */
  searchCeilingNanoUsd?: number;
} = {}) {
  const clock = { now: NOW };
  const holds = MemoryInstantEvalJudgeHoldRepository.create({
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
  });
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    holds: holdStore ?? holds,
    // Project's and organization's tables, stood in: the project is placed or it is not.
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map(isProjectKnown ? [[PROJECT_ID, { organizationId: ORGANIZATION_ID }]] : []),
    }),
  };
  const facts = InstantEvalJudgeFactsService.create({ repositories });
  const unprojected: InstantEvalJudgeSpendPricedEventData[] = [];
  /** The spend pipeline's subscriber over every fact not yet projected, as the worker runs it. */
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
  const classifier = MemoryInstantEvalClassifierChannel.create({ answer: classify });
  const classifySpy = vi.spyOn(classifier, "classify");
  const recorded: InstantEvalJudgeSpendPricedEventData[] = [];
  const { logger, lines } = createTestLogger();
  let minted = 0;
  let heldIds = 0;
  const decisionModels = ScriptedInstantEvalDecisionModelChannel.create({
    answer:
      decisionAnswer ??
      (() => ({
        verdicts: [{ questionId: QUESTION.id, probability: 0.7 }],
        inputTokens: 0,
        isTextTruncated: false,
      })),
  });
  const limiter = MemoryInstantEvalRateLimiter.create();
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: () => ({
      verdicts: [{ questionId: QUESTION.id, probability: decisionsProbability }],
      inputTokens: decisionsInputTokens,
      isTextTruncated: false,
    }),
  });
  const routePricing = {
    version: "test",
    backends: {
      "decision-a": { usdPerMillionInputTokens: routeUsdPerMillion, usdPerMillionOutputTokens: 0 },
      ...(llmUsdPerMillion === undefined
        ? {}
        : {
            "llm-b": {
              usdPerMillionInputTokens: llmUsdPerMillion,
              usdPerMillionOutputTokens: llmUsdPerMillion,
            },
          }),
    },
  };
  const router = InstantEvalJudgeRouterService.create({
    table: syntheticRouteTable(),
    pricing: routePricing,
    classifier: hasClassifier ? classifier : undefined,
    hostedDecisions,
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer:
        llmAnswer ??
        (() => ({ outcome: "answered", verdict: true, inputTokens: 1, outputTokens: 1 })),
    }),
    limiter,
  });
  const service = InstantEvalJudgeService.create({
    flags: MemoryInstantEvalHostedSwitchesChannel.create(),
    decisionModels,
    ...(spend ? { spend } : {}),
    repositories,
    classifier: hasClassifier ? classifier : undefined,
    // A router over a synthetic table whose LLM leg answers yes; only a call with a route uses it.
    router,
    routePricing,
    limiter,
    isCloud,
    routedSearchCeilingNanoUsd: () => searchCeilingNanoUsd,
    // The fact goes through the event schema first, as the real command's send does, so a fact
    // production would refuse fails here too; the spend row lands as the subscriber writes it.
    recordSpendPriced: async (fact) => {
      const parsed = instantEvalJudgeSpendPricedEventDataSchema.parse(fact);
      recorded.push(parsed);
      unprojected.push(parsed);
      if (!isSpendRowLate) await landRows();
    },
    spendOutbox: createApiFixture<InstantEvalJudgeSpendOutbox>(),
    mintRequestId: mint ?? (() => `minted-${++minted}`),
    mintHoldId: () => `hold-${++heldIds}`,
    now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
    logger,
  });
  const seed = async () => {
    if (usageBilled !== undefined) {
      await repositories.usageBilling.upsert({
        organizationId: ORGANIZATION_ID,
        usageBilled,
        occurredAtMs: 1,
        fromCatchUp: false,
      });
    }
    if (spentNanoUsd > 0n) {
      await repositories.spend.create({
        organizationId: ORGANIZATION_ID,
        requestId: "earlier",
        spendNanoUsd: spentNanoUsd,
        occurredAtMs: 1,
      });
    }
  };
  return {
    service,
    router,
    hostedDecisions,
    classifier: { classify: classifySpy },
    decisionModels,
    recorded,
    repositories,
    holds,
    lines,
    seed,
    clock,
    landRows,
  };
}

const call = { projectId: PROJECT_ID, text: "Input: hi\nOutput: hello", questions: [QUESTION] };

const BURST = 20;

/** The most `call` can be charged unrouted: what a free organization's call holds first. */
const CALL_WORST_PRICE_NANO_USD = instantEvalJudgeHeldPriceNanoUsdOf({
  costNanoUsd: instantEvalJudgeUnroutedWorstCaseNanoUsd(call),
  markup: INSTANT_EVAL_PRICING.markup,
});

describe("given a judge call on LangWatch cloud", () => {
  describe("when the judge has not learned the project", () => {
    /** @scenario "A project the judge does not know yet is refused, never judged free" */
    it("refuses it as unknown, returned rather than thrown, and calls no classifier", async () => {
      const { service, classifier, recorded, seed, lines } = harness({ isProjectKnown: false });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({ outcome: "refused", code: "instant_eval_project_unknown" });
      expect(classifier.classify).not.toHaveBeenCalled();
      expect(recorded).toEqual([]);
      const line = lines.findLine("warn", "project:record-created-facts");
      expect(line?.projectId).toBe(PROJECT_ID);
    });
  });

  describe("when a free organization has spent one dollar", () => {
    /** @scenario "A free organization past one dollar is refused before classifying" */
    it("refuses it with the free budget exhausted error and calls no classifier", async () => {
      const { service, classifier, seed } = harness({ spentNanoUsd: ONE_DOLLAR });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({
        outcome: "refused",
        code: "instant_eval_free_budget_exhausted",
      });
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when a paid organization on tiered pricing has spent one dollar", () => {
    /** @scenario "A paid organization on tiered pricing is capped at one dollar" */
    it("refuses it with the free budget exhausted error", async () => {
      const { service, classifier, seed } = harness({
        usageBilled: false,
        spentNanoUsd: ONE_DOLLAR,
      });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({
        outcome: "refused",
        code: "instant_eval_free_budget_exhausted",
      });
      expect(answer.outcome === "refused" && answer.message).not.toMatch(/upgrade|paid plan/i);
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when an organization the meter bills has spent one dollar", () => {
    /** @scenario "A usage-billed organization is not capped" */
    it("classifies it", async () => {
      const { service, classifier, seed } = harness({
        usageBilled: true,
        spentNanoUsd: 5n * ONE_DOLLAR,
      });
      await seed();

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(classifier.classify).toHaveBeenCalledTimes(1);
    });
  });

  describe("when an online evaluation judges for an organization the meter bills, past the dollar", () => {
    /** @scenario "An online evaluation keeps judging past the dollar where the meter bills, and is charged" */
    it("judges it and records its price, which the monthly bill charges", async () => {
      const { service, recorded, seed } = harness({
        usageBilled: true,
        spentNanoUsd: 5n * ONE_DOLLAR,
      });
      await seed();

      const answer = await service.judge({
        ...call,
        onlineEvaluation: { id: "monitor-1", name: "Tone" },
      });

      expect(answer.outcome).toBe("judged");
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ onlineEvaluation: { id: "monitor-1" } });
      expect(recorded[0]?.priceNanoUsd).toBeGreaterThan(0);
      expect(recorded[0]?.billedAs).toBeUndefined();
    });
  });

  describe("when an online evaluation judges for an organization the meter does not bill, past the dollar", () => {
    /** @scenario "An online evaluation past the dollar where the meter does not bill is refused" */
    it("is refused for the free budget, whatever credits it holds", async () => {
      const { service, classifier, seed } = harness({
        usageBilled: false,
        spentNanoUsd: ONE_DOLLAR,
      });
      await seed();

      const answer = await service.judge({
        ...call,
        onlineEvaluation: { id: "monitor-1", name: "Tone" },
      });

      expect(answer).toMatchObject({ code: "instant_eval_free_budget_exhausted" });
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when the free-budget standing is read without a call", () => {
    /** @scenario "The judge answers whether an organization is past its free allowance, by the rule it admits with" */
    it("is past only once the dollar is spent and the meter does not bill", async () => {
      const read = async (options: { usageBilled?: boolean; spentNanoUsd: bigint }) => {
        const { repositories, seed } = harness(options);
        await seed();
        const facts = InstantEvalJudgeFactsService.create({ repositories });
        return facts.isPastFreeAllowance({ organizationId: ORGANIZATION_ID });
      };

      await expect(read({ spentNanoUsd: ONE_DOLLAR / 2n })).resolves.toBe(false);
      await expect(read({ spentNanoUsd: ONE_DOLLAR })).resolves.toBe(true);
      await expect(read({ usageBilled: false, spentNanoUsd: ONE_DOLLAR })).resolves.toBe(true);
      await expect(read({ usageBilled: true, spentNanoUsd: 5n * ONE_DOLLAR })).resolves.toBe(false);
    });
  });

  describe("when a free organization at $0.99 makes a call priced $0.05", () => {
    /** @scenario "A judge call that crosses one dollar is recorded in full" */
    it("records the whole price, past the dollar", async () => {
      const inputTokens = 915_751;
      const { service, recorded, repositories, seed } = harness({
        spentNanoUsd: (99n * NANO_PER_USD) / 100n,
        classify: async () => answered(inputTokens),
      });
      await seed();

      await service.judge(call);

      const [fact] = recorded;
      expect(fact?.priceNanoUsd).toBeCloseTo(50_000_000, -4);
      const { spendNanoUsd } = await repositories.spend.getTotal({
        organizationId: ORGANIZATION_ID,
      });
      expect(spendNanoUsd).toBe((99n * NANO_PER_USD) / 100n + BigInt(fact?.priceNanoUsd ?? 0));
    });
  });

  describe("when twenty calls arrive together a billionth of a dollar under the dollar", () => {
    /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
    it.each([
      { kind: "Instant", route: undefined },
      { kind: "Evals", route: { job: "llm_judge", tokens: 100 } as const },
    ])("refuses every $kind call and keeps the spend within the dollar", async ({ route }) => {
      const { service, classifier, repositories, seed } = harness({
        spentNanoUsd: ONE_DOLLAR - 1n,
        classify: answeredLater(500),
      });
      await seed();

      const answers = await Promise.all(
        Array.from({ length: BURST }, () =>
          service.judge({ ...call, ...(route ? { route } : {}) }),
        ),
      );

      const { spendNanoUsd } = await repositories.spend.getTotal({
        organizationId: ORGANIZATION_ID,
      });
      expect(spendNanoUsd).toBeLessThanOrEqual(ONE_DOLLAR);
      expect(answers.map((answer) => answer.outcome === "refused" && answer.code)).toEqual(
        Array.from({ length: BURST }, () => "instant_eval_free_budget_exhausted"),
      );
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when twenty calls arrive together with room for three calls' worst cases", () => {
    /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
    it("answers three, refuses the other seventeen, and keeps the spend within the dollar", async () => {
      const { service, classifier, repositories, seed } = harness({
        spentNanoUsd: ONE_DOLLAR - 3n * BigInt(CALL_WORST_PRICE_NANO_USD),
        classify: answeredLater(500),
      });
      await seed();

      const answers = await Promise.all(Array.from({ length: BURST }, () => service.judge(call)));

      const judged = answers.filter((answer) => answer.outcome === "judged");
      expect(judged).toHaveLength(3);
      expect(answers.filter((answer) => answer.outcome === "refused")).toHaveLength(BURST - 3);
      expect(classifier.classify).toHaveBeenCalledTimes(3);
      const { spendNanoUsd } = await repositories.spend.getTotal({
        organizationId: ORGANIZATION_ID,
      });
      expect(spendNanoUsd).toBeLessThanOrEqual(ONE_DOLLAR);
    });
  });

  describe("when a free organization's call is answered", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("holds the worst case while out, the charge until its spend row lands, then nothing", async () => {
      let answer500: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        answer500 = resolve;
      });
      const { service, classifier, holds, seed, landRows } = harness({
        isSpendRowLate: true,
        classify: async () => {
          await released;
          return answered(500);
        },
      });
      await seed();

      const judging = service.judge(call);
      await vi.waitFor(() => expect(classifier.classify).toHaveBeenCalled());
      const heldWhileOut = await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID });
      answer500();
      const answer = await judging;

      expect(heldWhileOut).toBe(CALL_WORST_PRICE_NANO_USD);

      const priceNanoUsd = answer.outcome === "judged" ? answer.priceUsd * 1_000_000_000 : -1;
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(
        Math.round(priceNanoUsd),
      );
      await landRows();
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when a free organization's call fails, or is skipped and billed nothing", () => {
    /** @scenario "A judge call that fails or bills nothing releases its hold" */
    it.each([
      {
        how: "fails",
        classify: async () => {
          throw new Error("the classifier is away");
        },
      },
      {
        how: "is skipped",
        classify: async (): Promise<InstantEvalJudgement> =>
          instantEvalSkipped("classifier_failed"),
      },
    ])("releases the hold when it $how, so the next call fits", async ({ classify }) => {
      const { service, holds, seed } = harness({
        spentNanoUsd: ONE_DOLLAR - BigInt(CALL_WORST_PRICE_NANO_USD),
        classify,
      });
      await seed();

      await service.judge(call).catch(() => undefined);

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when a free organization's routed call is stopped after paid legs", () => {
    /** @scenario "A judge call that fails or bills nothing releases its hold" */
    it("lowers its hold to what the stopped legs were charged", async () => {
      // The Decisions leg is paid and unsure; the caller stops while the escalation is out.
      const caller = new AbortController();
      const { service, holds, seed } = harness({
        isSpendRowLate: true,
        decisionsInputTokens: 5000,
        decisionsProbability: 0.5,
        llmUsdPerMillion: 1,
        llmAnswer: (_request, signal) => {
          const stopped = hangUntilAborted<never>(signal);
          caller.abort(new DOMException("stopped", "AbortError"));
          return stopped;
        },
      });
      await seed();

      const judging = service.judge({
        ...call,
        route: { job: "llm_judge", tokens: 100 },
        signal: caller.signal,
      });

      // 5,000 Decisions tokens at a dollar per million: five thousandths of a dollar of our cost.
      await expect(judging).rejects.toMatchObject({ costNanoUsd: 5_000_000 });
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(
        5_000_000 * INSTANT_EVAL_PRICING.markup,
      );
    });
  });

  describe("when a routed call carries its caller's own cost ceiling", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("sends nothing the dollar cannot hold, and gives the caller's ceiling its hold back", async () => {
      const { service, seed } = harness({ spentNanoUsd: ONE_DOLLAR - 1n });
      await seed();
      const given: { heldNanoUsd: number; costNanoUsd: number }[] = [];
      const costCeiling = {
        hold: async () => true,
        settle: (input: { heldNanoUsd: number; costNanoUsd: number }) => void given.push(input),
      };

      const answer = await service.judge({
        ...call,
        route: { job: "llm_judge", tokens: 100 },
        costCeiling,
      });

      expect(answer).toMatchObject({ code: "instant_eval_free_budget_exhausted" });
      expect(given.length).toBeGreaterThan(0);
      expect(given.every((input) => input.costNanoUsd === 0)).toBe(true);
    });
  });

  describe("when one leg of a paired routed call cannot be held and the other answers", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("keeps the verdict the held leg gave, rather than refusing the call", async () => {
      // The pair's second backend has no price, so its worst case can never be held.
      const { service, hostedDecisions, classifier, seed } = harness({ decisionsInputTokens: 0 });
      await seed();

      const answer = await service.judge({
        ...call,
        route: { job: "llm_judge", mode: "instant", tokens: 100 },
      });

      expect(hostedDecisions.requests).toHaveLength(1);
      expect(classifier.classify).not.toHaveBeenCalled();
      expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
      expect(answer.outcome === "judged" && answer.judgement.verdicts).toHaveLength(1);
    });
  });

  describe("when a charged call's spend row has landed", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("frees the charge's hold, so a call that fits beside the spend alone is answered", async () => {
      const probe = harness();
      await probe.seed();
      const first = await probe.service.judge(call);
      const priceNanoUsd = first.outcome === "judged" ? Math.round(first.priceUsd * 1e9) : 0;
      expect(priceNanoUsd).toBeGreaterThan(0);
      // Room for one worst case beside the first call's charge, and no more.
      const { service, classifier, seed } = harness({
        spentNanoUsd: ONE_DOLLAR - BigInt(CALL_WORST_PRICE_NANO_USD) - BigInt(priceNanoUsd),
      });
      await seed();

      const answers = [await service.judge(call), await service.judge(call)];

      expect(answers.map((answer) => answer.outcome)).toEqual(["judged", "judged"]);
      expect(classifier.classify).toHaveBeenCalledTimes(2);
    });
  });

  describe("when a charged call's spend row is still late after fifteen minutes", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("keeps holding the charge, so a call that no longer fits is refused", async () => {
      const probe = harness();
      await probe.seed();
      const first = await probe.service.judge(call);
      const priceNanoUsd = first.outcome === "judged" ? Math.round(first.priceUsd * 1e9) : 0;
      // One nano-USD short of a second worst case once the first call's charge counts.
      const spentNanoUsd =
        ONE_DOLLAR - BigInt(CALL_WORST_PRICE_NANO_USD) - BigInt(priceNanoUsd) + 1n;
      const { service, classifier, seed, clock, landRows, repositories } = harness({
        spentNanoUsd,
        isSpendRowLate: true,
      });
      await seed();

      expect(await service.judge(call)).toMatchObject({ outcome: "judged" });
      clock.now += 16 * 60 * 1000;
      const late = await service.judge(call);

      expect(late).toMatchObject({ code: "instant_eval_free_budget_exhausted" });
      expect(classifier.classify).toHaveBeenCalledTimes(1);
      await landRows();
      const { spendNanoUsd } = await repositories.spend.getTotal({
        organizationId: ORGANIZATION_ID,
      });
      expect(spendNanoUsd).toBeLessThanOrEqual(ONE_DOLLAR);
    });
  });

  describe("when a run records its spend while its hold stands", () => {
    /** @scenario "A run's hold stands until the judge's spend row counts the run" */
    it("keeps the run's hold until the spend row lands, then releases it", async () => {
      const { service, holds, seed, landRows } = harness({ isSpendRowLate: true });
      await seed();
      await holds.reserve({
        organizationId: ORGANIZATION_ID,
        holdId: "run-1",
        nanoUsd: 300_000,
        limitNanoUsd: Number(ONE_DOLLAR),
        ttlMs: 24 * 60 * 60 * 1000,
      });

      await service.recordSpend({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "instanteval_run-1",
        inputTokens: 1_000,
        requests: 10,
        runId: "run-1",
        holdId: "run-1",
        occurredAt: NOW,
      });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(300_000);
      await landRows();
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the hold store stops answering after a routed call's first send was held", () => {
    /** @scenario "A hold store that cannot be reached refuses a free organization's call" */
    it("keeps the verdict and the charge of the send it held, sending nothing more", async () => {
      // The store holds the paid, unsure Decisions leg, then fails every later hold.
      let asked = 0;
      const failsAfterFirst = RedisInstantEvalJudgeHoldRepository.create({
        redis: {
          eval: (script, _keys, ...args) => {
            if (script === INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT)
              return Promise.resolve(["e", "0"]);
            asked += 1;
            if (asked > 1) return Promise.reject(new Error("the store is away"));
            return Promise.resolve([1, Number(args[4])]);
          },
        },
      });
      const escalation = vi.fn(() => ({
        outcome: "answered" as const,
        verdict: true,
        inputTokens: 1,
        outputTokens: 1,
      }));
      const { service, hostedDecisions, recorded, seed } = harness({
        holdStore: failsAfterFirst,
        decisionsInputTokens: 5000,
        decisionsProbability: 0.5,
        llmUsdPerMillion: 1,
        llmAnswer: escalation,
      });
      await seed();

      const answer = await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

      expect(hostedDecisions.requests).toHaveLength(1);
      expect(escalation).not.toHaveBeenCalled();
      expect(answer).toMatchObject({ outcome: "judged" });
      expect(answer.outcome === "judged" && answer.judgement.verdicts).toHaveLength(1);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.priceNanoUsd).toBeGreaterThan(0);
    });
  });

  describe("when an organization the meter bills makes a call", () => {
    /** @scenario "A usage-billed organization or an own decision model takes no hold" */
    it("takes no hold", async () => {
      const { service, holds, seed } = harness({ usageBilled: true });
      await seed();
      const reserve = vi.spyOn(holds, "reserve");
      const posted = vi.spyOn(holds, "getPosted");

      await service.judge(call);

      expect(reserve).not.toHaveBeenCalled();
      // A paid organization never waits on the hold store, not even to read the posted total.
      expect(posted).not.toHaveBeenCalled();
    });
  });

  describe("when the hold store cannot be reached", () => {
    /** @scenario "A hold store that cannot be reached refuses a free organization's call" */
    it.each([
      { kind: "Instant", route: undefined },
      { kind: "Evals", route: { job: "llm_judge", tokens: 100 } as const },
    ])("sends nothing for an $kind call and fails it, charging nothing", async ({ route }) => {
      const unreachable = RedisInstantEvalJudgeHoldRepository.create({
        redis: {
          eval: () => Promise.reject(new Error("the store is away")),
        },
      });
      const { service, classifier, hostedDecisions, recorded, seed } = harness({
        holdStore: unreachable,
      });
      await seed();

      const judged = service.judge({ ...call, ...(route ? { route } : {}) });

      // An infrastructure failure, not a handled refusal such as the budget being spent.
      await expect(judged).rejects.toBeInstanceOf(Error);
      await expect(judged).rejects.not.toHaveProperty("code");

      expect(classifier.classify).not.toHaveBeenCalled();
      expect(hostedDecisions.requests).toEqual([]);
      expect(recorded).toEqual([]);
    });
  });

  describe("when a paid LangWatch models API call comes from a free organization past one dollar", () => {
    /** @scenario "A paid model call never draws the free Instant Evals allowance" */
    it("judges it without the free allowance check and marks its fact as a model call", async () => {
      const { service, classifier, recorded, seed } = harness({ spentNanoUsd: ONE_DOLLAR });
      await seed();

      const answer = await service.judge({ ...call, billedAs: "model_call" });

      expect(answer).toMatchObject({ outcome: "judged" });
      expect(classifier.classify).toHaveBeenCalledTimes(1);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ billedAs: "model_call" });
    });
  });

  describe("when a paid LangWatch models API call comes from a free organization with budget left", () => {
    it("reserves no hold, so its fact carries no hold to release", async () => {
      const { service, holds, recorded, seed } = harness({ spentNanoUsd: 0n });
      await seed();
      const reserve = vi.spyOn(holds, "reserve");

      await service.judge({ ...call, billedAs: "model_call" });

      expect(reserve).not.toHaveBeenCalled();
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
      expect(recorded[0]?.holdId).toBeUndefined();
    });
  });

  describe("when a gateway virtual key's call is priced", () => {
    // supports: "The spend row of a virtual key's call names the key"
    it.each([
      { kind: "paid model call", billing: { billedAs: "model_call" as const } },
      { kind: "call held under the free allowance", billing: {} },
    ])("names the key on the $kind's fact, so its budgets are charged", async ({ billing }) => {
      const { service, recorded, seed } = harness({ spentNanoUsd: 0n });
      await seed();

      await service.judge({ ...call, ...billing, virtualKeyId: "vk-customer" });

      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.virtualKeyId).toBe("vk-customer");
    });
  });

  describe("when an in-platform judge call is priced", () => {
    it("leaves its fact unmarked", async () => {
      const { service, recorded, seed } = harness();
      await seed();

      await service.judge(call);

      expect(recorded[0]?.billedAs).toBeUndefined();
    });
  });
});

describe("given a judge call off LangWatch cloud", () => {
  describe("when a classifier key is set", () => {
    /** @scenario "Off LangWatch cloud a judge call is not configured" */
    it("answers it as classifier not configured and calls no classifier", async () => {
      const { service, classifier, seed } = harness({ isCloud: false });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({ outcome: "refused", code: "classifier_not_configured" });
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when the judge has not learned the project either", () => {
    it("answers it as not configured, with no log asking for the project catch-up", async () => {
      const { service, seed, lines } = harness({ isCloud: false, isProjectKnown: false });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({ outcome: "refused", code: "classifier_not_configured" });
      expect(lines.findLine("warn", "project:record-created-facts")).toBeUndefined();
    });
  });
});

describe("given a judge call the classifier answers", () => {
  describe("when it classified five hundred input tokens", () => {
    it("answers the customer price beside the verdict, and records that price", async () => {
      const { service, recorded, seed } = harness();
      await seed();

      const answer = await service.judge(call);

      const expected = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "minted-1",
        inputTokens: 500,
        occurredAt: NOW,
      });
      expect(answer).toMatchObject({ outcome: "judged", priceUsd: expected.priceUsd });
      // A free organization's fact names the hold its spend row releases.
      expect(recorded).toEqual([{ ...expected.fact, holdId: "single:hold-1" }]);
    });
  });

  describe("when the classifier skipped it", () => {
    /** @scenario "A judge call that used no tokens records nothing" */
    it("records no spend", async () => {
      const { service, recorded, seed } = harness({
        classify: async () => ({
          verdicts: [],
          skippedReason: "classifier_input_too_large",
          inputTokens: 0,
          isTextTruncated: false,
        }),
      });
      await seed();

      const answer = await service.judge(call);

      expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
      expect(recorded).toEqual([]);
    });
  });

  describe("when two calls carry the same retry key", () => {
    /** @scenario "The same retry key gives the same spend id" */
    it("records both under the same request id", async () => {
      const { service, recorded, seed } = harness();
      await seed();
      const requestKey = "project-1:evaluation-1:execution";

      await service.judge({ ...call, requestKey });
      await service.judge({ ...call, requestKey });

      expect(recorded.map((fact) => fact.requestId)).toEqual([
        `instantevaljudge_${requestKey}`,
        `instantevaljudge_${requestKey}`,
      ]);
    });
  });

  describe("when two calls carry no retry key", () => {
    /** @scenario "A judge call with no retry key gets a fresh spend id" */
    it("records them under different request ids", async () => {
      const { service, recorded, seed } = harness();
      await seed();

      await service.judge(call);
      await service.judge(call);

      const [first, second] = recorded.map((fact) => fact.requestId);
      expect(first).not.toBe(second);
    });
  });

  describe("when the caller cancels after the classifier answered", () => {
    /** @scenario "A judge call cancelled after the classifier answered still records its spend" */
    it("still records one spend row", async () => {
      const controller = new AbortController();
      const { service, recorded, repositories, seed } = harness({
        classify: async () => {
          controller.abort();
          return answered(500);
        },
      });
      await seed();

      await service.judge({ ...call, signal: controller.signal });

      expect(recorded).toHaveLength(1);
      const { spendNanoUsd } = await repositories.spend.getTotal({
        organizationId: ORGANIZATION_ID,
      });
      expect(spendNanoUsd).toBe(BigInt(recorded[0]?.priceNanoUsd ?? -1));
    });
  });

  describe("when its priced fact cannot be appended", () => {
    function failingAppend({
      failures,
      refusal = () => new Error("queue down"),
      stalls = false,
      refusals = [],
      outbox = "refuses",
    }: {
      failures: number;
      refusal?: () => Error;
      stalls?: boolean;
      /** Each attempt's own refusal, by attempt number; overrides `refusal` where it names one. */
      refusals?: readonly (() => Error)[];
      /** The outbox keeps the fact, rejects as a database does, hangs, or was never connected. */
      outbox?: "keeps" | "refuses" | "stalls" | "disconnected";
    }) {
      const repositories = {
        ...MemoryInstantEvalJudgeRepositories.create(),
        projects: MemoryInstantEvalJudgeProjectRepository.create({
          rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
        }),
      };
      const { logger, lines } = createTestLogger();
      const classifier = { classify: async () => answered(500) };
      const limiter = MemoryInstantEvalRateLimiter.create();
      const attempts: InstantEvalJudgeSpendPricedEventData[] = [];
      const kept: InstantEvalJudgeSpendPricedEventData[] = [];
      const service = InstantEvalJudgeService.create({
        flags: MemoryInstantEvalHostedSwitchesChannel.create(),
        decisionModels: MemoryInstantEvalDecisionModelChannel.create(),
        repositories,
        limiter,
        classifier,
        ...publicInstantEvalJudgeRouter({ classifier, limiter }),
        isCloud: true,
        recordSpendPriced: async (fact) => {
          attempts.push(fact);
          if (stalls) return new Promise<void>(() => {});
          if (attempts.length <= failures) throw (refusals[attempts.length - 1] ?? refusal)();
        },
        spendOutbox: {
          keep: async ({ fact }) => {
            if (outbox === "stalls") return new Promise<void>(() => {});
            if (outbox === "refuses") throw new Error("timeout exceeded when trying to connect");
            if (outbox === "disconnected") throw new InstantEvalJudgeSpendNotConnectedError("off");
            kept.push(fact);
          },
        },
        mintRequestId: () => "minted",
        now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
        logger,
        sleep: async () => {},
      });
      return { service, attempts, kept, lines };
    }

    /** @scenario "A judge call whose spend append fails once is recorded on retry, once" */
    it("appends it again under the same request id and answers the verdict", async () => {
      const { service, attempts } = failingAppend({ failures: 1 });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts.map((fact) => fact.requestId)).toEqual(["minted", "minted"]);
    });

    /** @scenario "A judge call's priced fact that cannot be appended lands once the queue is back" */
    it("keeps the fact in the outbox after three refused attempts and answers the verdict", async () => {
      const { service, attempts, kept, lines } = failingAppend({
        failures: 3,
        refusal: () => new QueueStagingClosedError({ queueName: "judge-spend", operation: "send" }),
        outbox: "keeps",
      });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts).toHaveLength(3);
      expect(kept).toEqual([attempts[0]]);
      expect(lines.findLine("warn", "kept in the outbox")?.requestId).toBe("minted");
      expect(lines.findLine("error", "")).toBeUndefined();
    });

    /** @scenario "A judge call whose spend append may have landed keeps its verdict, charged once" */
    it("keeps the verdict when the outbox gave no answer in time, as its row may still land", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { service, lines } = failingAppend({
        failures: 3,
        refusal: () => new QueueStagingClosedError({ queueName: "judge-spend", operation: "send" }),
        outbox: "stalls",
      });

      const judging = service.judge(call);
      await vi.advanceTimersByTimeAsync(5_000);

      expect((await judging).outcome).toBe("judged");
      expect(lines.findLine("error", "may still land")?.requestId).toBe("minted");
    });

    /** @scenario "A judge call whose spend append may have landed keeps its verdict, charged once" */
    it("keeps the verdict after three attempts that may have landed, and logs the price", async () => {
      const { service, attempts, lines } = failingAppend({ failures: 3 });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts).toHaveLength(3);
      const line = lines.findLine("error", "may still land");
      expect(line?.requestId).toBe("minted");
      expect(line?.priceNanoUsd).toBe(attempts[0]?.priceNanoUsd);
    });

    /** @scenario "A judge call whose spend append may have landed keeps its verdict, charged once" */
    it("abandons each stalled append after its deadline and keeps the verdict", async () => {
      const { service, attempts, lines } = failingAppend({ failures: 0, stalls: true });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts.map((fact) => fact.requestId)).toEqual(["minted", "minted", "minted"]);
      expect(lines.findLine("error", "may still land")?.error).toMatchObject({
        name: "SpendAppendDeadlineError",
      });
    });

    /** @scenario "A judge call whose spend append may have landed keeps its verdict, charged once" */
    it("keeps the verdict when only the first attempt may have landed and later ones were refused", async () => {
      const staging = () =>
        new QueueStagingClosedError({ queueName: "judge-spend", operation: "send" });
      const { service, attempts, lines } = failingAppend({
        failures: 3,
        refusals: [() => new Error("connection reset after send"), staging, staging],
      });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts).toHaveLength(3);
      expect(lines.findLine("error", "may still land")?.requestId).toBe("minted");
    });

    /** @scenario "A judge call whose spend cannot be recorded fails, never reporting a cost" */
    it("fails the call after three refused attempts and an outbox that was never sent it", async () => {
      const { service, attempts, lines } = failingAppend({
        failures: 3,
        refusal: () => new QueueStagingClosedError({ queueName: "judge-spend", operation: "send" }),
        outbox: "disconnected",
      });

      await expect(service.judge(call)).rejects.toMatchObject({
        code: "instant_eval_spend_not_recorded",
        retryable: true,
      });
      expect(attempts).toHaveLength(3);
      const line = lines.findLine("error", "could not be recorded");
      expect(line?.requestId).toBe("minted");
      expect(line?.fact).toEqual(attempts[0]);
      expect(line?.outboxError).toMatchObject({ name: "InstantEvalJudgeSpendNotConnectedError" });
    });

    /** @scenario "A judge call whose outbox write is rejected keeps its verdict, since the row may be stored" */
    it("answers the verdict when the outbox rejects a write it may already have stored", async () => {
      const { service, attempts, lines } = failingAppend({
        failures: 3,
        refusal: () => new QueueStagingClosedError({ queueName: "judge-spend", operation: "send" }),
        outbox: "refuses",
      });

      const answer = await service.judge(call);

      expect(answer.outcome).toBe("judged");
      expect(attempts).toHaveLength(3);
      const line = lines.findLine("error", "may still land");
      expect(line?.requestId).toBe("minted");
      expect(line?.fact).toEqual(attempts[0]);
    });
  });
});

describe("given an Instant Evals run's spend, for a project the judge has not learned", () => {
  const record = {
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    requestId: "instanteval_run-1",
    inputTokens: 2_000,
    requests: 40,
    runId: "run-1",
    occurredAt: NOW,
  };

  describe("when it is recorded through the judge", () => {
    it("appends one priced fact under the organization it was given, reading no project and no budget", async () => {
      const { service, recorded, repositories, classifier, seed } = harness({
        isProjectKnown: false,
      });
      await seed();
      const placement = vi.spyOn(repositories.projects, "getPlacement");
      const total = vi.spyOn(repositories.spend, "getTotal");

      await service.recordSpend(record);

      const { fact } = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "instanteval_run-1",
        inputTokens: 2_000,
        occurredAt: NOW,
      });
      expect(recorded).toEqual([{ ...fact, requests: 40, runId: "run-1" }]);
      expect(placement).not.toHaveBeenCalled();
      expect(total).not.toHaveBeenCalled();
      expect(classifier.classify).not.toHaveBeenCalled();
    });
  });

  describe("when its judgements reported output tokens", () => {
    /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
    it("keeps them on the priced fact at the price the same run without them is charged", async () => {
      const { service, recorded, seed } = harness();
      await seed();

      await service.recordSpend(record);
      await service.recordSpend({ ...record, outputTokens: 300 });

      const [without, withTokens] = recorded;
      expect(withTokens).toEqual({ ...without, outputTokens: 300 });
      expect(withTokens?.priceNanoUsd).toBe(without?.priceNanoUsd);
    });
  });

  describe("when it judged no tokens", () => {
    it("records nothing", async () => {
      const { service, recorded } = harness();

      await service.recordSpend({ ...record, inputTokens: 0 });

      expect(recorded).toEqual([]);
    });
  });

  describe("when neither the queue nor the outbox takes the priced fact", () => {
    /** @scenario "A run's or judged query's spend neither store takes is logged whole" */
    it("logs the whole fact and both errors, then throws so the run's finish retries", async () => {
      const limiter = MemoryInstantEvalRateLimiter.create();
      const { logger, lines } = createTestLogger();
      const attempts: InstantEvalJudgeSpendPricedEventData[] = [];
      const service = InstantEvalJudgeService.create({
        flags: MemoryInstantEvalHostedSwitchesChannel.create(),
        decisionModels: MemoryInstantEvalDecisionModelChannel.create(),
        repositories: MemoryInstantEvalJudgeRepositories.create(),
        limiter,
        classifier: undefined,
        ...publicInstantEvalJudgeRouter({ classifier: undefined, limiter }),
        isCloud: true,
        recordSpendPriced: async (fact) => {
          attempts.push(fact);
          throw new Error("queue down");
        },
        spendOutbox: {
          keep: async () => {
            throw new Error("database down");
          },
        },
        mintRequestId: () => "minted",
        now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
        // Production's serialisers, so the line holds what a real one would.
        logger: logger.child(
          {},
          { serializers: { ...NODE_LOG_SERIALIZERS, outboxError: NODE_LOG_SERIALIZERS.error } },
        ),
      });

      await expect(service.recordSpend(record)).rejects.toThrow(/queue down/);

      expect(attempts).toHaveLength(1);
      expect(lines.findLine("error", "neither appended nor kept")).toMatchObject({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "instanteval_run-1",
        error: { message: "queue down" },
        outboxError: { message: "database down" },
        fact: attempts[0],
      });
    });
  });
});

describe("given a judge call on an own decision model", () => {
  const decisionModel = {
    model: "inception/decisions:mercury-decide",
    wire: "jev" as const,
    providerModel: "mercury-decide",
    endpoint: "https://api.inceptionlabs.ai/v1/decisions",
    apiKey: "customer-key",
  };

  describe("when the project is unknown, the install is not cloud and the budget is spent", () => {
    /** @scenario "An LLM judge on an own decision model is not metered or capped" */
    it("judges through the own model at no price and records nothing", async () => {
      const { service, classifier, decisionModels, recorded, seed } = harness({
        isCloud: false,
        isProjectKnown: false,
        spentNanoUsd: 5_000_000_000n,
      });
      await seed();

      const answer = await service.judge({ ...call, decisionModel });

      expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
      expect(decisionModels.requests).toHaveLength(1);
      expect(decisionModels.requests[0]?.decisionModel).toEqual(decisionModel);
      expect(classifier.classify).not.toHaveBeenCalled();
      expect(recorded).toEqual([]);
    });
  });

  describe("when the own model reports the provider tokens it billed", () => {
    const decisionAnswer = (): InstantEvalDecisionModelAnswer => ({
      verdicts: [{ questionId: QUESTION.id, probability: 0.7 }],
      inputTokens: 0,
      isTextTruncated: false,
      providerUsage: { inputTokens: 1_800, outputTokens: 12 },
    });

    /** @scenario An own Instant Evals decision model records the provider tokens it used */
    it("writes those tokens to the spend ledger and keeps the customer price at zero", async () => {
      const ledger = MemoryInstantEvalProviderSpendChannel.create();
      const { service, recorded } = harness({ decisionAnswer, spend: ledger });

      const answer = await service.judge({ ...call, decisionModel });

      expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
      expect(answer.outcome === "judged" && answer.judgement).not.toHaveProperty("providerUsage");
      expect(recorded).toEqual([]);
      expect(ledger.recorded).toEqual([
        {
          requestId: "instant_eval_decision_model:minted-1:inception/decisions:mercury-decide",
          projectId: PROJECT_ID,
          model: "inception/decisions:mercury-decide",
          requestType: "instant_eval_decision_model",
          usage: { input_tokens: 1_800, output_tokens: 12 },
          durationMs: 0,
          occurredAt: NOW,
        },
      ]);
    });

    it("writes a redelivered call under the same request id as the first delivery", async () => {
      const ledger = MemoryInstantEvalProviderSpendChannel.create();
      const { service } = harness({ decisionAnswer, spend: ledger });

      await service.judge({ ...call, decisionModel, requestKey: "evaluation-7" });
      await service.judge({ ...call, decisionModel, requestKey: "evaluation-7" });

      const requestIds = ledger.recorded.map(({ requestId }) => requestId);
      expect(requestIds).toEqual([
        "instant_eval_decision_model:instantevaljudge_evaluation-7:inception/decisions:mercury-decide",
        "instant_eval_decision_model:instantevaljudge_evaluation-7:inception/decisions:mercury-decide",
      ]);
    });

    describe("and the AI gateway already metered the call", () => {
      /** @scenario "A decision model the AI gateway meters is sent once and writes no spend row of its own" */
      it("writes nothing to the spend ledger", async () => {
        const ledger = MemoryInstantEvalProviderSpendChannel.create();
        const { service } = harness({ decisionAnswer, spend: ledger });

        const judgement = await service.classifyUnmetered({
          ...call,
          decisionModel: { ...decisionModel, meteredBy: "gateway" },
        });

        expect(judgement.verdicts).toHaveLength(1);
        expect(ledger.recorded).toEqual([]);
      });
    });

    it("logs a ledger refusal and keeps the verdict", async () => {
      const { service, lines } = harness({
        decisionAnswer,
        spend: { recordProviderUsage: async () => ({ status: "unattributed" }) },
      });

      const answer = await service.judge({ ...call, decisionModel });

      expect(answer.outcome === "judged" && answer.judgement.verdicts).toHaveLength(1);
      expect(lines.findLine("error", "own decision model usage not written")).toBeDefined();
    });
  });
});

describe("given a judge call that carries a route", () => {
  /** @scenario "A routed judgement is priced from the summed cost of every call" */
  it("prices the summed cost at the one published markup, under the router's model and rate", async () => {
    const { service, classifier, recorded, seed } = harness();
    await seed();

    const answer = await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    // One million Decisions tokens at $1 per million, at the published markup.
    expect(answer).toMatchObject({ outcome: "judged", priceUsd: INSTANT_EVAL_PRICING.markup });
    expect(classifier.classify).not.toHaveBeenCalled();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      model: "langwatch-judge",
      rateVersion: `instant_eval_judge_router@testx${INSTANT_EVAL_PRICING.markup}`,
      costNanoUsd: 1_000_000_000,
      priceNanoUsd: INSTANT_EVAL_PRICING.markup * 1_000_000_000,
      inputTokens: 1_000_000,
    });
  });

  /** @scenario "A routed call needs the hosted classifier key only when its table reaches it" */
  it("judges a routed call through the router when no hosted classifier key is set", async () => {
    const { service, recorded, seed } = harness({ hasClassifier: false });
    await seed();

    const answer = await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    expect(answer).toMatchObject({ outcome: "judged", priceUsd: INSTANT_EVAL_PRICING.markup });
    expect(recorded[0]).toMatchObject({ model: "langwatch-judge", costNanoUsd: 1_000_000_000 });
  });

  /** @scenario "A routed call needs the hosted classifier key only when its table reaches it" */
  it("still refuses a call with no route as not configured when no hosted classifier key is set", async () => {
    const { service, recorded, seed } = harness({ hasClassifier: false });
    await seed();

    const answer = await service.judge(call);

    expect(answer).toMatchObject({ outcome: "refused", code: "classifier_not_configured" });
    expect(recorded).toEqual([]);
  });

  /** @scenario "A call with no route keeps today's single classifier call" */
  it("keeps today's single classifier call and token price when no route is sent", async () => {
    const { service, classifier, recorded, seed } = harness();
    await seed();

    const answer = await service.judge(call);

    expect(classifier.classify).toHaveBeenCalledTimes(1);
    expect(answer).toMatchObject({ outcome: "judged" });
    const { judgement } = answer as Extract<typeof answer, { outcome: "judged" }>;
    expect(judgement.routing).toBeUndefined();
    expect(judgement.costNanoUsd).toBeUndefined();
    expect(recorded[0]).toMatchObject({ model: "langwatch/instant-preview", inputTokens: 500 });
  });

  /** @scenario "A call with no route keeps today's single classifier call" */
  /** @scenario "A System One call's spend row keeps the output tokens its answer reports" */
  it("prices a call with no route from its input tokens alone and keeps the output tokens the classifier reports", async () => {
    const { service, recorded, seed } = harness({
      classify: async () => ({ ...answered(500), outputTokens: 200 }),
    });
    await seed();

    const answer = await service.judge(call);

    // 500 tokens at the published $0.042 per million, at the 1.3 markup; output is never priced.
    expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0.0000273 });
    expect(recorded).toEqual([
      {
        tenantId: ORGANIZATION_ID,
        occurredAt: NOW,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "minted-1",
        model: "langwatch/instant-preview",
        rateVersion: "instant_eval@0.042x1.3",
        inputTokens: 500,
        outputTokens: 200,
        priceNanoUsd: 27_300,
        costNanoUsd: 21_000,
        holdId: "single:hold-1",
      },
    ]);
  });

  /** @scenario "A routed judgement carries the output tokens of every paid leg" */
  it("records a routed judgement's output tokens on its fact, priced from its cost alone", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    vi.spyOn(router, "classify").mockResolvedValue({
      ...answered(1000),
      outputTokens: 350,
      costNanoUsd: 5000,
    });

    await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      inputTokens: 1000,
      outputTokens: 350,
      costNanoUsd: 5000,
      priceNanoUsd: 5000 * INSTANT_EVAL_PRICING.markup,
    });
  });

  /** @scenario "A routed judgement is priced from the summed cost of every call" */
  it("records a run's routed spend from its summed cost", async () => {
    const { service, recorded } = harness();

    await service.recordSpend({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "run-1",
      inputTokens: 10,
      costNanoUsd: 500,
      routedInputTokens: 10,
      requests: 1,
      occurredAt: NOW,
    });

    expect(recorded[0]).toMatchObject({
      costNanoUsd: 500,
      priceNanoUsd: Math.round(500 * INSTANT_EVAL_PRICING.markup),
      model: "langwatch-judge",
    });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("records what a stopped routed call's paid legs spent, then rethrows the stop", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 1000,
      costNanoUsd: 5000,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValue(stop);

    const judging = service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    // The stop comes back with what the caller was charged, so a public caller can be told.
    await expect(judging).rejects.toMatchObject({
      name: "AbortError",
      inputTokens: 1000,
      costNanoUsd: 5000,
      priceUsd: (5000 * INSTANT_EVAL_PRICING.markup) / 1_000_000_000,
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      model: "langwatch-judge",
      inputTokens: 1000,
      costNanoUsd: 5000,
      priceNanoUsd: 5000 * INSTANT_EVAL_PRICING.markup,
    });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("records nothing yet for a stop whose open send may still be charged, and says so", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 0,
      costNanoUsd: 0,
      mayStillBeCharged: true,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValue(stop);

    const judging = service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    await expect(judging).rejects.toMatchObject({ name: "AbortError", mayStillBeCharged: true });
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "A stopped routed call bills its paid legs' output tokens too" */
  it("records a stopped routed call's paid output tokens beside its input tokens, at the same price", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 1000,
      outputTokens: 40,
      costNanoUsd: 5000,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValue(stop);

    const judging = service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    await expect(judging).rejects.toMatchObject({ name: "AbortError", outputTokens: 40 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      inputTokens: 1000,
      outputTokens: 40,
      costNanoUsd: 5000,
      priceNanoUsd: 5000 * INSTANT_EVAL_PRICING.markup,
    });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("bills a stop and the redelivery under the same key as two rows", async () => {
    const { service, router, recorded, repositories, seed } = harness();
    await seed();
    const requestKey = "project-1:evaluation-1:execution";
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 1000,
      costNanoUsd: 5000,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValueOnce(stop);
    const routed = { ...call, requestKey, route: { job: "llm_judge" as const, tokens: 100 } };

    await expect(service.judge(routed)).rejects.toBeInstanceOf(InstantEvalJudgeStoppedError);
    await service.judge(routed);

    expect(recorded.map((fact) => fact.requestId)).toEqual(["minted-1", "minted-2"]);
    // Both rows are kept: the stopped legs and the full redelivered call were both paid.
    const { spendNanoUsd } = await repositories.spend.getTotal({ organizationId: ORGANIZATION_ID });
    expect(spendNanoUsd).toBe(
      BigInt(5000 * INSTANT_EVAL_PRICING.markup + 1_000_000_000 * INSTANT_EVAL_PRICING.markup),
    );
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("rethrows the stop, never the write error, when a stopped call's spend cannot be written", async () => {
    const { service, router, lines, seed } = harness({
      mint: () => {
        throw new Error("the request id source is away");
      },
    });
    await seed();
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 1000,
      costNanoUsd: 5000,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValue(stop);

    const judging = service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    await expect(judging).rejects.toBe(stop);
    // The paid legs could not be billed, so the log names what they spent for a replay.
    expect(lines.findLine("error", "stopped")).toMatchObject({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      inputTokens: 1000,
      costNanoUsd: 5000,
    });
  });

  /** @scenario "A routed judgement with a cost of zero is still routed" */
  it("prices a routed call that cost nothing at zero, under the router's model and rate", async () => {
    const { service, recorded, seed } = harness({ routeUsdPerMillion: 0 });
    await seed();

    const answer = await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
    expect(recorded[0]).toMatchObject({
      model: "langwatch-judge",
      rateVersion: `instant_eval_judge_router@testx${INSTANT_EVAL_PRICING.markup}`,
      costNanoUsd: 0,
      priceNanoUsd: 0,
      inputTokens: 1_000_000,
    });
  });

  /** @scenario "A routed cost with no input tokens is still billed" */
  it("records a routed judge call whose legs billed output alone, with no input tokens", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    vi.spyOn(router, "classify").mockResolvedValue({
      verdicts: [{ questionId: QUESTION.id, probability: 0.9 }],
      inputTokens: 0,
      costNanoUsd: 5000,
      isTextTruncated: false,
    });

    const answer = await service.judge({ ...call, route: { job: "llm_judge", tokens: 100 } });

    expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0.0000065 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      model: "langwatch-judge",
      inputTokens: 0,
      costNanoUsd: 5000,
      priceNanoUsd: 6500,
    });
  });

  /** @scenario "A routed cost with no input tokens is still billed" */
  it("records a run's routed cost that came with no input tokens", async () => {
    const { service, recorded } = harness();

    await service.recordSpend({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "run-1",
      inputTokens: 0,
      costNanoUsd: 5000,
      routedInputTokens: 0,
      requests: 1,
      occurredAt: NOW,
    });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ model: "langwatch-judge", costNanoUsd: 5000 });
  });

  /** @scenario "A routed cost with no input tokens is still billed" */
  it("still records nothing for a run with neither input tokens nor a cost", async () => {
    const { service, recorded } = harness();

    await service.recordSpend({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "run-1",
      inputTokens: 0,
      costNanoUsd: 0,
      routedInputTokens: 0,
      requests: 1,
      occurredAt: NOW,
    });

    expect(recorded).toEqual([]);
  });

  /** @scenario "Routed and unrouted tokens are billed separately" */
  it("bills a mixed run's unrouted tokens at the published rate on top of its routed cost", async () => {
    const { service, recorded } = harness();

    await service.recordSpend({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "run-1",
      inputTokens: 1_500_000,
      costNanoUsd: 100_000_000,
      routedInputTokens: 500_000,
      requests: 2,
      occurredAt: NOW,
    });

    // $0.10 routed, plus one million unrouted tokens at the published $0.042 per million.
    expect(recorded[0]).toMatchObject({ costNanoUsd: 142_000_000, model: "langwatch-judge" });
  });

  /** @scenario "Routed and unrouted tokens are billed separately" */
  it("bills a routed cost that covers no input tokens, under the router's model", async () => {
    const { service, recorded } = harness();

    await service.recordSpend({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "run-1",
      inputTokens: 1_000_000,
      costNanoUsd: 5_000_000,
      routedInputTokens: 0,
      requests: 2,
      occurredAt: NOW,
    });

    // $0.005 of output-only routed cost, plus one million unrouted tokens at $0.042.
    expect(recorded[0]).toMatchObject({ costNanoUsd: 47_000_000, model: "langwatch-judge" });
  });
});

describe("given the unmetered classify the Api and the judge call share", () => {
  describe("when the call carries a route", () => {
    it("asks the router, not the classifier, and records no spend", async () => {
      const { service, classifier, recorded } = harness();

      const judgement = await service.classifyUnmetered({
        ...call,
        route: { job: "llm_judge", tokens: 100 },
      });

      expect(classifier.classify).not.toHaveBeenCalled();
      expect(judgement.costNanoUsd).toBe(1_000_000_000);
      expect(recorded).toEqual([]);
    });
  });

  describe("when the routed call carries a cost ceiling with no room", () => {
    /** @scenario "A send whose worst case passes the ceiling is not sent" */
    it("hands the ceiling to the router, which sends nothing and skips on the query cost ceiling", async () => {
      const { service, classifier } = harness();
      const held: number[] = [];

      const judgement = await service.classifyUnmetered({
        ...call,
        route: { job: "search", tokens: 100 },
        costCeiling: {
          hold: async (nanoUsd) => {
            held.push(nanoUsd);
            return false;
          },
          settle: () => {},
        },
      });

      expect(held.length).toBeGreaterThan(0);
      expect(classifier.classify).not.toHaveBeenCalled();
      expect(judgement.skippedReason).toBe("query_cost_ceiling");
      expect(judgement.costNanoUsd ?? 0).toBe(0);
    });
  });

  describe("when no classifier is configured but the call carries a route", () => {
    /** @scenario "A routed call needs the hosted classifier key only when its table reaches it" */
    it("asks the router, which answers from the backends it can reach", async () => {
      const { service } = harness({ hasClassifier: false });

      const judgement = await service.classifyUnmetered({
        ...call,
        route: { job: "llm_judge", tokens: 100 },
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.costNanoUsd).toBe(1_000_000_000);
    });
  });

  describe("when no classifier is configured", () => {
    it("is a skip, never a refusal", async () => {
      const { service } = harness({ hasClassifier: false });

      const judgement = await service.classifyUnmetered(call);

      expect(judgement.skippedReason).toBe("classifier_not_configured");
    });
  });
});

describe("given a judge call that names its spend model, as a gateway Evals call does", () => {
  const spendModel = "langwatch/evals-preview";

  /** @scenario "A call that names its spend model is recorded under it, routed or not" */
  it("records a routed judgement under that model, at the price the same call is charged without it", async () => {
    const routed = { ...call, route: { job: "llm_judge" as const, tokens: 100 } };
    const judged = async (input: InstantEvalJudgeCall) => {
      const { service, recorded, seed } = harness();
      await seed();
      await service.judge(input);
      return recorded;
    };

    const [named] = await judged({ ...routed, spendModel });
    const [unnamed] = await judged(routed);

    expect(named?.model).toBe(spendModel);
    expect(unnamed?.model).toBe("langwatch-judge");
    expect(named?.priceNanoUsd).toBe(unnamed?.priceNanoUsd);
    expect(named?.rateVersion).toBe(unnamed?.rateVersion);
  });

  /** @scenario "A call that names its spend model is recorded under it, routed or not" */
  it("records an unrouted judgement under that model, at the classifier's token price", async () => {
    const { service, recorded, seed } = harness();
    await seed();

    await service.judge({ ...call, spendModel });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      model: spendModel,
      rateVersion: "instant_eval@0.042x1.3",
      inputTokens: 500,
      priceNanoUsd: 27_300,
    });
  });

  /** @scenario "A call that names its spend model is recorded under it, routed or not" */
  it("records a stopped call's paid legs under that model", async () => {
    const { service, router, recorded, seed } = harness();
    await seed();
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 1000,
      costNanoUsd: 5000,
      cause: new DOMException("stopped", "AbortError"),
    });
    vi.spyOn(router, "classify").mockRejectedValueOnce(stop);

    const judging = service.judge({
      ...call,
      spendModel,
      route: { job: "llm_judge", tokens: 100 },
    });

    await expect(judging).rejects.toBeInstanceOf(InstantEvalJudgeStoppedError);
    expect(recorded).toEqual([expect.objectContaining({ model: spendModel, costNanoUsd: 5000 })]);
  });
});

describe("given a routed search call", () => {
  const routed = { ...call, route: { job: "search" } } as const;
  const HALF_DOLLAR = ONE_DOLLAR / 2n;

  /** @scenario "A routed call answered unrouted is not kept as a routed answer" */
  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it.each([
    ["just under", 384_615_384, true],
    ["just over", 384_615_385, false],
  ])(
    "sends the call routed %s the line by its worst case at the markup, else unrouted",
    async (_, ceiling, isRouted) => {
      const { service, seed, classifier } = harness({
        spentNanoUsd: HALF_DOLLAR,
        searchCeilingNanoUsd: ceiling,
      });
      await seed();

      const answer = await service.judge(routed);

      expect(answer.outcome).toBe("judged");
      expect(vi.mocked(classifier.classify).mock.calls.length > 0).toBe(!isRouted);
      // A dropped route is reported, so no caller keeps the classifier's answer as a routed one.
      expect("isRouteDropped" in answer).toBe(!isRouted);
    },
  );

  /** @scenario "A call that names its spend model is recorded under it, routed or not" */
  it.each([
    ["just under", 384_615_384, true],
    ["just over", 384_615_385, false],
  ])(
    "records a search call held %s the line under the caller's public model",
    async (_, ceiling, isRouted) => {
      const { service, recorded, seed } = harness({
        spentNanoUsd: HALF_DOLLAR,
        searchCeilingNanoUsd: ceiling,
      });
      await seed();

      const answer = await service.judge({ ...routed, spendModel: "langwatch/evals-preview" });

      expect(answer.outcome).toBe("judged");
      expect("isRouteDropped" in answer).toBe(!isRouted);
      expect(recorded).not.toHaveLength(0);
      expect(recorded.map((row) => row.model)).toEqual(
        recorded.map(() => "langwatch/evals-preview"),
      );
    },
  );

  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it("still refuses a free organization that has spent its dollar", async () => {
    const { service, seed } = harness({ spentNanoUsd: ONE_DOLLAR, searchCeilingNanoUsd: 1 });
    await seed();

    expect(await service.judge(routed)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_free_budget_exhausted",
    });
  });

  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it("admits a usage-billed organization whatever the worst case", async () => {
    const { service, seed } = harness({
      usageBilled: true,
      spentNanoUsd: HALF_DOLLAR,
      searchCeilingNanoUsd: 50_000_000_000,
    });
    await seed();

    expect((await service.judge(routed)).outcome).toBe("judged");
  });

  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it("leaves an unrouted call, and a call on another route, admitted as before", async () => {
    const { service, seed } = harness({ spentNanoUsd: HALF_DOLLAR, searchCeilingNanoUsd: 9e9 });
    await seed();

    expect((await service.judge(call)).outcome).toBe("judged");
    expect((await service.judge({ ...call, route: { job: "llm_judge" } })).outcome).toBe("judged");
  });
});
