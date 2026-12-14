/**
 * A free organization's routed single call holds its worst case in the shared hold store before
 * anything is sent, and settles or releases it after (ADR-190 decision 14).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import {
  INSTANT_EVAL_PRICING,
  InstantEvalJudgeStoppedError,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  instantEvalSkipped,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "../../__tests__/support/instant-eval-decision-model.test-fakes.ts";
import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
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
  INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
} from "../../rules/instant-eval-judge-hold.rules.ts";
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
const routed = { ...call, route: { job: "search" } } as const;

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
}: {
  usageBilled?: boolean;
  /** Null is a call the leaf names no worst case for. */
  searchCeilingNanoUsd?: number | null;
  holds?: (store: MemoryInstantEvalJudgeHoldRepository) => InstantEvalJudgeHoldRepository;
  clock?: { now: number };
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
      await repositories.spend.create({
        organizationId: fact.organizationId,
        requestId: fact.requestId,
        spendNanoUsd: BigInt(fact.priceNanoUsd),
        occurredAtMs: fact.occurredAt,
      });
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
  return { service, router: routerSpy, classifier: classifierSpy, store, held, seed, lines, clock };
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
      // While the one routed call is in the air, its worst case is held and nothing else.
      expect(router).toHaveBeenCalledTimes(1);
      expect(await held()).toBe(HELD_NANO);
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
    it("settles the hold down to the real charge, which the next check counts", async () => {
      const { service, router, held, seed } = harness();
      await seed();
      router.mockResolvedValue(answered({ inputTokens: 40, costNanoUsd: 5000 }));

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged" });
      expect(await held()).toBe(5000 * MARKUP);
    });

    /** @scenario "A routed single call settles its hold to the real charge" */
    it("lets the settled hold lapse once the spend row has had its time to land", async () => {
      const { service, router, held, seed, clock } = harness();
      await seed();
      router.mockResolvedValue(answered({ costNanoUsd: 5000 }));
      await service.judge(routed);

      clock.now = INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS - 1;
      expect(await held()).toBe(5000 * MARKUP);
      clock.now = INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS;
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
      const { service, router, held, seed } = harness();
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

  describe("when the hold is taken and settled", () => {
    /** @scenario "A routed single call's hold lapses when its process dies" */
    it("lives three minutes in the air, which outlasts the door's 75 s stop, and five once settled", async () => {
      const { service, router, store, seed } = harness();
      const reserve = vi.spyOn(store, "reserve");
      await seed();
      router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

      await service.judge(routed);

      expect(reserve.mock.calls.map(([{ ttlMs }]) => ttlMs)).toEqual([180_000, 300_000]);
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

describe("given a call that takes no hold", () => {
  /** @scenario "A call that is not routed, or is not a free organization's, takes no hold" */
  it("takes none for an organization the meter bills, and sends the call routed", async () => {
    const { service, router, store, seed } = harness({ usageBilled: true });
    const reserve = vi.spyOn(store, "reserve");
    await seed();
    router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

    const answer = await service.judge(routed);

    expect(answer).not.toHaveProperty("isRouteDropped");
    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "A call that is not routed, or is not a free organization's, takes no hold" */
  it.each([
    ["no route is sent, as with the flag off", call],
    ["the route is another job's", { ...call, route: { job: "llm_judge" } } as const],
  ])("takes none when %s, and does not read the store at all", async (_, input) => {
    const { service, store, seed } = harness();
    const reserve = vi.spyOn(store, "reserve");
    const release = vi.spyOn(store, "release");
    const held = vi.spyOn(store, "heldNanoUsd");
    await seed();

    await service.judge(input);

    expect(reserve).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(held).not.toHaveBeenCalled();
  });

  /** @scenario "A call that is not routed, or is not a free organization's, takes no hold" */
  it("takes none when the leaf names no worst case for the call", async () => {
    const { service, store, seed } = harness({ searchCeilingNanoUsd: null });
    const reserve = vi.spyOn(store, "reserve");
    await seed();

    await service.judge(routed);

    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "A call that is not routed, or is not a free organization's, takes no hold" */
  it("takes none for the unrouted call a routed one falls back to", async () => {
    const { service, store, seed } = harness({ searchCeilingNanoUsd: 900_000_000 });
    const reserve = vi.spyOn(store, "reserve");
    await seed();

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ isRouteDropped: true });
    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "A call that is not routed, or is not a free organization's, takes no hold" */
  it("takes none, and refuses as before, when the dollar is already spent", async () => {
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
  const failing = (store: MemoryInstantEvalJudgeHoldRepository, on: "reserve" | "release") => ({
    reserve: (input: Parameters<typeof store.reserve>[0]) =>
      on === "reserve" ? Promise.reject(new Error("redis down")) : store.reserve(input),
    release: (input: Parameters<typeof store.release>[0]) =>
      on === "release" ? Promise.reject(new Error("redis down")) : store.release(input),
  });

  /** @scenario "A hold store that fails never refuses a call" */
  it("runs the call unrouted, never refused, and says so in the log", async () => {
    const { service, router, classifier, seed, lines } = harness({
      holds: (store) => failing(store, "reserve"),
    });
    await seed();

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(router).not.toHaveBeenCalled();
    expect(classifier).toHaveBeenCalledTimes(1);
    expect(lines.findLine("warn", "hold")).toBeDefined();
  });

  /** @scenario "A hold store that fails never refuses a call" */
  it("keeps the paid verdict when the hold cannot be settled or released afterwards", async () => {
    const { service, router, seed, lines } = harness({
      holds: (store) => ({
        reserve: (input) =>
          input.nanoUsd === HELD_NANO
            ? store.reserve(input)
            : Promise.reject(new Error("redis down")),
        release: () => Promise.reject(new Error("redis down")),
      }),
    });
    await seed();
    router.mockResolvedValue(answered({ costNanoUsd: 5000 }));

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged" });
    expect(lines.findLine("warn", "hold")).toBeDefined();
  });

  /** @scenario "A hold store that fails never refuses a call" */
  it("still throws the send's own error, not the store's, when both fail", async () => {
    const { service, router, seed } = harness({ holds: (store) => failing(store, "release") });
    await seed();
    router.mockRejectedValue(new Error("backend down"));

    await expect(service.judge(routed)).rejects.toThrow("backend down");
  });
});
