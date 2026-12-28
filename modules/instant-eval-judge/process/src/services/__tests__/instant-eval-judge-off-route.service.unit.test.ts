/**
 * A call the hosted classifier alone answers: no route reaches it, and the ceiling a caller sent
 * with a route still caps the one send.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import {
  instantEvalCostUsd,
  instantEvalSkipped,
  NANO_USD_PER_USD,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  answered,
  call,
  routed,
  routedHoldHarness,
  UNROUTED_HELD_NANO,
} from "../../__tests__/support/instant-eval-judge-routed-hold.test-fakes.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../../rules/instant-eval-judge-route-cost.rules.ts";

const CLASSIFIER_WORST_CASE = instantEvalJudgeUnroutedWorstCaseNanoUsd(call);
/** What the scripted classifier's 1,000 input tokens cost, before the markup. */
const CLASSIFIER_COST = Math.ceil(instantEvalCostUsd({ inputTokens: 1_000 }) * NANO_USD_PER_USD);

describe("given an organization kept on the hosted classifier where calls take a default route", () => {
  const kept = { isKeptOnClassifier: true, isDefaultRouted: true };

  /** @scenario "The install's default route never reaches another model" */
  it.each([
    { name: "a call with no route", input: call },
    { name: "a routed call", input: routed },
  ])("asks the classifier alone for $name, metered or not", async ({ input }) => {
    const { service, classifier, decisions, llm, seed } = routedHoldHarness(kept);
    await seed();

    expect(await service.judge(input)).toMatchObject({ outcome: "judged" });
    expect((await service.classifyUnmetered(input)).verdicts).toHaveLength(1);

    expect(classifier).toHaveBeenCalledTimes(2);
    expect(decisions).not.toHaveBeenCalled();
    expect(llm).not.toHaveBeenCalled();
  });
});

describe("given a metered routed call with a cost ceiling that loses its route", () => {
  const ceiling = ({ hasRoom = true } = {}) => ({
    hold: vi.fn(async (_nanoUsd: number) => hasRoom),
    settle: vi.fn(),
  });
  const reasons = [
    { name: "its organization is kept on the classifier", options: { isKeptOnClassifier: true } },
    { name: "its plan does not fit the dollar", options: { searchCeilingNanoUsd: 900_000_000 } },
  ];

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it.each(reasons)("holds the classifier's send once on each when $name", async ({ options }) => {
    const { service, classifier, held, seed } = routedHoldHarness(options);
    await seed();
    const costCeiling = ceiling();
    const heldWhileOut: number[] = [];
    classifier.mockImplementation(async ({ questions }) => {
      heldWhileOut.push(await held());
      return {
        verdicts: questions.map(({ id }) => ({ questionId: id, probability: 0.98 })),
        inputTokens: 1_000,
        isTextTruncated: false,
      };
    });

    const answer = await service.judge({ ...routed, costCeiling });

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(costCeiling.hold.mock.calls.map(([nanoUsd]) => nanoUsd)).toEqual([
      CLASSIFIER_WORST_CASE,
    ]);
    expect(costCeiling.settle).toHaveBeenCalledExactlyOnceWith({
      heldNanoUsd: CLASSIFIER_WORST_CASE,
      costNanoUsd: CLASSIFIER_COST,
    });
    // The free dollar holds that one send once, not once more for the ceiling.
    expect(heldWhileOut).toEqual([UNROUTED_HELD_NANO]);
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it.each([
    {
      name: "whole when an answer reports no usage",
      answer: answered({ inputTokens: 0 }),
      isUsageLost: true,
      costNanoUsd: CLASSIFIER_WORST_CASE,
    },
    {
      name: "whole when an answer was lost and the call is skipped",
      answer: instantEvalSkipped("classifier_failed"),
      isUsageLost: true,
      costNanoUsd: CLASSIFIER_WORST_CASE,
    },
    {
      name: "whole when an answer was lost and the call throws",
      answer: undefined,
      isUsageLost: true,
      costNanoUsd: CLASSIFIER_WORST_CASE,
    },
    {
      name: "at nothing when the send is refused",
      answer: instantEvalSkipped("classifier_rate_limited"),
      isUsageLost: false,
      costNanoUsd: 0,
    },
  ])("settles the hold $name", async ({ answer, isUsageLost, costNanoUsd }) => {
    const { service, classifier, seed } = routedHoldHarness({ isKeptOnClassifier: true });
    await seed();
    classifier.mockImplementation(async ({ onUsageUnread }) => {
      if (isUsageLost) onUsageUnread?.();
      if (!answer) throw new Error("the answer was cut off");
      return answer;
    });
    const costCeiling = ceiling();

    await service.classifyUnmetered({ ...routed, costCeiling }).catch(() => undefined);

    expect(costCeiling.settle).toHaveBeenCalledExactlyOnceWith({
      heldNanoUsd: CLASSIFIER_WORST_CASE,
      costNanoUsd,
    });
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it.each(reasons)("sends and charges nothing with no room when $name", async ({ options }) => {
    const { service, classifier, held, charged, seed } = routedHoldHarness(options);
    await seed();

    const answer = await service.judge({ ...routed, costCeiling: ceiling({ hasRoom: false }) });

    expect(answer).toMatchObject({
      outcome: "judged",
      priceUsd: 0,
      judgement: { skippedReason: "query_cost_ceiling" },
    });
    expect(classifier).not.toHaveBeenCalled();
    expect(charged).toEqual([]);
    expect(await held()).toBe(0);
  });
});
