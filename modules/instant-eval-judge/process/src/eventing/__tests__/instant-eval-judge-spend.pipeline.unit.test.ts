/**
 * @vitest-environment node
 * The judge's priced fact and the spend row its subscriber writes from it (ADR-174 decision 13):
 * one row per request, never rewritten.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { InstantEvalJudgeSpendPricedEventData } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { publicInstantEvalJudgeRouter } from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import { MemoryInstantEvalDecisionModelChannel } from "../../channels/memory/memory.instant-eval-decision-model.channel.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS } from "../../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeSpendPricedOf } from "../../rules/instant-eval-judge-spend.rules.ts";
import { InstantEvalJudgeFactsService } from "../../services/instant-eval-judge-facts.service.ts";
import type { InstantEvalJudgeSpendOutbox } from "../../services/instant-eval-judge-spend-append.service.ts";
import { InstantEvalJudgeService } from "../../services/instant-eval-judge.service.ts";
import { RecordInstantEvalJudgeSpendPricedCommand } from "../instant-eval-judge-spend.commands.ts";
import { buildInstantEvalJudgeSpendPipeline } from "../instant-eval-judge-spend.pipeline.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const NOW = 1_760_000_000_000;

function harness() {
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
    }),
  };
  const facts = InstantEvalJudgeFactsService.create({ repositories });
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const judge = createApiFixture<Pick<InstantEvalJudgeService, "recordKeptSpend">>();
  const registered = eventing.register(
    buildInstantEvalJudgeSpendPipeline({ facts, judge, pruneRecorded: async () => void 0 }),
  );
  const append = (fact: InstantEvalJudgeSpendPricedEventData) =>
    registered.commands.recordSpendPriced.send(fact);
  return { repositories, facts, append };
}

const total = (facts: InstantEvalJudgeFactsService) =>
  facts.getSpendTotal({ organizationId: ORGANIZATION_ID });

describe("given the judge's spend pipeline", () => {
  describe("when a judge call that classified five hundred input tokens finishes", () => {
    /** @scenario "A judge call records one spend row priced for the customer" */
    it("records one spend row with the customer price, and answers that price", async () => {
      const { repositories, facts, append } = harness();
      const classifier = {
        classify: async () => ({
          verdicts: [{ questionId: "verdict", probability: 0.8 }],
          inputTokens: 500,
          isTextTruncated: false,
        }),
      };
      const limiter = MemoryInstantEvalRateLimiter.create();
      const judge = InstantEvalJudgeService.create({
        isScenarioJudgeConfigured: () => true,
        flags: MemoryInstantEvalHostedSwitchesChannel.create(),
        decisionModels: MemoryInstantEvalDecisionModelChannel.create(),
        repositories,
        limiter,
        classifier,
        ...publicInstantEvalJudgeRouter({ classifier, limiter }),
        isCloud: true,
        recordSpendPriced: append,
        spendOutbox: createApiFixture<InstantEvalJudgeSpendOutbox>(),
        mintRequestId: () => "request-1",
        now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
      });

      const answer = await judge.judge({
        projectId: PROJECT_ID,
        text: "Output: hello",
        questions: [{ id: "verdict", kind: "boolean", instructions: "It greets" }],
      });

      const { priceUsd, fact } = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-1",
        inputTokens: 500,
        occurredAt: NOW,
      });
      expect(answer).toMatchObject({ outcome: "judged", priceUsd });
      await vi.waitFor(async () =>
        expect((await total(facts)).spendNanoUsd).toBe(BigInt(fact.priceNanoUsd)),
      );
    });
  });

  describe("when a routed call billed output alone, with no input tokens", () => {
    /** @scenario "A routed cost with no input tokens is still billed" */
    it("accepts the fact through the real command and writes its spend row", async () => {
      const { facts, append } = harness();
      const fact: InstantEvalJudgeSpendPricedEventData = {
        tenantId: ORGANIZATION_ID,
        occurredAt: NOW,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-output-only",
        model: "langwatch-judge",
        rateVersion: "instant_eval_judge_router@testx1.3",
        inputTokens: 0,
        costNanoUsd: 5_000,
        priceNanoUsd: 6_500,
      };

      await append(fact);
      await vi.waitFor(async () => expect((await total(facts)).spendNanoUsd).toBe(6_500n));
    });
  });

  describe("when Instant Evals asks for the spend total once a row has landed", () => {
    /** @scenario "The judge answers its spend total to the runs' free budget" */
    it("counts the row, in a number of nano USD", async () => {
      const { facts, append } = harness();
      const { fact } = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-total",
        inputTokens: 500,
        occurredAt: NOW,
      });

      await append(fact);
      await vi.waitFor(async () => expect((await total(facts)).spendNanoUsd).toBeGreaterThan(0n));

      await expect(
        facts.getSpendTotalNanoUsd({ organizationId: ORGANIZATION_ID }),
      ).resolves.toEqual({ spendNanoUsd: fact.priceNanoUsd });
    });
  });

  describe("when one request is priced twice", () => {
    it("keeps one row for it", async () => {
      const { facts, append } = harness();
      const { fact } = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-1",
        inputTokens: 500,
        occurredAt: NOW,
      });

      await append(fact);
      await append({ ...fact, occurredAt: NOW + 1 });
      await vi.waitFor(async () => expect((await total(facts)).spendNanoUsd).toBeGreaterThan(0n));

      expect((await total(facts)).spendNanoUsd).toBe(BigInt(fact.priceNanoUsd));
    });
  });

  describe("when a paid LangWatch models API call is priced", () => {
    /** @scenario "A model call's spend is written to the ledger as a LangWatch models call" */
    it("writes no row to the judge's own free allowance total", async () => {
      const { facts, append } = harness();
      const { fact } = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-model-call",
        inputTokens: 500,
        occurredAt: NOW,
      });
      const inPlatform = instantEvalJudgeSpendPricedOf({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestId: "request-in-platform",
        inputTokens: 500,
        occurredAt: NOW,
      }).fact;

      await append({ ...fact, billedAs: "model_call" });
      await append(inPlatform);
      await vi.waitFor(async () => expect((await total(facts)).spendNanoUsd).toBeGreaterThan(0n));

      expect((await total(facts)).spendNanoUsd).toBe(BigInt(inPlatform.priceNanoUsd));
    });
  });

  describe("when the hold store never answers as a spend row lands", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("keeps the row, logs the hold left to lapse, and does not stall the subscriber", async () => {
      vi.useFakeTimers();
      try {
        const repositories = MemoryInstantEvalJudgeRepositories.create();
        repositories.holds.post = () => new Promise<void>(() => undefined);
        const error = vi.fn();
        const facts = InstantEvalJudgeFactsService.create({ repositories, logger: { error } });

        const recorded = facts.recordSpend({
          organizationId: ORGANIZATION_ID,
          requestId: "request-1",
          spendNanoUsd: 40n,
          occurredAtMs: NOW,
          holdId: "single:hold-1",
        });
        await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS);

        expect(await recorded).toEqual({ outcome: "recorded" });
        expect((await total(facts)).spendNanoUsd).toBe(40n);
        expect(error).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("the priced fact", () => {
  it("is recorded on the organization's aggregate, keyed by its request", () => {
    const { fact } = instantEvalJudgeSpendPricedOf({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "request-1",
      inputTokens: 500,
      occurredAt: NOW,
    });
    const [event] = new RecordInstantEvalJudgeSpendPricedCommand().handle({
      tenantId: ORGANIZATION_ID,
      aggregateId: ORGANIZATION_ID,
      type: "lw.instant_eval_judge.record_spend_priced",
      data: fact,
    } as Parameters<RecordInstantEvalJudgeSpendPricedCommand["handle"]>[0]);

    expect(event).toMatchObject({
      aggregateId: ORGANIZATION_ID,
      type: "lw.instant_eval_judge.spend_priced",
      idempotencyKey: "organization-1:spend-priced:request-1",
      data: { requestId: "request-1", priceNanoUsd: fact.priceNanoUsd },
    });
  });
});
