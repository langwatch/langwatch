/**
 * A guardrail check through the router: the backends of the direct check, 5 s for a first try with
 * a fallback behind it, and 12 s in all. Scripted channels, no network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalSkipped,
  type InstantEvalJudgement,
  type InstantEvalJudgeRouteEntry,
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
  ScriptedInstantEvalHostedDecisionsChannel,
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
    "llm-c": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
    "gate-a": { usdPerMillionInputTokens: 0, usdPerMillionOutputTokens: 0 },
    "decision-a": { usdPerMillionInputTokens: 0, usdPerMillionOutputTokens: 0 },
    "decision-c": { usdPerMillionInputTokens: 0, usdPerMillionOutputTokens: 0 },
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
const unavailable: Extract<InstantEvalLlmJudgeAnswer, { outcome: "skipped" }> = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
};

/** What a search call asks after llm-a; by default its fallback llm-b, once. */
type Asked = {
  fallbacks?: string[];
  fallbacksOfB?: string[];
  entry?: InstantEvalJudgeRouteEntry;
};

/** Every search call asks llm-a first, or the entry given, and no hosted classifier exists. */
function llmTable({
  fallbacks = ["llm-b"],
  fallbacksOfB = [],
  entry = { primary: "llm-a" },
}: Asked = {}): InstantEvalJudgeRouteTable {
  const slot = { instant: entry };
  const llm = { kind: "openai_responses", timeoutMs: 120_000 };
  const table = syntheticRouteTable({
    backends: {
      "llm-a": { ...llm, model: "llm-model-a", fallbacks },
      "llm-b": { ...llm, model: "llm-model-b", fallbacks: fallbacksOfB },
      "llm-c": { ...llm, model: "llm-model-c" },
      "gate-a": { kind: "decisions", model: "gate-model" },
      "decision-a": { kind: "decisions", model: "decision-model-a", fallbacks: ["decision-c"] },
      "decision-c": { kind: "decisions", model: "decision-model-c" },
    },
  });
  const search = { short: slot, medium: slot, long: slot, arithmetic: slot };
  return { ...table, routes: { ...table.routes, search } };
}

/** The leg's own timeout, as the HTTP channel applies it: no answer until it has passed. */
function timesOut(request: InstantEvalLlmJudgeRequest): Promise<InstantEvalLlmJudgeAnswer> {
  return new Promise((resolve) =>
    setTimeout(() => resolve({ ...unavailable, isTimedOut: true }), request.timeoutMs),
  );
}

/** An answer that arrives after `ms`. */
function after(ms: number, answer: InstantEvalLlmJudgeAnswer): Promise<InstantEvalLlmJudgeAnswer> {
  return new Promise((resolve) => setTimeout(() => resolve(answer), ms));
}

function routerOver({
  llm,
  table = llmTable(),
  decide = () => instantEvalSkipped("classifier_provider_unavailable"),
  waitMs = 0,
}: {
  llm: (
    request: InstantEvalLlmJudgeRequest,
    signal?: AbortSignal,
  ) => InstantEvalLlmJudgeAnswer | Promise<InstantEvalLlmJudgeAnswer>;
  table?: InstantEvalJudgeRouteTable;
  /** How long each send waits on the rate limiter. */
  waitMs?: number;
  decide?: (
    model: string,
    signal?: AbortSignal,
  ) => InstantEvalJudgement | Promise<InstantEvalJudgement>;
}) {
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: ({ model }, signal) => decide(model, signal),
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({ answer: llm });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create({ waitMs }),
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
  const decided = () => hostedDecisions.requests.map(({ model }) => model);
  return { classify, asked, decided };
}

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

describe("InstantEvalJudgeRouterService on a guardrail check", () => {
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
      const { classify, asked } = routerOver({
        llm: () => answered,
        table: llmTable({ fallbacks: [] }),
      });
      await classify(GUARDRAIL);
      expect(asked()).toEqual([["llm-model-a", 120_000]]);
    });

    /** @scenario "A guardrail's first try is short only while another model can still be asked" */
    it("counts the escalation as a model that can still be asked", async () => {
      const entry = { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 };
      const { classify, asked } = routerOver({
        llm: ({ model }) => (model === "llm-model-a" ? unavailable : answered),
        table: llmTable({ fallbacks: [], entry }),
      });

      await expect(classify(GUARDRAIL)).resolves.toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 120_000],
      ]);
    });

    /** @scenario "A guardrail's first try is short only while another model can still be asked" */
    it("leaves out a fallback that is the other leg of the pair", async () => {
      const { classify, asked } = routerOver({
        llm: () => answered,
        table: llmTable({
          fallbacksOfB: ["llm-a"],
          entry: { primary: "llm-a", pairWith: "llm-b" },
        }),
      });

      await classify(GUARDRAIL);
      expect(asked()).toEqual([
        ["llm-model-a", 120_000],
        ["llm-model-b", 120_000],
      ]);
    });
  });

  describe("when no retry is free for the first try", () => {
    /** @scenario "A guardrail's first try is short only while another model can still be asked" */
    it.each([
      { named: "a fallback", asked: { fallbacks: ["llm-b"] } },
      {
        named: "the escalation",
        asked: {
          fallbacks: [],
          entry: { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 },
        },
      },
    ])("keeps the own timeout where $named is switched off", async ({ asked: route }) => {
      const table = llmTable(route);
      const off = { ...table.backends["llm-b"]!, enabled: false };
      const { classify, asked } = routerOver({
        llm: () => after(8_000, answered),
        table: { ...table, backends: { ...table.backends, "llm-b": off } },
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(8_000);

      await expect(judgement).resolves.toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(asked()).toEqual([["llm-model-a", 120_000]]);
    });

    /** @scenario "A guardrail's first try is short only while another model can still be asked" */
    it("gives one leg of a pair the retry they share and the other its own timeout", async () => {
      const { classify, asked } = routerOver({
        llm: ({ model }) => (model === "llm-model-b" ? after(6_000, answered) : unavailable),
        table: llmTable({
          fallbacks: ["llm-c"],
          fallbacksOfB: ["llm-c"],
          entry: { primary: "llm-a", pairWith: "llm-b" },
        }),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(6_000);

      await expect(judgement).resolves.toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 120_000],
        ["llm-model-c", 120_000],
      ]);
    });
  });

  describe("when a gate is asked first", () => {
    const entry = {
      primary: "llm-a",
      escalateTo: "llm-b",
      gate: { backend: "gate-a", question: "difficulty_v1" as const, easyBelow: 1.5 },
    };

    /** @scenario "A gate before a guardrail's first try leaves time for the second model" */
    it("leaves the second model 7 seconds when the gate and the first model hang", async () => {
      const { classify, asked, decided } = routerOver({
        llm: (request) =>
          request.model === "llm-model-b" ? timesOut(request) : after(6_900, answered),
        table: llmTable({ fallbacks: [], entry }),
        decide: (_model, signal) => hangUntilAborted(signal),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(asked()).toEqual([["llm-model-b", 3_000]]);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(asked()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(6_900);

      await expect(judgement).resolves.toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(asked()[1]).toEqual(["llm-model-a", 120_000]);
      expect(decided()).toEqual(["gate-model"]);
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

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("says the provider is down when it refused slowly, past 5 seconds", async () => {
      const { classify } = routerOver({
        llm: ({ model }) => after(model === "llm-model-a" ? 4_000 : 6_000, unavailable),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(10_000);

      const answer = await judgement;
      expect(answer.skippedReason).toBe("classifier_provider_unavailable");
      expect(answer).not.toHaveProperty("isTimedOut");
    });

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("says it timed out when a model's own short limit ran out", async () => {
      const table = llmTable({ fallbacks: [] });
      const short = { ...table.backends["llm-a"]!, timeoutMs: 800 };
      const { classify } = routerOver({
        llm: timesOut,
        table: { ...table, backends: { ...table.backends, "llm-a": short } },
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(800);

      await expect(judgement).resolves.toMatchObject({ skippedReason: "classifier_timed_out" });
    });

    /** @scenario "A guardrail with no answer in 12 seconds is not judged" */
    it("keeps what an unusable first answer paid when the fallback runs out of time", async () => {
      const { classify } = routerOver({
        llm: ({ model }, signal) =>
          model === "llm-model-a"
            ? {
                outcome: "skipped",
                reason: "classifier_failed",
                inputTokens: 1_000,
                outputTokens: 100,
              }
            : hangUntilAborted(signal),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(12_000);

      await expect(judgement).resolves.toMatchObject({
        skippedReason: "classifier_timed_out",
        inputTokens: 1_000,
        outputTokens: 100,
        costNanoUsd: 2_800_000,
      });
    });
  });

  describe("when more than two models could be asked", () => {
    /** @scenario "A guardrail asks at most two models in turn" */
    it("asks no third model once the first and its fallback failed", async () => {
      const entry = { primary: "llm-a", escalateTo: "llm-c", threshold: 0.6 };
      const { classify, asked } = routerOver({
        llm: () => unavailable,
        table: llmTable({ entry }),
      });

      await classify(GUARDRAIL);
      expect(asked().map(([model]) => model)).toEqual(["llm-model-a", "llm-model-b"]);
      await classify(DIRECT);
      expect(asked()).toHaveLength(5);
    });

    /** @scenario "A guardrail asks at most two models in turn" */
    it("takes an unsure answer of the fallback without escalating it", async () => {
      const entry = { primary: "decision-a", escalateTo: "llm-c", threshold: 0.9 };
      const { classify, asked, decided } = routerOver({
        llm: () => answered,
        table: llmTable({ entry }),
        decide: (model) =>
          model === "decision-model-a"
            ? instantEvalSkipped("classifier_provider_unavailable")
            : {
                verdicts: [{ questionId: "q", probability: 0.55 }],
                inputTokens: 10,
                isTextTruncated: false,
              },
      });

      const judgement = await classify(GUARDRAIL);
      expect(judgement.verdicts).toMatchObject([{ questionId: "q", probability: 0.55 }]);
      expect(judgement.routing?.flags).toContain("escalation_skipped");
      expect(decided()).toEqual(["decision-model-a", "decision-model-c"]);
      expect(asked()).toHaveLength(0);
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

describe("InstantEvalJudgeRouterService on a guardrail with an unsure first answer", () => {
  describe("when the first model answers but is unsure", () => {
    const entry = { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 };
    const unsure: InstantEvalLlmJudgeAnswer = { ...answered, statedPercent: 60 };
    const kept = { verdicts: [{ questionId: "q", probability: 1 }] };

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it("takes the escalation's answer", async () => {
      const { classify, asked } = routerOver({
        llm: ({ model }) => (model === "llm-model-a" ? unsure : { ...answered, verdict: false }),
        table: llmTable({ fallbacks: [], entry }),
      });

      await expect(classify(GUARDRAIL)).resolves.toMatchObject({
        verdicts: [{ questionId: "q", probability: 0 }],
        inputTokens: 2_000,
      });
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 9_000],
      ]);
    });

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it("keeps the first answer when the escalation has given none 9 seconds in", async () => {
      const { classify, asked } = routerOver({
        llm: (request) =>
          request.model === "llm-model-a" ? after(3_000, unsure) : timesOut(request),
        table: llmTable({ fallbacks: [], entry }),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(9_000);

      const answer = await judgement;
      expect(answer).toMatchObject({ ...kept, inputTokens: 1_000 });
      expect(answer).not.toHaveProperty("skippedReason");
      expect(answer.routing?.flags).toContain("escalation_failed");
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 6_000],
      ]);
    });

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it("limits an escalation with a fallback of its own, and asks no third model", async () => {
      const { classify, asked } = routerOver({
        llm: ({ model }) => (model === "llm-model-a" ? unsure : unavailable),
        table: llmTable({ fallbacks: [], fallbacksOfB: ["llm-c"], entry }),
      });

      await expect(classify(GUARDRAIL)).resolves.toMatchObject(kept);
      expect(asked()).toEqual([
        ["llm-model-a", 5_000],
        ["llm-model-b", 9_000],
      ]);
    });

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it("keeps the first answer without asking when no time is left for the escalation", async () => {
      const { classify, asked } = routerOver({
        llm: () => after(9_500, unsure),
        table: llmTable({ fallbacks: [], entry }),
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(9_500);

      const answer = await judgement;
      expect(answer).toMatchObject(kept);
      expect(answer.routing?.flags).toContain("escalation_skipped");
      expect(asked()).toHaveLength(1);
    });

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it("counts the wait on the rate limiter in the escalation's 9 seconds", async () => {
      const { classify, asked } = routerOver({
        llm: (request) => (request.model === "llm-model-a" ? unsure : timesOut(request)),
        table: llmTable({ fallbacks: [], entry }),
        waitMs: 4_000,
      });

      const judgement = classify(GUARDRAIL);
      await vi.advanceTimersByTimeAsync(9_000);

      await expect(judgement).resolves.toMatchObject(kept);
      expect(asked()).toEqual([
        ["llm-model-a", 1_000],
        ["llm-model-b", 1_000],
      ]);
    });

    /** @scenario "A guardrail escalates an unsure first answer, and keeps it when the escalation gives none" */
    it.each(["llm-b", "decision-a"])(
      "keeps the first answer when %s is still waiting on the rate limiter 9 seconds in",
      async (escalateTo) => {
        const { classify, asked, decided } = routerOver({
          llm: () => unsure,
          table: llmTable({ fallbacks: [], entry: { ...entry, escalateTo } }),
          waitMs: 4_900,
        });

        const judgement = classify(GUARDRAIL);
        await vi.advanceTimersByTimeAsync(9_000);

        const answer = await judgement;
        expect(answer).toMatchObject(kept);
        expect(answer.routing?.flags).toContain("escalation_failed");
        expect(asked()).toHaveLength(1);
        expect(decided()).toHaveLength(0);
      },
    );
  });
});
