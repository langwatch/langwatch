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
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it, vi } from "vitest";

import {
  completion,
  completionHarness,
  completionRouteTable,
  REASONING,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";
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
import {
  scenarioJudgeCall,
  SYNTHETIC_SCENARIO_PRICING,
  syntheticScenarioRouteTable,
} from "../../__tests__/support/instant-eval-scenario-judge.test-fakes.ts";
import type { InstantEvalDecisionModelAnswer } from "../../channels/instant-eval-decision-model.channel.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmToolCallAnswer,
} from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeForcedToolSendService } from "../instant-eval-judge-forced-tool-send.service.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";
import { InstantEvalScenarioLlmVerdictService } from "../instant-eval-scenario-llm-verdict.service.ts";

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
const TIMED_OUT = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
  isUsageUnread: true,
  isTimedOut: true,
} as const;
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
      "a cut answer",
      {
        ...decided(0),
        verdicts: [],
        inputTokens: 0,
        skippedReason: "classifier_failed",
        isUsageUnread: true,
      },
      1,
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

describe("given a completion's forced tool send with no usage back", () => {
  const sendOver = (
    toolCall: (
      signal?: AbortSignal,
    ) => InstantEvalLlmToolCallAnswer | Promise<InstantEvalLlmToolCallAnswer>,
    signal?: AbortSignal,
  ) => {
    const ceiling = new OpenCeiling();
    const spend = { inputTokens: 0, outputTokens: 0, costNanoUsd: 0 };
    const { logger } = createTestLogger();
    const sent = InstantEvalJudgeForcedToolSendService.create({
      table: completionRouteTable(),
      pricing: SYNTHETIC_SCENARIO_PRICING,
      llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
        answer: () => TIMED_OUT,
        toolCall: (_request, given) => toolCall(given),
      }),
      limiter: MemoryInstantEvalRateLimiter.create(),
      logger,
    }).send({
      backend: "llm-a",
      projectId: "project-1",
      system: "Was the agent polite?",
      user: "user: thanks",
      tools: scenarioJudgeCall().llmCall.tools,
      spend,
      hold: ceiling,
      signal,
      onLateSpend: () => undefined,
    });
    return { sent, ceiling, spend };
  };

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("settles a timed-out send at its whole hold, billing nothing for it yet", async () => {
    const { sent, ceiling, spend } = sendOver(() => TIMED_OUT);
    await sent;

    expect(ceiling.holds[0]).toBeGreaterThan(0);
    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: ceiling.holds[0] },
    ]);
    expect(spend).toMatchObject({ costNanoUsd: 0, mayStillBeCharged: true });
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("settles a stopped send at its whole hold too", async () => {
    const stop = new AbortController();
    const { sent, ceiling } = sendOver((signal) => {
      setTimeout(() => stop.abort(new Error("stopped")), 0);
      return hangUntilAborted(signal);
    }, stop.signal);

    await expect(sent).rejects.toThrow("stopped");
    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: ceiling.holds[0] },
    ]);
  });
});

describe("given a scenario's shared verdict call with no usage back", () => {
  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it.each(["timed out", "stopped by the caller"])("keeps its whole hold when %s", async (how) => {
    const stop = new AbortController();
    const ceiling = new OpenCeiling();
    const { logger } = createTestLogger();
    const reading = InstantEvalScenarioLlmVerdictService.create({
      llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
        answer: () => TIMED_OUT,
        toolCall: (_request, signal) => {
          if (how === "timed out") return TIMED_OUT;
          setTimeout(() => stop.abort(new Error("stopped")), 0);
          return hangUntilAborted(signal);
        },
      }),
      limiter: MemoryInstantEvalRateLimiter.create(),
      projectId: "project-1",
      llmCall: scenarioJudgeCall().llmCall,
      signal: stop.signal,
      logger,
      costCeiling: ceiling,
      table: syntheticScenarioRouteTable(),
      pricing: SYNTHETIC_SCENARIO_PRICING,
      onLateSpend: () => undefined,
    }).read({
      backend: "llm-a",
      call: { wire: "openai_responses", model: "llm-model-a", timeoutMs: 1_000 },
      asksSureness: false,
      paid: () => undefined,
    });
    await reading.catch(() => undefined);

    expect(ceiling.holds[0]).toBeGreaterThan(0);
    expect(ceiling.settled).toEqual([
      { heldNanoUsd: ceiling.holds[0], costNanoUsd: ceiling.holds[0] },
    ]);
  });
});

describe("given a completion whose model timed out before it billed anything", () => {
  const timedOutLate = { toolCall: (): InstantEvalLlmToolCallAnswer => TIMED_OUT };

  /** @scenario "A completion whose model timed out says it may still be charged" */
  it("refuses as unavailable and says it may still be charged", async () => {
    const { service } = completionHarness(timedOutLate);

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({
      outcome: "refused",
      code: "llm_unavailable",
      mayStillBeCharged: true,
    });
  });

  /** @scenario "A completion whose model timed out says it may still be charged" */
  it("says nothing of a later charge when the model refused instead", async () => {
    const { service } = completionHarness({
      toolCall: () => ({
        outcome: "skipped",
        reason: "classifier_rate_limited",
        inputTokens: 0,
        outputTokens: 0,
      }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "refused", code: "llm_unavailable" });
    expect(answer).not.toHaveProperty("mayStillBeCharged");
  });
});
