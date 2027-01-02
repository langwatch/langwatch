/**
 * The router over scripted channels: escalation on unsure, the confident pair, fallbacks, the
 * kept primary when the LLM leg fails, and the skip when nothing answers. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  InstantEvalClassifierUnavailableError,
  InstantEvalJudgeStoppedError,
  instantEvalSkipped,
  type InstantEvalJudgement,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import {
  choiceOf,
  rating,
  SYNTHETIC_KINDS,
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
import { instantEvalJudgeRouteTableWithout } from "../../rules/instant-eval-judge-route-boot.rules.ts";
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

function judged(probability: number, inputTokens = 1000): InstantEvalJudgement {
  return { verdicts: [{ questionId: Q.id, probability }], inputTokens, isTextTruncated: false };
}

const CUT = { originalTokens: 600_000, fittedTokens: 13_500 };

/** An answer read from a text the leg had to cut. */
function judgedFromCut(probability: number): InstantEvalJudgement {
  return { ...judged(probability), isTextTruncated: true, textFitting: CUT };
}

/** A send already completing when the caller stops: it answers, with its usage, just after. */
function answeredAfterStop<T>(signal: AbortSignal | undefined, answer: T): Promise<T> {
  return new Promise<T>((resolve) => {
    signal?.addEventListener("abort", () => setTimeout(() => resolve(answer), 0), { once: true });
  });
}

const llmSays = (verdict: boolean): InstantEvalLlmJudgeAnswer => ({
  outcome: "answered",
  verdict,
  inputTokens: 2000,
  outputTokens: 100,
});

type Script = (
  signal?: AbortSignal,
  questions?: readonly InstantEvalQuestion[],
) => InstantEvalJudgement | Promise<InstantEvalJudgement>;

function harness({
  decisions = () => judged(0.05),
  jev = () => judged(0.5),
  llm = () => llmSays(true),
  hasDecisions = true,
  table = syntheticRouteTable(),
  limiter = MemoryInstantEvalRateLimiter.create(),
  pricing = PRICING,
}: {
  decisions?: Script;
  jev?: Script;
  llm?: (
    signal?: AbortSignal,
    request?: InstantEvalLlmJudgeRequest,
  ) => InstantEvalLlmJudgeAnswer | Promise<InstantEvalLlmJudgeAnswer>;
  hasDecisions?: boolean;
  table?: InstantEvalJudgeRouteTable;
  limiter?: MemoryInstantEvalRateLimiter;
  pricing?: InstantEvalJudgeRoutePricing;
} = {}) {
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: (_request, signal) => decisions(signal),
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({
    answer: (request, signal) => llm(signal, request),
  });
  let jevCalls = 0;
  const jevTexts: string[] = [];
  // Paces each send through the limiter it is handed, as the HTTP classifier does.
  const classifier = MemoryInstantEvalClassifierChannel.create({
    answer: async (request, signal) => {
      jevCalls += 1;
      jevTexts.push(request.text);
      await request.limiter.acquire({ tokens: 10, tenantId: request.projectId }, signal);
      return jev(signal, request.questions);
    },
  });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing,
    classifier,
    hostedDecisions: hasDecisions ? hostedDecisions : undefined,
    llmJudge,
    limiter,
  });
  const classify = (
    route: InstantEvalJudgeRouteRequest,
    questions: InstantEvalQuestion[] = [Q],
    signal?: AbortSignal,
  ) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions,
      route,
      ...(signal ? { signal } : {}),
    });
  return { classify, hostedDecisions, llmJudge, limiter, jevTexts, jevCalls: () => jevCalls };
}

/** The made-up table with short provider timeouts, and no fallback unless one is given. */
function timedTable(fallbacks: string[] = []): InstantEvalJudgeRouteTable {
  return syntheticRouteTable({
    backends: {
      "decision-a": { kind: "decisions", model: "decision-model-a", timeoutMs: 40, fallbacks },
      "decision-b": { kind: "jev", timeoutMs: 40 },
    },
  });
}

const SHORT: InstantEvalJudgeRouteRequest = { job: "search", tokens: 500 };
const PAIRED: InstantEvalJudgeRouteRequest = { job: "search", tokens: 5000 };

describe("InstantEvalJudgeRouterService", () => {
  describe("given a plan that escalates unsure answers", () => {
    /** @scenario "A sure decision-model answer stays" */
    it("keeps a sure answer and never calls the LLM", async () => {
      const { classify, llmJudge } = harness({ decisions: () => judged(0.05) });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.05 }]);
      expect(judgement.routing).toMatchObject({ answeredBy: { "decision-a": 1 }, escalated: 0 });
      expect(llmJudge.requests).toHaveLength(0);
    });

    /** @scenario "An unsure decision-model answer escalates to the LLM leg" */
    it("escalates an unsure answer, and the cost sums both calls", async () => {
      const { classify, llmJudge } = harness({ decisions: () => judged(0.4) });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 1 }]);
      expect(judgement.routing).toMatchObject({ answeredBy: { "llm-b": 1 }, escalated: 1 });
      expect(llmJudge.requests[0]).toMatchObject({ wire: "openai_responses", job: "search" });
      // decision-a 1000 x 0.1 + llm-b 2000 x 1 + 100 x 5, in nano-USD per thousand tokens
      expect(judgement.costNanoUsd).toBe(100_000 + 2_000_000 + 500_000);
      expect(judgement.inputTokens).toBe(3000);
    });

    /** @scenario "An LLM leg that fails keeps the primary verdict, flagged" */
    it("keeps the unsure primary verdict when the escalation fails", async () => {
      const { classify } = harness({
        decisions: () => judged(0.4),
        llm: () => ({
          outcome: "skipped",
          reason: "classifier_provider_unavailable",
          inputTokens: 0,
          outputTokens: 0,
        }),
      });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.4 }]);
      expect(judgement.routing?.flags).toEqual(
        expect.arrayContaining([
          "escalation_failed",
          "llm-b_failed:classifier_provider_unavailable",
        ]),
      );
      expect(judgement.routing?.escalated).toBe(0);
    });

    /** @scenario "An LLM leg that fails keeps the primary verdict, flagged" */
    it("keeps the unsure primary verdict when the LLM channel throws", async () => {
      const { classify } = harness({
        decisions: () => judged(0.4),
        llm: () => {
          throw new Error("boom");
        },
      });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.4 }]);
      expect(judgement.routing?.flags).toEqual(
        expect.arrayContaining(["escalation_failed", "llm-b_failed:classifier_failed"]),
      );
      expect(judgement.inputTokens).toBe(1000);
    });

    it("escalates every question when the primary and its fallback are down", async () => {
      const { classify } = harness({
        decisions: () => instantEvalSkipped("classifier_rate_limited"),
        jev: () => instantEvalSkipped("classifier_rate_limited"),
        llm: () => llmSays(false),
      });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0 }]);
      expect(judgement.routing?.flags).toContain("primary_failed");
      expect(judgement.routing?.escalated).toBe(1);
    });

    /** @scenario "Nothing answered gives the last backend's skip reason" */
    it("skips with the platform's reason when every backend fails", async () => {
      const { classify } = harness({
        decisions: () => instantEvalSkipped("classifier_rate_limited"),
        jev: () => instantEvalSkipped("classifier_rate_limited"),
        llm: () => ({
          outcome: "skipped",
          reason: "classifier_key_invalid",
          inputTokens: 0,
          outputTokens: 0,
        }),
      });
      const judgement = await classify(SHORT);
      expect(judgement.verdicts).toEqual([]);
      expect(judgement.skippedReason).toBe("classifier_key_invalid");
    });
  });

  describe("given a plan that pairs two decision models", () => {
    /** @scenario "The confident pair keeps the more confident answer" */
    it("keeps the answer further from one half and pays for both", async () => {
      const { classify } = harness({ decisions: () => judged(0.55), jev: () => judged(0.1, 2000) });
      const judgement = await classify(PAIRED);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.1 }]);
      expect(judgement.routing?.answeredBy).toEqual({ "decision-b": 1 });
      expect(judgement.costNanoUsd).toBe(100_000 + 100_000);
    });

    /** @scenario "Nothing answered gives the last backend's skip reason" */
    it("returns the paid leg's spend when the other leg of the pair throws", async () => {
      const { classify } = harness({
        decisions: () => {
          throw new Error("socket closed");
        },
        jev: () => ({ ...instantEvalSkipped("classifier_rate_limited"), inputTokens: 2000 }),
      });
      const judgement = await classify(PAIRED);
      expect(judgement.verdicts).toEqual([]);
      expect(judgement.inputTokens).toBe(2000);
      expect(judgement.costNanoUsd).toBe(100_000);
      expect(judgement.routing?.flags).toContain("decision-a_failed:classifier_failed");
    });

    /** @scenario "The confident pair keeps the more confident answer" */
    it("keeps the primary on a tie, and the other leg when one is down", async () => {
      const tie = harness({ decisions: () => judged(0.9), jev: () => judged(0.1) });
      expect((await tie.classify(PAIRED)).routing?.answeredBy).toEqual({ "decision-a": 1 });
      const down = harness({
        decisions: () => instantEvalSkipped("classifier_provider_unavailable"),
        jev: () => judged(0.7),
      });
      const judgement = await down.classify(PAIRED);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.7 }]);
      // The pair's fallback never calls the other leg's model a second time.
      expect(down.jevCalls()).toBe(1);
    });
  });

  describe("given legs that cut the text", () => {
    /** @scenario "A judgement reports the cut only of the legs whose verdicts it returns" */
    it("reports no cut when the escalation read the whole text the primary cut", async () => {
      const { classify } = harness({ decisions: () => judgedFromCut(0.4) });
      const judgement = await classify(SHORT);
      expect(judgement.routing?.escalated).toBe(1);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 1 }]);
      expect(judgement).not.toHaveProperty("textFitting");
    });

    /** @scenario "A judgement reports the cut only of the legs whose verdicts it returns" */
    it("reports the cut of a sure primary, and of an escalation that cut the text itself", async () => {
      const sure = harness({ decisions: () => judgedFromCut(0.05) });
      expect((await sure.classify(SHORT)).textFitting).toEqual(CUT);

      const llmCut = { originalTokens: 600_000, fittedTokens: 110_000 };
      const escalated = harness({
        decisions: () => judged(0.4),
        llm: () => ({ ...llmSays(true), textFitting: llmCut }),
      });
      expect((await escalated.classify(SHORT)).textFitting).toEqual(llmCut);
    });

    /** @scenario "A judgement reports the cut only of the legs whose verdicts it returns" */
    it("reports the cut of a pair's kept answer, never of the leg that lost", async () => {
      const losingCut = harness({ decisions: () => judgedFromCut(0.55), jev: () => judged(0.1) });
      const lost = await losingCut.classify(PAIRED);
      expect(lost.routing?.answeredBy).toEqual({ "decision-b": 1 });
      expect(lost).not.toHaveProperty("textFitting");

      const winningCut = harness({ decisions: () => judged(0.55), jev: () => judgedFromCut(0.1) });
      expect((await winningCut.classify(PAIRED)).textFitting).toEqual(CUT);
    });
  });

  describe("given a backend that is down", () => {
    /** @scenario "A backend that is down falls back to its configured fallback" */
    it("asks the backend's configured fallback and names the fallback taken", async () => {
      const { classify } = harness({ hasDecisions: false, jev: () => judged(0.2) });
      const judgement = await classify({ job: "search", tokens: 20_000, mode: "instant" });
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.2 }]);
      expect(judgement.routing?.flags).toEqual(
        expect.arrayContaining(["decision-a_unavailable", "fallback:decision-a->decision-b"]),
      );
    });

    /** @scenario "A backend that is down falls back to its configured fallback" */
    it("falls back from an LLM primary whose channel throws", async () => {
      const table = syntheticRouteTable({
        backends: {
          "llm-b": { kind: "openai_responses", model: "llm-model-b", fallbacks: ["decision-a"] },
        },
      });
      const { classify } = harness({
        table,
        decisions: () => judged(0.05),
        llm: () => {
          throw new Error("boom");
        },
      });
      const judgement = await classify({ ...SHORT, mode: "accurate" });
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.05 }]);
      expect(judgement.routing?.flags).toEqual(
        expect.arrayContaining(["llm-b_failed:classifier_failed", "fallback:llm-b->decision-a"]),
      );
    });

    /** @scenario "A backend that is down falls back to its configured fallback" */
    it.each(["openai_responses", "gemini_generate_content"])(
      "asks the fallback only the questions a %s primary left unanswered, flagged",
      async (kind) => {
        const table = syntheticRouteTable({
          backends: { "llm-b": { kind, model: "llm-model-b", fallbacks: ["decision-b"] } },
        });
        const jevAsked: string[] = [];
        const { classify } = harness({
          table,
          llm: (_signal, request) =>
            request?.question.id === "q2"
              ? {
                  outcome: "skipped",
                  reason: "classifier_provider_unavailable",
                  inputTokens: 0,
                  outputTokens: 0,
                }
              : llmSays(true),
          jev: (_signal, asked = []) => {
            jevAsked.push(...asked.map((question) => question.id));
            return {
              verdicts: asked.map((question) => ({ questionId: question.id, probability: 0.2 })),
              inputTokens: 1000,
              isTextTruncated: false,
            };
          },
        });
        const both = [Q, yesNo("q2", "is the user confused")];
        const judgement = await classify({ ...SHORT, mode: "accurate" }, both);
        expect(judgement.verdicts).toEqual([
          { questionId: "q", probability: 1 },
          { questionId: "q2", probability: 0.2 },
        ]);
        expect(jevAsked).toEqual(["q2"]);
        expect(judgement.routing?.answeredBy).toEqual({ "llm-b": 1, "decision-b": 1 });
        expect(judgement.routing?.flags).toEqual(
          expect.arrayContaining([
            "llm-b_partial:classifier_provider_unavailable",
            "fallback:llm-b->decision-b",
          ]),
        );
      },
    );

    /** @scenario "A backend that is down falls back to its configured fallback" */
    it("names an LLM leg that answered one question and timed out on the other", async () => {
      const table = syntheticRouteTable({
        backends: {
          "llm-b": { kind: "openai_responses", model: "llm-model-b", fallbacks: ["decision-b"] },
        },
      });
      const { classify } = harness({
        table,
        llm: (_signal, request) =>
          request?.question.id === "q2"
            ? {
                outcome: "skipped",
                reason: "classifier_provider_unavailable",
                isTimedOut: true,
                inputTokens: 0,
                outputTokens: 0,
              }
            : llmSays(true),
      });

      const judgement = await classify({ ...SHORT, mode: "accurate" }, [
        Q,
        yesNo("q2", "is the user confused"),
      ]);

      expect(judgement.verdicts[0]).toEqual({ questionId: "q", probability: 1 });
      expect(judgement.routing).toMatchObject({ timedOut: ["llm-b"], isLlmAnswered: true });
    });

    /** @scenario "A backend that reasons waits long enough to write its output cap" */
    it("sends a reasoning leg its own output cap, and an answer cut at it goes to the fallback, both billed", async () => {
      const table = syntheticRouteTable({
        backends: {
          "llm-b": {
            kind: "openai_responses",
            model: "llm-model-b",
            reasoningEffort: "high",
            maxOutputTokens: 1_100,
            fallbacks: ["llm-a"],
          },
        },
      });
      const { classify, llmJudge } = harness({
        table,
        decisions: () => judged(0.4),
        llm: (_signal, request) =>
          request?.wire === "openai_responses"
            ? {
                outcome: "skipped",
                reason: "classifier_failed",
                inputTokens: 2000,
                outputTokens: 1_100,
              }
            : llmSays(false),
      });
      const judgement = await classify(SHORT);
      expect(llmJudge.requests[0]).toMatchObject({
        wire: "openai_responses",
        reasoningEffort: "high",
        maxOutputTokens: 1_100,
        timeoutMs: 22_000,
      });
      expect(llmJudge.requests[1]).not.toHaveProperty("maxOutputTokens");
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0 }]);
      expect(judgement.routing?.flags).toEqual(expect.arrayContaining(["fallback:llm-b->llm-a"]));
      // decision-a 1000 x 0.1, the cut llm-b 2000 x 1 + 1,100 x 5, llm-a 2000 x 2 + 100 x 8
      expect(judgement.costNanoUsd).toBe(100_000 + 2_000_000 + 5_500_000 + 4_000_000 + 800_000);
    });

    it("rethrows the classifier's own refusal when nothing else answered, as unrouted calls do", async () => {
      const { classify } = harness({
        hasDecisions: false,
        jev: () => {
          throw new InstantEvalClassifierUnavailableError();
        },
      });
      await expect(classify({ job: "search", tokens: 20_000, mode: "instant" })).rejects.toThrow(
        InstantEvalClassifierUnavailableError,
      );
    });
  });

  describe("given a leg that runs past its own timeout", () => {
    const LONG_INSTANT: InstantEvalJudgeRouteRequest = {
      job: "search",
      tokens: 20_000,
      mode: "instant",
    };

    /** @scenario "A leg past its own timeout is a failed leg, not a stopped page" */
    it("skips as provider unavailable instead of throwing the leg's timeout", async () => {
      const { classify } = harness({ table: timedTable(), decisions: hangUntilAborted });
      const judgement = await classify(LONG_INSTANT);
      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(judgement.routing?.flags).toContain("decision-a_timed_out");
    });

    /** @scenario "A leg past its own timeout is a failed leg, not a stopped page" */
    it("skips when both legs of a pair time out", async () => {
      const { classify } = harness({
        table: timedTable(),
        decisions: hangUntilAborted,
        jev: hangUntilAborted,
      });
      const judgement = await classify(PAIRED);
      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
    });

    /** @scenario "A leg past its own timeout is a failed leg, not a stopped page" */
    it("keeps the legs already paid for billed when the last one times out", async () => {
      const { classify } = harness({
        table: timedTable(["decision-b"]),
        decisions: () => ({ ...instantEvalSkipped("classifier_rate_limited"), inputTokens: 1000 }),
        jev: hangUntilAborted,
      });
      const judgement = await classify(LONG_INSTANT);
      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(judgement.costNanoUsd).toBe(100_000);
      expect(judgement.inputTokens).toBe(1000);
    });

    /** @scenario "A leg past its own timeout is a failed leg, not a stopped page" */
    it("rethrows the caller's own stop", async () => {
      const stop = new AbortController();
      const { classify } = harness({
        decisions: (signal) => {
          setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
          return hangUntilAborted(signal);
        },
      });
      await expect(classify(LONG_INSTANT, [Q], stop.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
    });

    /** @scenario "A leg past its own timeout is a failed leg, not a stopped page" */
    it("does not count the wait on the rate limiter against the provider timeout", async () => {
      const { classify, limiter } = harness({
        table: syntheticRouteTable({ backends: { "decision-b": { kind: "jev", timeoutMs: 40 } } }),
        limiter: MemoryInstantEvalRateLimiter.create({ waitMs: 120 }),
        jev: () => judged(0.2),
      });
      const judgement = await classify({ job: "scenario_judge", tokens: 20_000 });
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.2 }]);
      expect(limiter.permits).toHaveLength(1);
    });
  });

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("never asks the primary again as the escalation's fallback", async () => {
    const { classify, hostedDecisions } = harness({
      table: syntheticRouteTable({
        backends: { "llm-b": { kind: "openai_responses", model: "m", fallbacks: ["decision-a"] } },
      }),
      decisions: () => judged(0.4),
      llm: () => ({
        outcome: "skipped",
        reason: "classifier_failed",
        inputTokens: 0,
        outputTokens: 0,
      }),
    });
    const judgement = await classify(SHORT);
    expect(hostedDecisions.requests).toHaveLength(1);
    expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.4 }]);
  });

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("never sends to a backend switched off at start, even the one an instant entry names", async () => {
    const table = syntheticRouteTable();
    const { classify, hostedDecisions } = harness({
      table: instantEvalJudgeRouteTableWithout({
        table,
        backends: Object.keys(table.backends).filter((name) => name.startsWith("decision-")),
      }),
    });

    await classify({ ...SHORT, mode: "instant" }).catch(() => void 0);
    await classify(SHORT).catch(() => void 0);

    expect(hostedDecisions.requests).toHaveLength(0);
  });

  /** @scenario "Decisions and LLM legs draw on the rate limiter too" */
  it("paces Decisions and every LLM send through the limiter, each kind on its own share", async () => {
    const { classify, limiter } = harness({ decisions: () => judged(0.5) });
    await classify(SHORT, [Q, yesNo("q2", "did the user say thanks")]);
    expect(limiter.permits.map((permit) => permit.tenantId)).toEqual([
      "project-1:decisions",
      "project-1:llm",
      "project-1:llm",
    ]);
    expect(limiter.permits.every((permit) => permit.tokens > 0)).toBe(true);
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("carries the paid legs' spend on a caller's stop during the escalation", async () => {
    const stop = new AbortController();
    const { classify } = harness({
      decisions: () => {
        setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
        return judged(0.4);
      },
      llm: (signal) => hangUntilAborted(signal),
    });
    const error = await classify(SHORT, [Q], stop.signal).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
    expect(error).toMatchObject({ name: "AbortError", inputTokens: 1000, costNanoUsd: 100_000 });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("bills the LLM answers already received when the caller stops mid-escalation", async () => {
    const stop = new AbortController();
    let sends = 0;
    const { classify } = harness({
      decisions: () => judged(0.4),
      llm: (signal) => {
        sends += 1;
        if (sends === 1) return llmSays(true);
        setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
        return hangUntilAborted(signal);
      },
    });
    const both = [Q, yesNo("q2", "is the user confused")];
    const error = await classify(SHORT, both, stop.signal).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
    // decision-a's 1000 tokens, plus the 2000 of the one LLM answer that came back.
    expect(error).toMatchObject({ inputTokens: 3000, costNanoUsd: 100_000 + 2_500_000 });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("bills an LLM answer that arrives after a sibling send stopped", async () => {
    const stop = new AbortController();
    let sends = 0;
    const { classify } = harness({
      decisions: () => judged(0.4),
      llm: (signal) => {
        sends += 1;
        if (sends === 1) {
          setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
          return hangUntilAborted(signal);
        }
        return answeredAfterStop(signal, llmSays(true));
      },
    });
    const both = [Q, yesNo("q2", "is the user confused")];
    const error = await classify(SHORT, both, stop.signal).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
    // decision-a's 1000 tokens, plus the 2000 of the LLM answer that landed after the stop.
    expect(error).toMatchObject({ inputTokens: 3000, costNanoUsd: 100_000 + 2_500_000 });
  });

  /** @scenario "A caller's stop keeps the legs already paid billed" */
  it("bills a pair's leg that answers after the other leg stopped", async () => {
    const stop = new AbortController();
    const { classify } = harness({
      decisions: (signal) => answeredAfterStop(signal, judged(0.9)),
      jev: (signal) => {
        setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
        return hangUntilAborted<InstantEvalJudgement>(signal);
      },
    });
    const error = await classify(PAIRED, [Q], stop.signal).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
    expect(error).toMatchObject({ inputTokens: 1000, costNanoUsd: 100_000 });
  });

  describe("given a text-view plan", () => {
    /** @scenario "A text view the caller did not render judges the full text, flagged" */
    it("judges the full text and names the missing view", async () => {
      const { classify, hostedDecisions } = harness();
      const judgement = await classify({ ...SHORT, inputView: "text" });
      expect(hostedDecisions.requests[0]?.text).toBe("user: late again");
      expect(judgement.routing).toMatchObject({ inputView: "text" });
      expect(judgement.routing?.flags).toContain("text_view_missing");
    });

    /** @scenario "The text view is judged only by a decision model allowed to read it" */
    it("judges the rendered conversation, and escalates on the full trace", async () => {
      const { classify, hostedDecisions, llmJudge } = harness({ decisions: () => judged(0.5) });
      await classify({ ...SHORT, inputView: "text", views: { text: "user: late" } });
      expect(hostedDecisions.requests[0]?.text).toBe("user: late");
      expect(llmJudge.requests[0]?.text).toBe("user: late again");
    });

    /** @scenario "The text view is judged only by a decision model allowed to read it" */
    it("gives a fallback whose kind may not read the view the full trace", async () => {
      const { classify, jevTexts } = harness({ hasDecisions: false, jev: () => judged(0.2) });
      const judgement = await classify({
        job: "search",
        tokens: 20_000,
        mode: "instant",
        inputView: "text",
        views: { text: "user: late" },
      });
      expect(jevTexts).toEqual(["user: late again"]);
      expect(judgement.routing?.flags).toContain("text_view_refused:decision-b");
    });

    /** @scenario "The text view is judged only by a decision model allowed to read it" */
    it("names a refused text view", async () => {
      const { classify } = harness();
      const judgement = await classify({
        ...PAIRED,
        inputView: "text",
        views: { text: "user: late" },
      });
      expect(judgement.routing).toMatchObject({ inputView: "full" });
      expect(judgement.routing?.flags).toContain("text_view_refused");
    });
  });

  /** @scenario "A kind the table does not route takes today's classifier call" */
  it("sends a call with a score the table does not route to the classifier whole, as before", async () => {
    const score: InstantEvalQuestion = {
      id: "s",
      kind: "score",
      instructions: "how polite",
      range: { min: 1, max: 5 },
    };
    const { classify, hostedDecisions, jevCalls } = harness({ jev: () => judged(0.5) });
    const judgement = await classify(SHORT, [Q, score]);
    expect(jevCalls()).toBe(1);
    expect(hostedDecisions.requests).toHaveLength(0);
    expect(judgement.routing).toBeUndefined();
  });

  /** @scenario "A question LangWatch Judge has no slot for is never answered by the classifier" */
  it.each([
    { kind: "score", asked: [rating("s", "how polite")] },
    { kind: "category", asked: [choiceOf("c", "which", ["billing", "other"])] },
    { kind: "score beside a yes or no", asked: [Q, rating("s", "how polite")] },
  ])("calls no model for a $kind LangWatch Judge has no slot for", async ({ asked }) => {
    const { classify, hostedDecisions, llmJudge, jevCalls } = harness();
    const judgement = await classify({ job: "scenario_judge", tokens: 500 }, asked);
    expect(judgement).toMatchObject({ verdicts: [], skippedReason: "classifier_not_configured" });
    expect(jevCalls()).toBe(0);
    expect(hostedDecisions.requests).toHaveLength(0);
    expect(llmJudge.requests).toHaveLength(0);
  });

  describe("given decision-model backends priced with an output rate", () => {
    const OUTPUT_PRICED: InstantEvalJudgeRoutePricing = {
      version: "test-output",
      backends: {
        ...PRICING.backends,
        "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 3 },
        "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 2 },
      },
    };
    const reporting = (probability: number, outputTokens: number): InstantEvalJudgement => ({
      ...judged(probability),
      outputTokens,
    });

    /** @scenario "A decision-model leg is billed for its output tokens too" */
    it("bills a Decisions leg's output tokens at its output rate", async () => {
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => reporting(0.05, 300),
      });
      const judgement = await classify(SHORT);
      // 1000 input x 0.1 + 300 output x 3, in nano-USD per thousand tokens
      expect(judgement.costNanoUsd).toBe(100_000 + 900_000);
    });

    /** @scenario "A decision-model leg is billed for its output tokens too" */
    it("bills both legs' output tokens on a pair, the Jev leg at its own output rate", async () => {
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => reporting(0.05, 300),
        jev: () => reporting(0.9, 50),
      });
      const judgement = await classify(PAIRED);
      // decision-a 1000 x 0.1 + 300 x 3, decision-b 1000 x 0.05 + 50 x 2
      expect(judgement.costNanoUsd).toBe(100_000 + 900_000 + 50_000 + 100_000);
    });

    /** @scenario "A decision-model leg is billed for its output tokens too" */
    it("bills the hosted classifier's output tokens on a kind the table does not route", async () => {
      const { classify } = harness({ pricing: OUTPUT_PRICED, jev: () => reporting(0.5, 40) });
      const judgement = await classify(SHORT, [rating("s", "how polite")]);
      // decision-b is the hosted classifier: 1000 x 0.05 + 40 x 2
      expect(judgement.costNanoUsd).toBe(50_000 + 80_000);
    });

    /** @scenario "A routed cost with no input tokens is still billed" */
    it("carries an output-only leg's cost on a caller's stop during the escalation", async () => {
      const stop = new AbortController();
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => {
          setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
          return { ...judged(0.4, 0), outputTokens: 300 };
        },
        llm: (signal) => hangUntilAborted(signal),
      });
      const error = await classify(SHORT, [Q], stop.signal).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
      expect(error).toMatchObject({ inputTokens: 0, costNanoUsd: 900_000 });
    });

    /** @scenario "A routed judgement carries the output tokens of every paid leg" */
    it("carries both legs' output tokens on a pair, at the same cost", async () => {
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => reporting(0.05, 300),
        jev: () => reporting(0.9, 50),
      });
      const judgement = await classify(PAIRED);
      expect(judgement.inputTokens).toBe(2000);
      expect(judgement.outputTokens).toBe(350);
      expect(judgement.costNanoUsd).toBe(100_000 + 900_000 + 50_000 + 100_000);
    });

    /** @scenario "A stopped routed call bills its paid legs' output tokens too" */
    it("carries the paid legs' output tokens on a caller's stop during the escalation", async () => {
      const stop = new AbortController();
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => {
          setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
          return reporting(0.4, 300);
        },
        llm: (signal) => hangUntilAborted(signal),
      });
      const error = await classify(SHORT, [Q], stop.signal).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
      expect(error).toMatchObject({ inputTokens: 1000, outputTokens: 300, costNanoUsd: 1_000_000 });
    });

    /** @scenario "A decision-model leg is billed for its output tokens too" */
    it("bills a leg whose provider reported output tokens alone", async () => {
      const { classify } = harness({
        pricing: OUTPUT_PRICED,
        decisions: () => ({ ...judged(0.05, 0), outputTokens: 300 }),
      });
      const judgement = await classify(SHORT);
      expect(judgement.costNanoUsd).toBe(900_000);
    });
  });

  /** @scenario "Every judgement a routed call returns carries its cost" */
  it("prices an unrouted call at the hosted classifier's routed rate, so no token bills at zero", async () => {
    const { classify } = harness({ jev: () => judged(0.5, 2000) });
    const score: InstantEvalQuestion = {
      id: "s",
      kind: "score",
      instructions: "how polite",
      range: { min: 1, max: 5 },
    };
    const judgement = await classify(SHORT, [score]);
    // decision-b is the table's hosted-classifier backend: 2000 tokens x 0.05
    expect(judgement.costNanoUsd).toBe(100_000);
  });

  describe("given score and category questions the table routes", () => {
    const table = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
    const noFallbackTable = syntheticRouteTable({
      kinds: SYNTHETIC_KINDS,
      backends: { "decision-a": { kind: "decisions", model: "decision-model-a" } },
    });
    const POLITE = rating("polite", "how polite is the reply, 1 to 5");
    const TOPIC = choiceOf("topic", "which topic is this", ["billing", "shipping", "other"]);
    const scored = (spread?: number): InstantEvalJudgement => ({
      verdicts: [{ questionId: "polite", score: 4.1, ...(spread === undefined ? {} : { spread }) }],
      inputTokens: 1000,
      isTextTruncated: false,
    });
    const labelled = (probabilities: Record<string, number>): InstantEvalJudgement => ({
      verdicts: [{ questionId: "topic", label: "billing", probabilities }],
      inputTokens: 1000,
      isTextTruncated: false,
    });

    /** @scenario "A sure score or category answer stays, by its kind's sureness rule" */
    it("keeps a score whose spread is small against the range, from the kind's default slot", async () => {
      const { classify, llmJudge } = harness({ table, decisions: () => scored(0.3) });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [POLITE]);
      expect(judgement.verdicts).toEqual([{ questionId: "polite", score: 4.1, spread: 0.3 }]);
      expect(judgement.routing).toMatchObject({ slot: "default", escalated: 0 });
      expect(llmJudge.requests).toHaveLength(0);
    });

    /** @scenario "An unsure score or category answer escalates to the LLM leg" */
    it("escalates a widely spread score, or one with no distribution, to the LLM's score", async () => {
      for (const spread of [1.5, undefined]) {
        const { classify, llmJudge } = harness({
          table,
          decisions: () => scored(spread),
          llm: () => ({ outcome: "answered", score: 2, inputTokens: 900, outputTokens: 80 }),
        });
        const judgement = await classify({ job: "llm_judge", tokens: 500 }, [POLITE]);
        expect(judgement.verdicts).toEqual([{ questionId: "polite", score: 2 }]);
        expect(judgement.routing).toMatchObject({ answeredBy: { "llm-a": 1 }, escalated: 1 });
        expect(llmJudge.requests[0]?.question).toEqual(POLITE);
      }
    });

    /** @scenario "An unsure score or category answer escalates to the LLM leg" */
    it("escalates a category whose top two options are close, keeping the LLM's label as certain", async () => {
      const { classify } = harness({
        table,
        decisions: () => labelled({ billing: 0.5, shipping: 0.4, other: 0.1 }),
        llm: () => ({ outcome: "answered", label: "shipping", inputTokens: 900, outputTokens: 80 }),
      });
      const judgement = await classify({ job: "search", tokens: 500 }, [TOPIC]);
      expect(judgement.verdicts).toEqual([
        {
          questionId: "topic",
          label: "shipping",
          probabilities: { billing: 0, shipping: 1, other: 0 },
        },
      ]);
      expect(judgement.routing).toMatchObject({ answeredBy: { "llm-b": 1 }, escalated: 1 });
    });

    /** @scenario "The confident pair keeps the more confident answer" */
    it("keeps the category answer with the wider margin from a pair", async () => {
      const { classify } = harness({
        table,
        decisions: () => labelled({ billing: 0.55, shipping: 0.45 }),
        jev: () => ({
          verdicts: [
            { questionId: "topic", label: "other", probabilities: { other: 0.9, billing: 0.1 } },
          ],
          inputTokens: 1000,
          isTextTruncated: false,
        }),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500, mode: "instant" }, [TOPIC]);
      expect(judgement.verdicts[0]?.label).toBe("other");
      expect(judgement.routing).toMatchObject({ slot: "short", answeredBy: { "decision-b": 1 } });
    });

    /** Answers every question a Decisions request asks, each kind in its own field. */
    const answerAsked = ({
      polite = scored(0.2),
      topic = labelled({ billing: 0.9, other: 0.1 }),
      q = judged(0.05),
    }: Partial<Record<"polite" | "topic" | "q", InstantEvalJudgement>>) => {
      const byId = { polite, topic, q };
      return (asked: readonly InstantEvalQuestion[] = []): InstantEvalJudgement => ({
        verdicts: asked.flatMap((question) => byId[question.id as keyof typeof byId].verdicts),
        inputTokens: 1000,
        isTextTruncated: false,
      });
    };
    const kindsSent = (requests: readonly { questions: readonly InstantEvalQuestion[] }[]) =>
      requests.map((request) => request.questions.map((question) => question.kind).join(","));

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("sends kinds whose plans share a first send once, and merges the verdicts in the order asked", async () => {
      const answer = answerAsked({});
      const { classify, hostedDecisions } = harness({
        table,
        decisions: () => answer(hostedDecisions.requests.at(-1)?.questions),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [TOPIC, Q, POLITE]);
      expect(judgement.verdicts.map((verdict) => verdict.questionId)).toEqual([
        "topic",
        "q",
        "polite",
      ]);
      // Yes or no and the score both start at decision-a, so they share one request.
      expect(kindsSent(hostedDecisions.requests).toSorted()).toEqual(["boolean,score", "category"]);
      // The category's short llm_judge slot pairs with the classifier, paid but not answering it.
      expect(judgement.inputTokens).toBe(3000);
      expect(judgement.routing?.answeredBy).toEqual({ "decision-a": 3 });
    });

    /** @scenario "A routed judgement carries the output tokens of every paid leg" */
    it("sums every paid leg's output tokens across the merged kinds", async () => {
      const answer = answerAsked({});
      const { classify, hostedDecisions } = harness({
        table,
        decisions: () => ({
          ...answer(hostedDecisions.requests.at(-1)?.questions),
          outputTokens: 10,
        }),
        jev: (_signal, asked) => ({ ...answer(asked), outputTokens: 10 }),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [TOPIC, Q, POLITE]);
      const silent = harness({
        table,
        decisions: () => answer(silent.hostedDecisions.requests.at(-1)?.questions),
        jev: (_signal, asked) => answer(asked),
      });
      const before = await silent.classify({ job: "llm_judge", tokens: 500 }, [TOPIC, Q, POLITE]);
      // Three paid sends of 1000 input tokens each, as above, each reporting 10 output tokens.
      expect(judgement.inputTokens).toBe(3000);
      expect(judgement.outputTokens).toBe(30);
      // The same call with no output tokens reported costs the same: these backends price none.
      expect(judgement.costNanoUsd).toBe(before.costNanoUsd);
      expect(judgement.costNanoUsd).toBeGreaterThan(0);
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("escalates each kind from the shared answer by its own rule and threshold", async () => {
      const answer = answerAsked({ polite: scored(1.8) });
      const { classify, hostedDecisions, llmJudge } = harness({
        table,
        decisions: () => answer(hostedDecisions.requests.at(-1)?.questions),
        llm: () => ({ outcome: "answered", score: 2, inputTokens: 900, outputTokens: 80 }),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [Q, POLITE]);
      expect(hostedDecisions.requests).toHaveLength(1);
      expect(llmJudge.requests.map((request) => request.question.id)).toEqual(["polite"]);
      expect(judgement.verdicts).toEqual([
        { questionId: "q", probability: 0.05 },
        { questionId: "polite", score: 2 },
      ]);
      expect(judgement.inputTokens).toBe(1900);
      expect(judgement.routing).toMatchObject({
        answeredBy: { "decision-a": 1, "llm-a": 1 },
        escalated: 1,
      });
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("still splits kinds whose plans start at different backends", async () => {
      // scenario_judge asks yes or no of the classifier alone and a score of Decisions alone.
      const answer = answerAsked({});
      const { classify, hostedDecisions, jevCalls } = harness({
        table,
        decisions: () => answer(hostedDecisions.requests.at(-1)?.questions),
        jev: (_signal, asked) => answer(asked),
      });
      const judgement = await classify({ job: "scenario_judge", tokens: 500 }, [POLITE, Q]);
      expect(kindsSent(hostedDecisions.requests)).toEqual(["score"]);
      expect(jevCalls()).toBe(1);
      expect(judgement.verdicts.map((verdict) => verdict.questionId)).toEqual(["polite", "q"]);
      expect(judgement.inputTokens).toBe(2000);
    });

    /** Decisions answers only the yes-or-no questions of a request, leaving every score out. */
    const answersYesNoOnly = (asked: readonly InstantEvalQuestion[] = []) =>
      answerAsked({})(asked.filter((question) => question.kind === "boolean"));

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("sends a kind the shared send left unanswered to the primary's fallback", async () => {
      const { classify, hostedDecisions, llmJudge, jevCalls } = harness({
        table,
        decisions: () => answersYesNoOnly(hostedDecisions.requests.at(-1)?.questions),
        jev: (_signal, asked) => answerAsked({})(asked),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [Q, POLITE]);
      expect(kindsSent(hostedDecisions.requests)).toEqual(["boolean,score"]);
      expect(jevCalls()).toBe(1);
      expect(llmJudge.requests).toHaveLength(0);
      expect(judgement.verdicts).toEqual([
        { questionId: "q", probability: 0.05 },
        { questionId: "polite", score: 4.1, spread: 0.2 },
      ]);
      expect(judgement.inputTokens).toBe(2000);
      expect(judgement.routing?.flags).toContainEqual(
        expect.stringContaining("fallback:decision-a->decision-b"),
      );
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("escalates a kind the shared send left unanswered as a failed primary", async () => {
      const { classify, hostedDecisions, llmJudge } = harness({
        table: noFallbackTable,
        decisions: () => answersYesNoOnly(hostedDecisions.requests.at(-1)?.questions),
        llm: () => ({ outcome: "answered", score: 2, inputTokens: 900, outputTokens: 80 }),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [Q, POLITE]);
      expect(hostedDecisions.requests).toHaveLength(1);
      expect(llmJudge.requests.map((request) => request.question.id)).toEqual(["polite"]);
      expect(judgement.verdicts).toEqual([
        { questionId: "q", probability: 0.05 },
        { questionId: "polite", score: 2 },
      ]);
      expect(judgement.routing?.flags).toContainEqual(expect.stringContaining("primary_failed"));
    });

    /** @scenario "An LLM leg that fails keeps the primary verdict, flagged" */
    it("keeps an unsure score when the LLM answers nothing readable", async () => {
      const { classify } = harness({
        table,
        decisions: () => scored(1.8),
        llm: () => ({
          outcome: "skipped",
          reason: "classifier_failed",
          inputTokens: 900,
          outputTokens: 80,
        }),
      });
      const judgement = await classify({ job: "llm_judge", tokens: 500 }, [POLITE]);
      expect(judgement.verdicts).toEqual([{ questionId: "polite", score: 4.1, spread: 1.8 }]);
      expect(judgement.routing?.flags).toContain("escalation_failed");
    });
    /** @scenario "A kind the table does not route takes today's classifier call" */
    it("sends a call with a malformed score or category question to the classifier whole", async () => {
      for (const odd of [
        rating("polite", "how polite", { min: 5, max: 1 }),
        rating("polite", "how polite", { min: 0, max: 0.5 }),
        choiceOf("topic", "which", []),
        choiceOf("topic", "which", ["billing", "billing"]),
      ]) {
        const { classify, hostedDecisions, jevCalls } = harness({ table });
        await classify({ job: "llm_judge", tokens: 500 }, [Q, odd]);
        expect(jevCalls()).toBe(1);
        expect(hostedDecisions.requests).toHaveLength(0);
      }
    });

    /** @scenario "The confident pair keeps the more confident answer" */
    it("keeps the score with the smaller spread from a pair", async () => {
      const pairTable = syntheticRouteTable({
        kinds: {
          score: {
            sureness: "spread",
            default: { instant: { primary: "decision-a", pairWith: "decision-b" } },
          },
        },
      });
      const { classify } = harness({
        table: pairTable,
        decisions: () => scored(1.2),
        jev: () => ({
          verdicts: [{ questionId: "polite", score: 2, spread: 0.2 }],
          inputTokens: 1000,
          isTextTruncated: false,
        }),
      });
      const judgement = await classify({ job: "search", tokens: 500 }, [POLITE]);
      expect(judgement.verdicts).toEqual([{ questionId: "polite", score: 2, spread: 0.2 }]);
      expect(judgement.routing?.answeredBy).toEqual({ "decision-b": 1 });
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("skips only the kind whose run threw when another kind answered, keeping its spend", async () => {
      // scenario_judge asks yes or no of the classifier alone and a score of Decisions alone.
      const { classify } = harness({
        table: noFallbackTable,
        decisions: () => {
          throw new Error("socket closed");
        },
        jev: () => judged(0.05),
      });
      const judgement = await classify({ job: "scenario_judge", tokens: 500 }, [POLITE, Q]);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.05 }]);
      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.inputTokens).toBe(1000);
      expect(judgement.routing?.flags).toContain("score:skipped:classifier_failed");
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("keeps the spend of a kind whose run threw after a paid leg", async () => {
      // The score's Decisions primary is paid and skips; its classifier fallback throws.
      const { classify } = harness({
        table,
        decisions: () => ({ ...instantEvalSkipped("classifier_rate_limited"), inputTokens: 1000 }),
        jev: (_signal, asked) => {
          if (asked?.some((question) => question.kind === "score"))
            throw new Error("socket closed");
          return judged(0.05);
        },
      });
      const judgement = await classify({ job: "scenario_judge", tokens: 500 }, [POLITE, Q]);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.05 }]);
      expect(judgement.inputTokens).toBe(2000);
      expect(judgement.routing?.flags).toContain("score:skipped:classifier_failed");
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("skips with the paid kind's spend when no kind answered and another kind threw", async () => {
      const { classify } = harness({
        table: noFallbackTable,
        decisions: () => ({ ...instantEvalSkipped("classifier_rate_limited"), inputTokens: 1000 }),
        jev: () => {
          throw new Error("socket closed");
        },
      });
      const judgement = await classify({ job: "scenario_judge", tokens: 500 }, [POLITE, Q]);
      expect(judgement.verdicts).toEqual([]);
      expect(judgement.skippedReason).toBe("classifier_rate_limited");
      expect(judgement.inputTokens).toBe(1000);
      expect(judgement.routing?.flags).toContain("boolean:skipped:classifier_failed");
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("rethrows when no kind answered, as an unrouted call would", async () => {
      const { classify } = harness({
        table: noFallbackTable,
        decisions: () => {
          throw new Error("socket closed");
        },
        jev: () => {
          throw new Error("socket closed");
        },
      });
      await expect(classify({ job: "scenario_judge", tokens: 500 }, [POLITE, Q])).rejects.toThrow(
        "socket closed",
      );
    });

    /** @scenario "Questions of several kinds in one call are routed per kind and merged in order" */
    it("carries every kind's paid spend on a caller's stop", async () => {
      const stop = new AbortController();
      let booleanAnswered: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => {
        booleanAnswered = resolve;
      });
      // The category pairs with the classifier, the yes or no asks Decisions alone: two sends.
      const { classify, hostedDecisions } = harness({
        table,
        decisions: async (signal) => {
          const asked = hostedDecisions.requests.at(-1)?.questions[0];
          if (asked?.kind === "boolean") {
            booleanAnswered();
            return judged(0.05);
          }
          const hung = hangUntilAborted<InstantEvalJudgement>(signal);
          await answered;
          stop.abort();
          return hung;
        },
        jev: (signal) => hangUntilAborted<InstantEvalJudgement>(signal),
      });
      const error = await classify(
        { job: "llm_judge", tokens: 500 },
        [TOPIC, Q],
        stop.signal,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
      expect((error as InstantEvalJudgeStoppedError).inputTokens).toBe(1000);
    });

    /** @scenario "A caller's stop keeps the legs already paid billed" */
    /** @scenario "A stopped routed call bills its paid legs' output tokens too" */
    it("bills a shared send once when the caller stops during another kind's escalation", async () => {
      const stop = new AbortController();
      const CLEAR = rating("clear", "how clear is the reply, 1 to 5");
      const unsure = (id: string) => ({ questionId: id, score: 3, spread: 1.8 });
      let llmSends = 0;
      // Yes or no (the lead) and two scores share one send; both scores are unsure and escalate.
      const { classify, hostedDecisions } = harness({
        table,
        decisions: () => ({
          verdicts: [{ questionId: "q", probability: 0.05 }, unsure("polite"), unsure("clear")],
          inputTokens: 1000,
          isTextTruncated: false,
        }),
        llm: (signal) => {
          llmSends += 1;
          if (llmSends === 1) {
            return { outcome: "answered", score: 2, inputTokens: 900, outputTokens: 80 };
          }
          setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 5);
          return hangUntilAborted(signal);
        },
      });
      const error = await classify(
        { job: "llm_judge", tokens: 500 },
        [Q, POLITE, CLEAR],
        stop.signal,
      ).catch((caught: unknown) => caught);
      expect(hostedDecisions.requests).toHaveLength(1);
      expect(error).toBeInstanceOf(InstantEvalJudgeStoppedError);
      // The shared send's 1000 tokens once, plus the one LLM score that came back.
      expect(error).toMatchObject({
        inputTokens: 1000 + 900,
        outputTokens: 80,
        costNanoUsd: 100_000 + 1_800_000 + 640_000,
      });
    });
  });
});
