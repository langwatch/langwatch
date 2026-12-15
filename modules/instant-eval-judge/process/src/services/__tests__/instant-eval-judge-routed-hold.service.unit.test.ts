/**
 * A free organization's routed single call holds its whole plan's worst case before anything is
 * sent, through the hold every judge call takes, or runs unrouted (ADR-190 decision 14).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import {
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgeSpendPricedEventData,
  InstantEvalJudgeStoppedError,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  instantEvalSkipped,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "../../__tests__/support/instant-eval-decision-model.test-fakes.ts";
import {
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import type { InstantEvalJudgeHoldRepository } from "../../repositories/instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
  instantEvalJudgeHeldPriceNanoUsdOf,
} from "../../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeSearchCallOf } from "../../rules/instant-eval-judge-search-call.rules.ts";
import { InstantEvalJudgeFactsService } from "../instant-eval-judge-facts.service.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";
import { InstantEvalJudgeService } from "../instant-eval-judge.service.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const NANO_PER_USD = 1_000_000_000;
const MARKUP = INSTANT_EVAL_PRICING.markup;
/** What a call's worst case at the markup comes to: 0.39 USD with the published 1.3. */
const WORST_CASE_NANO = 300_000_000;
const HELD_NANO = Math.ceil(WORST_CASE_NANO * MARKUP);
/** The spend already on the books: half a dollar, so one worst case fits and two do not. */
const SPENT_NANO = 500_000_000n;

const QUESTION: InstantEvalQuestion = {
  id: "verdict",
  kind: "boolean",
  instructions: "The output answers the input",
};
const call = { projectId: PROJECT_ID, text: "Input: hi\nOutput: hello", questions: [QUESTION] };
const routed = { ...call, route: SEARCH_ROUTE };
/** What the same call holds unrouted: the classifier's one send at its worst. */
const UNROUTED_HELD_NANO = instantEvalJudgeHeldPriceNanoUsdOf({
  costNanoUsd: instantEvalJudgeUnroutedWorstCaseNanoUsd(call),
  markup: MARKUP,
});

function answered({
  inputTokens = 1000,
  costNanoUsd,
}: { inputTokens?: number; costNanoUsd?: number } = {}): InstantEvalJudgement {
  return {
    verdicts: [{ questionId: QUESTION.id, probability: 0.9 }],
    inputTokens,
    isTextTruncated: false,
    ...(costNanoUsd === undefined ? {} : { costNanoUsd }),
  };
}

/** A promise a test settles by hand, so calls stay in flight while it looks at the store. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function harness({
  usageBilled,
  searchCeilingNanoUsd = WORST_CASE_NANO,
  holds,
  clock = { now: 0 },
  isSpendRowLate = false,
}: {
  usageBilled?: boolean;
  /** Null is a call the leaf names no worst case for. */
  searchCeilingNanoUsd?: number | null;
  holds?: (store: MemoryInstantEvalJudgeHoldRepository) => InstantEvalJudgeHoldRepository;
  clock?: { now: number };
  /** Leaves each priced fact unprojected until `landRows`, as a lagging spend pipeline does. */
  isSpendRowLate?: boolean;
} = {}) {
  const store = MemoryInstantEvalJudgeHoldRepository.create({
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
  });
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
    }),
    holds: holds ? holds(store) : store,
  };
  const classifier = MemoryInstantEvalClassifierChannel.create({ answer: async () => answered() });
  const classifierSpy = vi.spyOn(classifier, "classify");
  const limiter = MemoryInstantEvalRateLimiter.create();
  const routePricing = {
    version: "test",
    backends: { "decision-a": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 } },
  };
  const router = InstantEvalJudgeRouterService.create({
    table: syntheticRouteTable(),
    pricing: routePricing,
    classifier,
    hostedDecisions: ScriptedInstantEvalHostedDecisionsChannel.create({ answer: () => answered() }),
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer: () => ({ outcome: "answered", verdict: true, inputTokens: 1, outputTokens: 1 }),
    }),
    limiter,
  });
  const routerSpy = vi.spyOn(router, "classify");
  const { logger, lines } = createTestLogger();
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
  const service = InstantEvalJudgeService.create({
    decisionModels: ScriptedInstantEvalDecisionModelChannel.create({ answer: () => answered() }),
    repositories,
    classifier,
    router,
    routePricing,
    limiter,
    isCloud: true,
    routedSearchCeilingNanoUsd: () => searchCeilingNanoUsd ?? undefined,
    recordSpendPriced: async (fact) => {
      unprojected.push(fact);
      charged.push(fact.priceNanoUsd);
      if (!isSpendRowLate) await landRows();
    },
    mintRequestId: () => `minted-${++minted}`,
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
    logger,
  });
  const seed = async ({ spentNanoUsd = SPENT_NANO }: { spentNanoUsd?: bigint } = {}) => {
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
    router: routerSpy,
    classifier: classifierSpy,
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
function overriding(
  store: MemoryInstantEvalJudgeHoldRepository,
  replaced: Partial<InstantEvalJudgeHoldRepository>,
): InstantEvalJudgeHoldRepository {
  return {
    reserve: (input) => store.reserve(input),
    release: (input) => store.release(input),
    getPosted: (input) => store.getPosted(input),
    post: (input) => store.post(input),
    ...replaced,
  };
}

/** One routed call over a real router and the leaf's own ceiling, with the most it ever held. */
async function judgeThroughRouter({
  probability,
  inputTokens,
  outputTokens,
}: {
  probability: number;
  inputTokens: number;
  outputTokens: number;
}) {
  const price = { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 };
  const pricing = {
    version: "test",
    backends: { "decision-a": price, "decision-b": price, "llm-a": price, "llm-b": price },
  };
  const table = syntheticRouteTable();
  const input = { text: "x ".repeat(400), questions: [yesNo(QUESTION.id, "is the user upset")] };
  const search = instantEvalJudgeSearchCallOf({ table, pricing, isCloud: true, ...input });
  if (search.outcome !== "routed") throw new Error("the table is expected to route");
  const { service, router, store, seed, charged } = harness({
    searchCeilingNanoUsd: search.ceilingNanoUsd,
  });
  const real = InstantEvalJudgeRouterService.create({
    table,
    pricing,
    classifier: undefined,
    hostedDecisions: ScriptedInstantEvalHostedDecisionsChannel.create({
      answer: () => ({
        verdicts: [{ questionId: QUESTION.id, probability }],
        inputTokens,
        isTextTruncated: false,
      }),
    }),
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer: () => ({ outcome: "answered", verdict: true, inputTokens, outputTokens }),
    }),
    limiter: MemoryInstantEvalRateLimiter.create(),
  });
  router.mockImplementation((request) => real.classify(request));
  const reserve = vi.spyOn(store, "reserve");
  await seed();
  const judged = await service.judge({ projectId: PROJECT_ID, ...input, route: SEARCH_ROUTE });
  return {
    judged,
    // What was held before anything was sent: the settle at the end reserves the charge itself.
    heldAtMost: Math.max(
      ...reserve.mock.calls.map(([{ nanoUsd, isHeldOnly }]) => (isHeldOnly ? 0 : nanoUsd)),
    ),
    charged: charged.reduce((total, nanoUsd) => total + nanoUsd, 0),
    routerCalls: router.mock.calls.length,
  };
}

describe("given a free organization with room for one routed call's worst case", () => {
  describe("when several routed calls arrive together", () => {
    /** @scenario "Concurrent routed calls of a free organization share the dollar" */
    it("sends exactly one routed, answers the rest unrouted and refuses none", async () => {
      const { service, router, classifier, held, seed } = harness();
      await seed();
      const inFlight = gate();
      router.mockImplementation(async () => {
        await inFlight.opened;
        return answered({ costNanoUsd: 1000 });
      });

      const answers = Promise.all(Array.from({ length: 5 }, () => service.judge(routed)));
      await vi.waitFor(() => expect(classifier.mock.calls.length).toBe(4));
      expect(router).toHaveBeenCalledTimes(1);
      // The four unrouted charges landed and dropped their holds: the routed worst case is left.
      await vi.waitFor(async () => expect(await held()).toBe(HELD_NANO));
      inFlight.open();
      const settled = await answers;

      expect(settled.map(({ outcome }) => outcome)).toEqual(Array(5).fill("judged"));
      expect(settled.filter((answer) => "isRouteDropped" in answer)).toHaveLength(4);
      expect(router).toHaveBeenCalledTimes(1);
      expect(classifier).toHaveBeenCalledTimes(4);
    });

    /** @scenario "Concurrent routed calls of a free organization share the dollar" */
    it("holds whatever the dollar leaves, so every call that fits is routed together", async () => {
      const { service, router, classifier, seed } = harness({
        searchCeilingNanoUsd: 100_000_000,
      });
      await seed({ spentNanoUsd: 500_000_000n });
      const inFlight = gate();
      router.mockImplementation(async () => {
        await inFlight.opened;
        return answered();
      });

      const answers = Promise.all(Array.from({ length: 6 }, () => service.judge(routed)));
      // 0.5 USD left holds three calls of 0.13 USD (0.39), and the other three fall back.
      await vi.waitFor(() => expect(classifier.mock.calls.length).toBe(3));
      inFlight.open();
      await answers;

      expect(router).toHaveBeenCalledTimes(3);
    });
  });

  describe("when a run holds part of the dollar", () => {
    /** @scenario "A routed single call counts the holds the runs and queries took" */
    it("counts that hold, so a call that no longer fits is answered unrouted", async () => {
      const { service, router, classifier, store, seed } = harness();
      await seed();
      await store.reserve({
        organizationId: ORGANIZATION_ID,
        holdId: "run_a",
        nanoUsd: 200_000_000,
        limitNanoUsd: 500_000_000,
        ttlMs: 60_000,
      });

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
      expect(router).not.toHaveBeenCalled();
      expect(classifier).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a routed call is answered", () => {
    /** @scenario "A routed single call settles its hold to the real charge" */
    it("lowers the hold to the real charge, which stands until its spend row lands", async () => {
      const { service, router, held, seed, landRows } = harness({ isSpendRowLate: true });
      await seed();
      router.mockResolvedValue(answered({ inputTokens: 40, costNanoUsd: 5000 }));

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged" });
      expect(await held()).toBe(5000 * MARKUP);
      await landRows();
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call settles its hold to the real charge" */
    it("fits a following routed call once the first has settled to its small charge", async () => {
      const { service, router, seed } = harness();
      await seed();
      router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

      await service.judge(routed);
      const second = await service.judge(routed);

      expect(router).toHaveBeenCalledTimes(2);
      expect(second).not.toHaveProperty("isRouteDropped");
    });
  });

  describe("when the routed call does not end in a charge", () => {
    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when the send throws", async () => {
      const { service, router, held, seed } = harness();
      await seed();
      router.mockRejectedValue(new Error("backend down"));

      await expect(service.judge(routed)).rejects.toThrow("backend down");

      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when the caller aborts before any leg was paid", async () => {
      const { service, router, held, seed } = harness();
      await seed();
      router.mockRejectedValue(new DOMException("stopped", "AbortError"));

      await expect(service.judge(routed)).rejects.toMatchObject({ name: "AbortError" });

      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when the call is skipped and billed nothing", async () => {
      const { service, router, held, seed } = harness();
      await seed();
      router.mockResolvedValue(instantEvalSkipped("classifier_not_configured"));

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0 });
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call settles its hold to the real charge" */
    it("settles a stop after paid legs to what those legs were charged", async () => {
      const { service, router, held, seed } = harness({ isSpendRowLate: true });
      await seed();
      router.mockRejectedValue(
        new InstantEvalJudgeStoppedError({
          inputTokens: 1000,
          costNanoUsd: 5000,
          cause: new DOMException("stopped", "AbortError"),
        }),
      );

      await expect(service.judge(routed)).rejects.toMatchObject({ costNanoUsd: 5000 });

      expect(await held()).toBe(5000 * MARKUP);
    });
  });

  describe("when the plan runs through the real router, at every price it can reach", () => {
    /** @scenario "A routed single call's hold is never below its charge" */
    it.each([
      ["the primary answers surely", 0.02, 100, 100],
      ["the escalation is asked", 0.5, 100, 100],
      ["each send bills its worst case", 0.5, 1_500, 8_000],
    ])("holds at least the charge when %s", async (_, probability, inputTokens, outputTokens) => {
      const { judged, heldAtMost, charged, routerCalls } = await judgeThroughRouter({
        probability,
        inputTokens,
        outputTokens,
      });

      expect(judged).toMatchObject({ outcome: "judged" });
      expect(judged).not.toHaveProperty("isRouteDropped");
      expect(routerCalls).toBe(1);
      expect(charged).toBeGreaterThan(0);
      expect(heldAtMost).toBeGreaterThanOrEqual(charged);
    });
  });

  describe("when the process dies with the call in the air", () => {
    /** @scenario "A routed single call's hold lapses when its process dies" */
    it("lets the hold lapse by itself, and a later routed call fits again", async () => {
      const { service, router, held, seed, clock } = harness();
      await seed();
      router.mockImplementation(() => new Promise(() => {}));
      void service.judge(routed);
      await vi.waitFor(async () => expect(await held()).toBe(HELD_NANO));

      clock.now = INSTANT_EVAL_JUDGE_HOLD_TTL_MS - 1;
      expect(await held()).toBe(HELD_NANO);
      clock.now = INSTANT_EVAL_JUDGE_HOLD_TTL_MS;
      expect(await held()).toBe(0);
      router.mockResolvedValue(answered({ costNanoUsd: 5000 }));
      const later = await service.judge(routed);

      expect(later).not.toHaveProperty("isRouteDropped");
    });
  });
});

describe("given a call the whole plan is not held for", () => {
  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it("takes no hold for an organization the meter bills, and sends the call routed", async () => {
    const { service, router, store, seed } = harness({ usageBilled: true });
    const reserve = vi.spyOn(store, "reserve");
    await seed();
    router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

    const answer = await service.judge(routed);

    expect(answer).not.toHaveProperty("isRouteDropped");
    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it("holds the classifier's worst case alone when no route is sent, as with the flag off", async () => {
    const { service, router, store, seed } = harness();
    const reserve = vi.spyOn(store, "reserve");
    await seed();

    const answer = await service.judge(call);

    expect(answer).not.toHaveProperty("isRouteDropped");
    expect(router).not.toHaveBeenCalled();
    expect(reserve.mock.calls[0]?.[0].nanoUsd).toBe(UNROUTED_HELD_NANO);
  });

  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it.each([
    ["the route is another job's", { ...call, route: { job: "llm_judge" } } as const, {}],
    ["the leaf names no worst case", routed, { searchCeilingNanoUsd: null }],
  ])("leaves each send to hold itself when %s", async (_, input, options) => {
    const { service, router, store, seed } = harness(options);
    const reserve = vi.spyOn(store, "reserve");
    await seed();
    router.mockResolvedValue(instantEvalSkipped("classifier_failed"));

    await service.judge(input);

    expect(router.mock.calls[0]?.[0].costCeiling).toBeDefined();
    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("holds the unrouted worst case for the call a routed one falls back to", async () => {
    const { service, held, classifier, seed } = harness({ searchCeilingNanoUsd: 900_000_000 });
    await seed();
    const heldWhileOut: number[] = [];
    classifier.mockImplementation(async () => {
      heldWhileOut.push(await held());
      return answered();
    });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(heldWhileOut).toEqual([UNROUTED_HELD_NANO]);
  });

  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("keeps the fallback's own skip instead of calling the budget spent", async () => {
    const { service, held, classifier, seed } = harness({ searchCeilingNanoUsd: 900_000_000 });
    await seed();
    classifier.mockResolvedValue(instantEvalSkipped("classifier_rate_limited"));

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0, isRouteDropped: true });
    expect(await held()).toBe(0);
  });

  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("refuses, sending nothing, when not even the unrouted worst case fits", async () => {
    const { service, router, classifier, held, seed } = harness();
    await seed({ spentNanoUsd: BigInt(NANO_PER_USD - UNROUTED_HELD_NANO + 1) });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({
      outcome: "refused",
      code: "instant_eval_free_budget_exhausted",
    });
    expect(router).not.toHaveBeenCalled();
    expect(classifier).not.toHaveBeenCalled();
    expect(await held()).toBe(0);
  });

  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it("takes no hold, and refuses as before, when the dollar is already spent", async () => {
    const { service, store, seed } = harness();
    const reserve = vi.spyOn(store, "reserve");
    await seed({ spentNanoUsd: BigInt(NANO_PER_USD) });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({
      outcome: "refused",
      code: "instant_eval_free_budget_exhausted",
    });
    expect(reserve).not.toHaveBeenCalled();
  });
});

describe("given the hold store itself fails", () => {
  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("fails the routed call before any send, routed or not, and charges nothing", async () => {
    const { service, router, classifier, seed, charged } = harness({
      holds: (store) => overriding(store, { reserve: () => Promise.reject(new Error("down")) }),
    });
    await seed();

    await expect(service.judge(routed)).rejects.toThrow("could not hold the free budget");

    expect(router).not.toHaveBeenCalled();
    expect(classifier).not.toHaveBeenCalled();
    expect(charged).toEqual([]);
  });

  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("keeps the paid verdict when the hold cannot be settled afterwards", async () => {
    const { service, router, seed, lines } = harness({
      holds: (store) =>
        overriding(store, {
          reserve: (input) =>
            input.nanoUsd === HELD_NANO ? store.reserve(input) : Promise.reject(new Error("down")),
        }),
    });
    await seed();
    router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged" });
    expect(lines.findLine("warn", "hold")).toBeDefined();
  });

  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("still throws the send's own error, not the store's, when both fail", async () => {
    const { service, router, seed } = harness({
      holds: (store) => overriding(store, { release: () => Promise.reject(new Error("down")) }),
    });
    await seed();
    router.mockRejectedValue(new Error("backend down"));

    await expect(service.judge(routed)).rejects.toThrow("backend down");
  });
});
