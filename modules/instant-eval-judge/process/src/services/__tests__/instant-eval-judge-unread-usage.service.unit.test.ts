/**
 * A provider call given up on once it went out: it keeps its whole hold on the ceiling, its late
 * tokens are told once, and what it cost is never called free. Scripted channels, no network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  type InstantEvalJudgeCostCeiling,
  type InstantEvalJudgement,
  type InstantEvalJudgeRoutePricing,
  InstantEvalJudgeStoppedError,
  instantEvalSkipped,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  hangUntilAborted,
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import type { InstantEvalClassifierChannel } from "../../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelAnswer } from "../../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalLlmJudgeAnswer } from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const Q = yesNo("q", "is the user upset");
const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 },
    "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "llm-a": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
    "llm-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
  },
};
/** 1,000 input tokens at decision-a's 0.1 per million. */
const DECISION_COST_NANO_USD = 100_000;
const NEVER_REPORTED =
  "Instant Evals decision send given up on never reported its usage; any charge is unbilled";

/** A ceiling with room for everything that keeps each hold and how it settled. */
class OpenCeiling implements InstantEvalJudgeCostCeiling {
  readonly holds: number[] = [];
  readonly settled: { heldNanoUsd: number; costNanoUsd: number }[] = [];

  async hold(nanoUsd: number): Promise<boolean> {
    this.holds.push(nanoUsd);
    return true;
  }

  settle(input: { heldNanoUsd: number; costNanoUsd: number }): void {
    this.settled.push(input);
  }
}

/** A promise settled by hand, for an answer that lands after its caller left. */
function later<T>() {
  let land: (answer: T) => void = () => undefined;
  const answer = new Promise<T>((resolve) => (land = resolve));
  return { answer, land };
}

const decided = (probability: number): InstantEvalJudgement => ({
  verdicts: [{ questionId: Q.id, probability }],
  inputTokens: 1_000,
  isTextTruncated: false,
});

/** A route answered by the hosted classifier, which reports how each send went. */
function routedToClassifier(classify: InstantEvalClassifierChannel["classify"]) {
  const ceiling = new OpenCeiling();
  const router = InstantEvalJudgeRouterService.create({
    table: syntheticRouteTable({ search: { instant: { primary: "decision-b" } } }),
    pricing: PRICING,
    classifier: { classify },
    hostedDecisions: undefined,
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({ answer: () => hangUntilAborted() }),
    limiter: MemoryInstantEvalRateLimiter.create(),
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const judge = () =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions: [Q],
      route: { job: "search", mode: "instant", tokens: 500 },
      costCeiling: ceiling,
    });
  return { judge, ceiling };
}

function routed({
  decide,
  llm = () => ({ outcome: "answered", verdict: true, inputTokens: 2_000, outputTokens: 100 }),
}: {
  decide: (
    signal?: AbortSignal,
  ) => InstantEvalDecisionModelAnswer | Promise<InstantEvalDecisionModelAnswer>;
  llm?: (signal?: AbortSignal) => InstantEvalLlmJudgeAnswer | Promise<InstantEvalLlmJudgeAnswer>;
}) {
  const logger = { error: vi.fn(), warn: vi.fn() };
  const ceiling = new OpenCeiling();
  const onLateSpend = vi.fn();
  const router = InstantEvalJudgeRouterService.create({
    table: syntheticRouteTable({
      backends: {
        "decision-a": { kind: "decisions", model: "decision-model-a", timeoutMs: 30 },
      },
    }),
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions: ScriptedInstantEvalHostedDecisionsChannel.create({
      answer: (_request, signal) => decide(signal),
    }),
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer: (_request, signal) => llm(signal),
    }),
    limiter: MemoryInstantEvalRateLimiter.create(),
    logger,
  });
  const classify = ({
    signal,
    isLateBilled = true,
  }: { signal?: AbortSignal; isLateBilled?: boolean } = {}) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions: [Q],
      route: { job: "search", tokens: 500 },
      costCeiling: ceiling,
      ...(isLateBilled ? { onLateSpend } : {}),
      ...(signal ? { signal } : {}),
    });
  return { classify, ceiling, onLateSpend, logger };
}

describe("given a Decisions send that runs out of its time", () => {
  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it("keeps the whole hold, then tells the late tokens once at the backend's price", async () => {
    const { answer, land } = later<InstantEvalDecisionModelAnswer>();
    const { classify, ceiling, onLateSpend } = routed({ decide: () => answer });

    const judgement = await classify();

    expect(ceiling.settled[0]).toEqual({
      heldNanoUsd: ceiling.holds[0],
      costNanoUsd: ceiling.holds[0],
    });
    expect(ceiling.holds[0]).toBeGreaterThan(0);
    expect(judgement.mayStillBeCharged).toBe(true);
    expect(onLateSpend).not.toHaveBeenCalled();

    land(decided(0.9));
    await vi.waitFor(() => expect(onLateSpend).toHaveBeenCalledOnce());
    expect(onLateSpend).toHaveBeenCalledWith(
      expect.objectContaining({ inputTokens: 1_000, costNanoUsd: DECISION_COST_NANO_USD }),
    );
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("keeps the whole hold where no late usage is billed, and promises no late charge", async () => {
    const { classify, ceiling } = routed({ decide: (signal) => hangUntilAborted(signal) });

    const judgement = await classify({ isLateBilled: false });

    expect(ceiling.settled[0]?.costNanoUsd).toBe(ceiling.holds[0]);
    expect(judgement).not.toHaveProperty("mayStillBeCharged");
  });

  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it.each<[string, InstantEvalDecisionModelAnswer, number]>([
    [
      "an outage, which may have run the call",
      {
        ...decided(0),
        verdicts: [],
        inputTokens: 0,
        skippedReason: "classifier_provider_unavailable",
      },
      1,
    ],
    [
      "a lost or cut answer, which its channel already logged",
      {
        ...decided(0),
        verdicts: [],
        inputTokens: 0,
        skippedReason: "classifier_provider_unavailable",
        isUsageUnread: true,
      },
      0,
    ],
    [
      "a refusal, which charges nothing",
      { ...decided(0), verdicts: [], inputTokens: 0, skippedReason: "classifier_rate_limited" },
      0,
    ],
  ])("logs a late %s as it should", async (_how, late, times) => {
    const { answer, land } = later<InstantEvalDecisionModelAnswer>();
    const { classify, onLateSpend, logger } = routed({ decide: () => answer });
    await classify();

    land(late);
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(
      logger.error.mock.calls.filter(([, message]) => message === NEVER_REPORTED),
    ).toHaveLength(times);
    expect(onLateSpend).not.toHaveBeenCalled();
  });
});

describe("given a routed classifier send whose answer lost its usage", () => {
  /** @scenario "A classifier answer whose usage was lost keeps its hold on the ceiling" */
  it.each([
    { name: "a later attempt answers", answer: decided(0.9) },
    { name: "no attempt is readable", answer: instantEvalSkipped("classifier_failed") },
    { name: "the channel throws", answer: undefined },
  ])("keeps the whole hold when $name", async ({ answer }) => {
    const { judge, ceiling } = routedToClassifier(async ({ onUsageUnread }) => {
      onUsageUnread?.();
      if (!answer) throw new Error("not the published shape");
      return answer;
    });

    await judge().catch(() => undefined);

    expect(ceiling.holds[0]).toBeGreaterThan(0);
    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: ceiling.holds[0] },
    ]);
  });

  /** @scenario "A classifier answer whose usage was lost keeps its hold on the ceiling" */
  it("settles at its cost when every answer was read", async () => {
    const { judge, ceiling } = routedToClassifier(async () => decided(0.9));

    await judge();

    // 1,000 input tokens at decision-b's 0.05 per million.
    expect(ceiling.settled[0]?.costNanoUsd).toBe(50_000);
  });
});

describe("given a caller that stops a routed call", () => {
  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("keeps the hold of the Decisions send it stopped, and says it may still be charged", async () => {
    const stop = new AbortController();
    const { classify, ceiling } = routed({
      decide: (signal) => {
        setTimeout(() => stop.abort(new Error("query cancelled")), 0);
        return hangUntilAborted(signal);
      },
    });

    const stopped = await classify({ signal: stop.signal }).catch((error: unknown) => error);

    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: ceiling.holds[0] },
    ]);
    expect(stopped).toBeInstanceOf(InstantEvalJudgeStoppedError);
    expect(stopped).toMatchObject({ costNanoUsd: 0, mayStillBeCharged: true });
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("keeps the hold of the LLM send it stopped, beside what the first leg paid", async () => {
    const stop = new AbortController();
    const { classify, ceiling } = routed({
      decide: () => decided(0.5),
      llm: () => {
        stop.abort(new Error("query cancelled"));
        throw new Error("query cancelled");
      },
    });

    const stopped = await classify({ signal: stop.signal }).catch((error: unknown) => error);

    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: DECISION_COST_NANO_USD },
      { heldNanoUsd: ceiling.holds[1], costNanoUsd: ceiling.holds[1] },
    ]);
    expect(stopped).toMatchObject({ costNanoUsd: DECISION_COST_NANO_USD, mayStillBeCharged: true });
  });
});
