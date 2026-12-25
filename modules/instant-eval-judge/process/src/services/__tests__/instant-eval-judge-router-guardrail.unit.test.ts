/**
 * A guardrail check through the router: the backends of the direct check, 5 s for a first try with
 * a fallback behind it, and 12 s in all. Scripted channels, no network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  hangUntilAborted,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeRequest,
} from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "llm-a": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
    "llm-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
  },
};
const GUARDRAIL: InstantEvalJudgeRouteRequest = { job: "search", tokens: 500, isGuardrail: true };
const DIRECT: InstantEvalJudgeRouteRequest = { job: "search", tokens: 500 };

const answered: InstantEvalLlmJudgeAnswer = {
  outcome: "answered",
  verdict: true,
  inputTokens: 1000,
  outputTokens: 100,
};
const unavailable: InstantEvalLlmJudgeAnswer = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
};

/** Every search call asks llm-a, then its fallback llm-b, and no hosted classifier exists. */
function llmTable(fallbacks: string[] = ["llm-b"]): InstantEvalJudgeRouteTable {
  const slot = { instant: { primary: "llm-a" } };
  const table = syntheticRouteTable({
    backends: {
      "llm-a": { kind: "openai_responses", model: "llm-model-a", timeoutMs: 120_000, fallbacks },
      "llm-b": { kind: "openai_responses", model: "llm-model-b", timeoutMs: 120_000 },
    },
  });
  const search = { short: slot, medium: slot, long: slot, arithmetic: slot };
  return { ...table, routes: { ...table.routes, search } };
}

/** The leg's own timeout, as the HTTP channel applies it: no answer until it has passed. */
function timesOut(request: InstantEvalLlmJudgeRequest): Promise<InstantEvalLlmJudgeAnswer> {
  return new Promise((resolve) => setTimeout(() => resolve(unavailable), request.timeoutMs));
}

function routerOver({
  llm,
  table = llmTable(),
}: {
  llm: (
    request: InstantEvalLlmJudgeRequest,
    signal?: AbortSignal,
  ) => InstantEvalLlmJudgeAnswer | Promise<InstantEvalLlmJudgeAnswer>;
  table?: InstantEvalJudgeRouteTable;
}) {
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({ answer: llm });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions: undefined,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create(),
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const classify = (route: InstantEvalJudgeRouteRequest, signal?: AbortSignal) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions: [yesNo("q", "is the user upset")],
      route,
      ...(signal ? { signal } : {}),
    });
  const asked = () => llmJudge.requests.map(({ model, timeoutMs }) => [model, timeoutMs]);
  return { classify, asked };
}

describe("InstantEvalJudgeRouterService on a guardrail check", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The native timeout signal keeps real time, so the fake clock drives a stand-in.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(new DOMException("timed out", "TimeoutError")), ms);
      return limit.signal;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("when the first model answers", () => {
    /** @scenario "A guardrail asks the model of the same check run directly" */
    it("asks the direct check's model and answers alike", async () => {
      const guardrail = routerOver({ llm: () => answered });
      const direct = routerOver({ llm: () => answered });

      expect(await guardrail.classify(GUARDRAIL)).toEqual(await direct.classify(DIRECT));
      expect(guardrail.asked()).toEqual([["llm-model-a", 5_000]]);
      expect(direct.asked()).toEqual([["llm-model-a", 120_000]]);
    });

    /** @scenario "A guardrail's first try has 5 seconds, then its fallback is asked once" */
    it("keeps the backend's own timeout where no fallback is left", async () => {
      const { classify, asked } = routerOver({ llm: () => answered, table: llmTable([]) });
      await classify(GUARDRAIL);
      expect(asked()).toEqual([["llm-model-a", 120_000]]);
    });
  });

  describe("when the first model does not answer", () => {
    /** @scenario "A guardrail's first try has 5 seconds, then its fallback is asked once" */
    it("asks the fallback after 5 seconds and takes its answer", async () => {
      const { classify, asked } = routerOver({
        llm: (request) => (request.model === "llm-model-a" ? timesOut(request) : answered),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(asked()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(judgement).resolves.toMatchObject({
        verdicts: [{ questionId: "q", probability: 1 }],
      });
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 120_000],
      ]);
    });

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("is skipped as timed out at 12 seconds when the fallback hangs too", async () => {
      const { classify, asked } = routerOver({
        llm: (request, signal) =>
          request.model === "llm-model-a" ? timesOut(request) : hangUntilAborted(signal),
      });

      const settled = vi.fn();
      const judgement = classify(GUARDRAIL).finally(settled);
      await vi.advanceTimersByTimeAsync(11_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(judgement).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_timed_out",
      });
      expect(asked()).toHaveLength(2);
    });

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("says it timed out when the fallback is down after a first try that ran out", async () => {
      const { classify } = routerOver({
        llm: (request) => (request.model === "llm-model-a" ? timesOut(request) : unavailable),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(judgement).resolves.toMatchObject({ skippedReason: "classifier_timed_out" });
    });

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("says the provider is down when both fail at once", async () => {
      const { classify } = routerOver({ llm: () => unavailable });
      await expect(classify(GUARDRAIL)).resolves.toMatchObject({
        skippedReason: "classifier_provider_unavailable",
      });
    });
  });

  describe("when the caller stops the check itself", () => {
    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("throws the caller's stop, not a timeout", async () => {
      const { classify } = routerOver({ llm: (_request, signal) => hangUntilAborted(signal) });
      const stop = new AbortController();
      const outcome = classify(GUARDRAIL, stop.signal).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(100);
      stop.abort(new DOMException("stopped", "AbortError"));
      await expect(outcome).resolves.toBeInstanceOf(Error);
    });
  });
});
