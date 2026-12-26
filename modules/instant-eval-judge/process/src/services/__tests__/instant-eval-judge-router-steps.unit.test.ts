/**
 * A route entry of up to three steps, each with its own confidence cut: who is asked what, which
 * answer stands when a step fails, what is billed, and a guardrail's time. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalSkipped,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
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
import type { InstantEvalDecisionModelAnswer } from "../../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalHostedDecisionsRequest } from "../../channels/instant-eval-hosted-decisions.channel.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeRequest,
} from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeGuardrailTriesService } from "../instant-eval-judge-guardrail-tries.service.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "one-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 },
    "two-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 },
    "three-c": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
  },
};
/** Nano-USD of one answer: 1,000 tokens in, and 100 out on the last step. */
const COST = { first: 100_000, second: 1_000_000, third: 2_800_000 };
const DIRECT: InstantEvalJudgeRouteRequest = { job: "search", tokens: 500 };
const GUARDRAIL: InstantEvalJudgeRouteRequest = { ...DIRECT, isGuardrail: true };
const Q = yesNo("q", "is the user upset");
const Q2 = yesNo("q2", "is the user confused");

type Decide = (
  request: InstantEvalHostedDecisionsRequest,
  signal?: AbortSignal,
) => InstantEvalDecisionModelAnswer | Promise<InstantEvalDecisionModelAnswer>;
type Judge = (
  request: InstantEvalLlmJudgeRequest,
  signal?: AbortSignal,
) => InstantEvalLlmJudgeAnswer | Promise<InstantEvalLlmJudgeAnswer>;

/** Every yes or no search call takes the three steps; the timeouts and cuts are made up. */
function stepsTable(backend: Record<string, unknown> = {}): InstantEvalJudgeRouteTable {
  const steps = [
    { backend: "one-a", threshold: 0.3 },
    { backend: "two-b", threshold: 0.6 },
    { backend: "three-c" },
  ];
  return syntheticRouteTable({
    backends: {
      "one-a": { kind: "systemone", model: "model-one", timeoutMs: 1_000, ...backend },
      "two-b": { kind: "decisions", model: "model-two", timeoutMs: 1_500, ...backend },
      "three-c": { kind: "openai_responses", model: "model-three", timeoutMs: 8_000, ...backend },
    },
    search: { instant: { steps } },
  });
}

/** One probability for every question a decision model is asked. */
const says =
  (probability: number): Decide =>
  ({ questions }) => ({
    verdicts: questions.map(({ id }) => ({ questionId: id, probability })),
    inputTokens: 1_000,
    isTextTruncated: false,
  });
const down: Decide = () => instantEvalSkipped("classifier_provider_unavailable");
const llmSays =
  (verdict: boolean): Judge =>
  () => ({ outcome: "answered", verdict, inputTokens: 1_000, outputTokens: 100 });
const llmDown: Judge = () => ({
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
});
/** The backend's own answer after `ms`. */
const late =
  (ms: number, decide: Decide): Decide =>
  async (request) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return decide(request);
  };

function harness({
  first = says(0.55),
  second = says(0.6),
  third = llmSays(true),
  table = stepsTable(),
}: { first?: Decide; second?: Decide; third?: Judge; table?: InstantEvalJudgeRouteTable } = {}) {
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: (request, signal) =>
      (request.model === "model-one" ? first : second)(request, request.stop ?? signal),
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({ answer: third });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create(),
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const classify = (
    route: InstantEvalJudgeRouteRequest = DIRECT,
    questions: InstantEvalQuestion[] = [Q],
  ) => router.classify({ projectId: "project-1", text: "user: late again", questions, route });
  const asked = () => [
    ...hostedDecisions.requests.map(({ model }) => model),
    ...llmJudge.requests.map(({ model }) => model),
  ];
  return { classify, asked, hostedDecisions, llmJudge };
}

describe("a route of three steps", () => {
  describe("when a step answers surely", () => {
    /** @scenario "An answer stays at the first step that is sure of it" */
    it("asks nothing after a sure first answer", async () => {
      const { classify, asked } = harness({ first: says(0.9) });

      const judgement = await classify();

      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
      expect(judgement.costNanoUsd).toBe(COST.first);
      expect(judgement.routing).toMatchObject({ answeredBy: { "one-a": 1 }, escalated: 0 });
      expect(asked()).toEqual(["model-one"]);
    });

    /** @scenario "An answer stays at the first step that is sure of it" */
    it("asks nothing after a sure second answer, and bills both", async () => {
      const { classify, asked } = harness({ second: says(0.05) });

      const judgement = await classify();

      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.05 }]);
      expect(judgement.costNanoUsd).toBe(COST.first + COST.second);
      expect(judgement.routing).toMatchObject({ answeredBy: { "two-b": 1 }, escalated: 1 });
      expect(asked()).toEqual(["model-one", "model-two"]);
    });
  });

  describe("when the first two steps are unsure", () => {
    /** @scenario "A route passes an uncertain answer on more than once" */
    it("takes the last step's answer and bills every step", async () => {
      const { classify, asked } = harness();

      const judgement = await classify();

      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 1 }]);
      expect(judgement.costNanoUsd).toBe(COST.first + COST.second + COST.third);
      expect(judgement.inputTokens).toBe(3_000);
      expect(judgement.routing).toMatchObject({ answeredBy: { "three-c": 1 }, escalated: 1 });
      expect(asked()).toEqual(["model-one", "model-two", "model-three"]);
    });

    /** @scenario "A step is asked only the questions the steps before it were unsure of" */
    it("passes on only the questions still unsure", async () => {
      const { classify, hostedDecisions, llmJudge } = harness({
        first: ({ questions }) => ({
          verdicts: questions.map(({ id }) => ({
            questionId: id,
            probability: id === "q" ? 0.99 : 0.5,
          })),
          inputTokens: 1_000,
          isTextTruncated: false,
        }),
      });

      const judgement = await classify(DIRECT, [Q, Q2]);

      expect(judgement.verdicts).toEqual([
        { questionId: "q", probability: 0.99 },
        { questionId: "q2", probability: 1 },
      ]);
      expect(hostedDecisions.requests[1]?.questions.map(({ id }) => id)).toEqual(["q2"]);
      expect(llmJudge.requests.map(({ question }) => question.id)).toEqual(["q2"]);
    });
  });

  describe("when a step fails", () => {
    /** @scenario "A step that fails or runs out of time leaves its questions to the next" */
    it("asks the second step, and holds its answer to its own cut", async () => {
      const sure = harness({ first: down, second: says(0.9) });
      expect(await sure.classify()).toMatchObject({ verdicts: [{ probability: 0.9 }] });
      expect(sure.asked()).toEqual(["model-one", "model-two"]);

      // 0.7 passes the first step's cut and not the second's.
      const unsure = harness({ first: down, second: says(0.7) });
      expect(await unsure.classify()).toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(unsure.asked()).toEqual(["model-one", "model-two", "model-three"]);
    });

    /** @scenario "A step that fails or runs out of time leaves its questions to the next" */
    it("asks the last step when the second fails, whatever the first said", async () => {
      const { classify, asked } = harness({ second: down, third: llmSays(false) });

      expect(await classify()).toMatchObject({ verdicts: [{ probability: 0 }] });
      expect(asked()).toEqual(["model-one", "model-two", "model-three"]);
    });

    /** @scenario "When the last step gives no answer the latest answer stands" */
    it("keeps the second step's answer, else the first's, and flags it", async () => {
      const second = await harness({ third: llmDown }).classify();
      expect(second.verdicts).toEqual([{ questionId: "q", probability: 0.6 }]);
      expect(second.routing?.flags).toContain("escalation_failed");

      const first = await harness({ second: down, third: llmDown }).classify();
      expect(first.verdicts).toEqual([{ questionId: "q", probability: 0.55 }]);
      expect(first.routing?.flags).toContain("escalation_failed");
    });

    /** @scenario "When no step answers the call is skipped, never guessed" */
    it("gives no verdict when every step fails", async () => {
      const { classify, asked } = harness({ first: down, second: down, third: llmDown });

      expect(await classify()).toMatchObject({
        verdicts: [],
        skippedReason: "classifier_provider_unavailable",
      });
      expect(asked()).toHaveLength(3);
    });
  });

  describe("when a backend retries a refusal", () => {
    const refusedOnce = <T>(refusal: T, answer: T) => {
      let sends = 0;
      return () => (sends++ === 0 ? refusal : answer);
    };

    /** @scenario "A backend sends a refused call once more when its table entry says so" */
    it("sends a refused decision call once more before the next step", async () => {
      const refusal = {
        ...instantEvalSkipped("classifier_rate_limited"),
        isRetryable: true as const,
      };
      const next = refusedOnce<InstantEvalDecisionModelAnswer>(refusal, {
        verdicts: [{ questionId: "q", probability: 0.9 }],
        inputTokens: 1_000,
        isTextTruncated: false,
      });
      const { classify, asked } = harness({ first: next, table: stepsTable({ retries: 1 }) });

      expect(await classify()).toMatchObject({ verdicts: [{ probability: 0.9 }] });
      expect(asked()).toEqual(["model-one", "model-one"]);
    });

    /** @scenario "A backend sends a refused call once more when its table entry says so" */
    it("sends a refused LLM call once more, on what is left of its time", async () => {
      const next = refusedOnce<InstantEvalLlmJudgeAnswer>(
        {
          outcome: "skipped",
          reason: "classifier_provider_unavailable",
          isRetryable: true,
          inputTokens: 0,
          outputTokens: 0,
        },
        { outcome: "answered", verdict: true, inputTokens: 1_000, outputTokens: 100 },
      );
      const { classify, llmJudge } = harness({ third: next, table: stepsTable({ retries: 1 }) });

      expect(await classify()).toMatchObject({ verdicts: [{ probability: 1 }] });
      expect(llmJudge.requests).toHaveLength(2);
      expect(llmJudge.requests[1]!.timeoutMs).toBeLessThanOrEqual(8_000);
    });

    /** @scenario "A backend sends a refused call once more when its table entry says so" */
    it("sends once where the table names no retry", async () => {
      const refusal: Decide = () => ({
        ...instantEvalSkipped("classifier_rate_limited"),
        isRetryable: true,
      });
      const { classify, asked } = harness({ first: refusal, second: says(0.9) });

      await classify();
      expect(asked()).toEqual(["model-one", "model-two"]);
    });
  });

  describe("when a backend is told to read every yes or no question as a search", () => {
    /** @scenario "A backend can judge an evaluator's yes or no question with the search prompt" */
    it("sends the search prompt for an evaluator's question", async () => {
      const steps = [{ backend: "one-a", threshold: 0.3 }, { backend: "three-c" }];
      const table = (yesNoAsSearch: boolean) =>
        syntheticRouteTable({
          backends: {
            "one-a": { kind: "systemone", model: "model-one" },
            "three-c": { kind: "openai_responses", model: "model-three", yesNoAsSearch },
          },
          llmJudge: { instant: { steps } },
        });
      for (const [yesNoAsSearch, job] of [
        [true, "search"],
        [false, "llm_judge"],
      ] as const) {
        const { classify, llmJudge } = harness({ table: table(yesNoAsSearch) });
        await classify({ job: "llm_judge", mode: "instant" });
        expect(llmJudge.requests.map((request) => request.job)).toEqual([job]);
      }
    });
  });
});

describe("a guardrail on a route of three steps", () => {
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

  const slow = { timeoutMs: 120_000 };
  const hangs = (_request: unknown, signal?: AbortSignal) => hangUntilAborted<never>(signal);
  /** The LLM leg's own timeout, as its channel applies it. */
  const llmTimesOut: Judge = ({ timeoutMs }) =>
    new Promise((resolve) =>
      setTimeout(
        () =>
          resolve({
            outcome: "skipped",
            reason: "classifier_provider_unavailable",
            isTimedOut: true,
            inputTokens: 0,
            outputTokens: 0,
          }),
        timeoutMs,
      ),
    );

  /** @scenario "A guardrail takes every step of its route within its 12 seconds" */
  it("asks the same three steps as the check run directly, and answers alike", async () => {
    const guardrail = harness();
    const direct = harness();

    expect(await guardrail.classify(GUARDRAIL)).toEqual(await direct.classify(DIRECT));
    expect(guardrail.asked()).toEqual(["model-one", "model-two", "model-three"]);
  });

  /** @scenario "A guardrail takes every step of its route within its 12 seconds" */
  it("ends a hanging first step at 5 seconds and the second at 6, then asks the third", async () => {
    const { classify, asked, llmJudge } = harness({
      first: hangs,
      second: hangs,
      table: stepsTable(slow),
    });

    const judgement = classify(GUARDRAIL);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(asked()).toEqual(["model-one"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toEqual(["model-one", "model-two"]);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(judgement).resolves.toMatchObject({ verdicts: [{ probability: 1 }] });
    expect(llmJudge.requests).toHaveLength(1);
  });

  /** @scenario "A guardrail returns its latest answer when time runs out before the last step" */
  it("gives the third step only what is left until 9 seconds", async () => {
    const { classify, llmJudge } = harness({
      first: hangs,
      second: late(900, says(0.6)),
      third: llmTimesOut,
      table: stepsTable(slow),
    });

    const judgement = classify(GUARDRAIL);
    await vi.advanceTimersByTimeAsync(9_000);

    expect((await judgement).verdicts).toEqual([{ questionId: "q", probability: 0.6 }]);
    expect(llmJudge.requests[0]?.timeoutMs).toBe(3_100);
  });

  /** @scenario "A guardrail returns its latest answer when time runs out before the last step" */
  it("starts no third step with under 2.5 seconds left, unless nothing has answered", () => {
    const table = stepsTable(slow);
    const steps = table.routes.search.short!.instant!.steps;
    const plan = { fallbacks: {}, firstSendLimitMs: 5_000, gate: undefined, steps };
    const tries = InstantEvalJudgeGuardrailTriesService.create({ plan, table } as never);

    vi.advanceTimersByTime(6_500);
    expect(tries.isStepLeft({ at: 2, isAnswerKept: true })).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tries.isStepLeft({ at: 2, isAnswerKept: true })).toBe(false);
    expect(tries.isStepLeft({ at: 2, isAnswerKept: false })).toBe(true);
  });

  /** @scenario "A guardrail returns its latest answer when time runs out before the last step" */
  it("returns the second answer when the third step has given none at 9 seconds", async () => {
    const { classify, llmJudge } = harness({
      first: late(2_000, says(0.55)),
      second: late(2_000, says(0.6)),
      third: llmTimesOut,
      table: stepsTable(slow),
    });

    const judgement = classify(GUARDRAIL);
    await vi.advanceTimersByTimeAsync(9_000);

    const answer = await judgement;
    expect(answer.verdicts).toEqual([{ questionId: "q", probability: 0.6 }]);
    expect(answer).not.toHaveProperty("skippedReason");
    expect(answer.routing?.flags).toContain("escalation_failed");
    expect(llmJudge.requests[0]?.timeoutMs).toBe(5_000);
  });

  /** @scenario "A guardrail with no answer from any step is not judged" */
  it("is skipped as timed out at 12 seconds when no step answers", async () => {
    const settled = vi.fn();
    const { classify, asked } = harness({
      first: hangs,
      second: hangs,
      third: hangs,
      table: stepsTable(slow),
    });

    const judgement = classify(GUARDRAIL).finally(settled);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(judgement).resolves.toMatchObject({
      verdicts: [],
      skippedReason: "classifier_timed_out",
    });
    expect(asked()).toHaveLength(3);
  });
});
