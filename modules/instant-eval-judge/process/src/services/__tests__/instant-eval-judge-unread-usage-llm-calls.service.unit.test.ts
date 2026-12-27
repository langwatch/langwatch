/**
 * The same for a completion's forced tool send and a scenario's shared verdict call: with no usage
 * back each keeps its whole hold, and a timed-out answer says it may still be charged.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { type InstantEvalJudgeCostCeiling } from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  completion,
  completionHarness,
  completionRouteTable,
  REASONING,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";
import {
  hangUntilAborted,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import {
  scenarioJudgeCall,
  SYNTHETIC_SCENARIO_PRICING,
  syntheticScenarioRouteTable,
} from "../../__tests__/support/instant-eval-scenario-judge.test-fakes.ts";
import type { InstantEvalLlmToolCallAnswer } from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeForcedToolSendService } from "../instant-eval-judge-forced-tool-send.service.ts";
import { InstantEvalScenarioLlmVerdictService } from "../instant-eval-scenario-llm-verdict.service.ts";

const TIMED_OUT = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
  isUsageUnread: true,
  isTimedOut: true,
} as const;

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
