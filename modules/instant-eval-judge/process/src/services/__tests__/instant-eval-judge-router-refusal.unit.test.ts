/**
 * A model that declines to judge a text: the next model is asked exactly as after a failure, and
 * the refusal is counted under the model that gave it, apart from an outage. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalSkipped,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  rating,
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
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
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "one-a": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 },
    "two-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 },
    "three-c": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 1 },
  },
};
const Q = yesNo("q", "is the user upset");
const Q2 = yesNo("q2", "is the user confused");
const HOW = rating("how", "how upset is the user");

type Decide = (request: InstantEvalHostedDecisionsRequest) => InstantEvalDecisionModelAnswer;
type Judge = (request: InstantEvalLlmJudgeRequest) => InstantEvalLlmJudgeAnswer;

/** A sure answer to each question, and a refusal of those named in `refusing`. */
const answers =
  ({ refusing = [] }: { refusing?: readonly string[] } = {}): Decide =>
  ({ questions }) => {
    const ids = questions.map(({ id }) => id).filter((id) => refusing.includes(id));
    const judged = questions.filter(({ id }) => !refusing.includes(id));
    return {
      verdicts: judged.map(({ id, kind }) =>
        kind === "score"
          ? { questionId: id, score: 4, spread: 0 }
          : { questionId: id, probability: 0.9 },
      ),
      ...(ids.length > 0 ? { refusedQuestionIds: ids } : {}),
      ...(judged.length === 0 ? { skippedReason: "classifier_refused" as const } : {}),
      inputTokens: 1_000,
      isTextTruncated: false,
    };
  };
const refuses = answers({ refusing: ["q", "q2", "how"] });
const down: Decide = () => instantEvalSkipped("classifier_provider_unavailable");
const llmSkips =
  (reason: "classifier_refused" | "classifier_provider_unavailable", inputTokens = 0): Judge =>
  () => ({ outcome: "skipped", reason, inputTokens, outputTokens: 0 });
const llmRefuses = llmSkips("classifier_refused", 1_000);

/** Three models, each asked only when the one before it gave no answer. */
function harness({
  first = refuses,
  second = refuses,
  third = llmRefuses,
  isEscalating = false,
}: {
  first?: Decide;
  second?: Decide;
  third?: Judge;
  /** The last model is a later step, and the second the first one's only fallback. */
  isEscalating?: boolean;
} = {}) {
  const later = isEscalating ? { escalateTo: "three-c", threshold: 0.3 } : {};
  const slot = { instant: { primary: "one-a", ...later } };
  const table = syntheticRouteTable({
    backends: {
      "one-a": {
        kind: "systemone",
        model: "model-one",
        retries: 1,
        fallbacks: isEscalating ? ["two-b"] : ["two-b", "three-c"],
      },
      "two-b": { kind: "decisions", model: "model-two", retries: 1 },
      "three-c": { kind: "openai_responses", model: "model-three", retries: 1 },
    },
    search: slot,
    kinds: { score: { sureness: "spread", default: slot } },
  });
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: (request) => (request.model === "model-one" ? first : second)(request),
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({ answer: third });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create({ waitMs: 0 }),
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const classify = (
    questions: InstantEvalQuestion[] = [Q],
    route: Partial<InstantEvalJudgeRouteRequest> = {},
  ) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions,
      route: { job: "search", mode: "instant", tokens: 500, ...route },
    });
  const asked = () => [
    ...hostedDecisions.requests.map(({ model }) => model),
    ...llmJudge.requests.map(({ model }) => model),
  ];
  const sentTo = (model: string) =>
    hostedDecisions.requests
      .filter((request) => request.model === model)
      .map(({ questions }) => questions.map(({ id }) => id));
  return { classify, asked, sentTo };
}

describe("a route whose model refuses the text", () => {
  describe("when the next model judges it", () => {
    /** @scenario "A refusal goes on to the next model like any failed answer" */
    it("asks each model once and returns the answer, as after an outage", async () => {
      const refused = harness({ second: answers() });
      const failed = harness({ first: down, second: answers() });

      const afterRefusal = await refused.classify();
      const afterOutage = await failed.classify();

      expect(afterRefusal.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
      expect(afterRefusal.verdicts).toEqual(afterOutage.verdicts);
      expect(refused.asked()).toEqual(["model-one", "model-two"]);
      expect(refused.asked()).toEqual(failed.asked());
      expect(afterRefusal.skippedReason).toBeUndefined();
      expect(afterRefusal.refusedQuestionIds).toBeUndefined();
    });

    /** @scenario "A refusal goes on to the next model like any failed answer" */
    it("bills the tokens the refusal used", async () => {
      const judgement = await harness({ second: answers() }).classify();

      expect(judgement.inputTokens).toBe(2_000);
      expect(judgement.costNanoUsd).toBe(2_000_000);
    });

    /** @scenario "A refusal goes on to the next model like any failed answer" */
    it("goes past two refusals to the last model", async () => {
      const { classify, asked } = harness({
        third: () => ({ outcome: "answered", verdict: true, inputTokens: 1_000, outputTokens: 0 }),
      });

      expect(await classify()).toMatchObject({
        verdicts: [{ questionId: "q", probability: 1 }],
        routing: { refused: { "one-a": 1, "two-b": 1 } },
      });
      expect(asked()).toEqual(["model-one", "model-two", "model-three"]);
    });
  });

  describe("when it refuses one question and answers the other", () => {
    /** @scenario "Only the questions a model refused go on to the next one" */
    it("asks the next model the refused question alone", async () => {
      const { classify, sentTo } = harness({
        first: answers({ refusing: ["q2"] }),
        second: answers(),
      });

      const judgement = await classify([Q, Q2]);

      expect(judgement.verdicts.map(({ questionId }) => questionId)).toEqual(["q", "q2"]);
      expect(sentTo("model-two")).toEqual([["q2"]]);
      expect(judgement.routing).toMatchObject({ refused: { "one-a": 1 } });
      expect(judgement.routing?.flags).toContain("one-a_partial:classifier_refused");
    });

    /** @scenario "Only the questions a model refused go on to the next one" */
    it("does the same for a send two kinds of question share", async () => {
      const { classify, sentTo } = harness({
        first: answers({ refusing: ["how"] }),
        second: answers(),
      });

      const judgement = await classify([Q, HOW]);

      expect(sentTo("model-one")).toEqual([["q", "how"]]);
      expect(sentTo("model-two")).toEqual([["how"]]);
      expect(judgement.verdicts.map(({ questionId }) => questionId)).toEqual(["q", "how"]);
      expect(judgement.refusedQuestionIds).toBeUndefined();
      expect(judgement.routing).toMatchObject({ refused: { "one-a": 1 } });
    });

    /** @scenario "Only the questions a model refused go on to the next one" */
    it("leaves the refused question to a later step, where the route has one", async () => {
      const { classify, asked } = harness({
        first: answers({ refusing: ["q2"] }),
        third: () => ({ outcome: "answered", verdict: true, inputTokens: 1_000, outputTokens: 0 }),
        isEscalating: true,
      });

      const judgement = await classify([Q, Q2]);

      expect(asked()).toEqual(["model-one", "model-three"]);
      expect(judgement.verdicts).toEqual([
        { questionId: "q", probability: 0.9 },
        { questionId: "q2", probability: 1 },
      ]);
    });

    /** @scenario "A refusal is counted by model, apart from an outage" */
    it("flags a kind whose every question of the shared send was refused", async () => {
      const { classify, sentTo } = harness({
        first: answers({ refusing: ["how"] }),
        second: answers(),
        isEscalating: true,
      });

      const { routing } = await classify([Q, HOW]);

      expect(sentTo("model-two")).toEqual([["how"]]);
      expect(routing?.refused).toEqual({ "one-a": 1 });
      expect(routing?.flags).toContainEqual(
        expect.stringContaining("one-a_failed:classifier_refused"),
      );
    });
  });

  describe("when another model of the route is down", () => {
    /** @scenario "A refusal is counted by model, apart from an outage" */
    it("counts the refusal alone, and names each reason in its flag", async () => {
      const { routing } = await harness({
        second: down,
        third: llmSkips("classifier_provider_unavailable"),
      }).classify([Q, Q2]);

      expect(routing?.refused).toEqual({ "one-a": 2 });
      expect(routing?.flags).toEqual(
        expect.arrayContaining([
          "one-a_failed:classifier_refused",
          "two-b_failed:classifier_provider_unavailable",
        ]),
      );
    });

    /** @scenario "A refusal is counted by model, apart from an outage" */
    it("counts nothing when every model is only down", async () => {
      const judgement = await harness({
        first: down,
        second: down,
        third: llmSkips("classifier_provider_unavailable"),
      }).classify();

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(judgement.routing).not.toHaveProperty("refused");
      expect(judgement).not.toHaveProperty("refusedQuestionIds");
    });

    /** @scenario "When every model refuses, the judgement says the text was refused" */
    it("reads as unavailable when the last model asked was down", async () => {
      const judgement = await harness({
        third: llmSkips("classifier_provider_unavailable"),
      }).classify();

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
    });
  });

  describe("when every model refuses", () => {
    /** @scenario "When every model refuses, the judgement says the text was refused" */
    it("is skipped as refused, with what each model refused", async () => {
      const judgement = await harness().classify([Q, Q2]);

      expect(judgement).toMatchObject({
        verdicts: [],
        skippedReason: "classifier_refused",
        routing: { refused: { "one-a": 2, "two-b": 2, "three-c": 2 } },
      });
      expect(judgement.refusedQuestionIds).toEqual(["q", "q2"]);
    });

    /** @scenario "When every model refuses, the judgement says the text was refused" */
    it("names the one question left without a verdict beside the answered one", async () => {
      const judgement = await harness({ first: answers({ refusing: ["q2"] }) }).classify([Q, Q2]);

      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
      expect(judgement.refusedQuestionIds).toEqual(["q2"]);
      expect(judgement.skippedReason).toBeUndefined();
    });
  });

  describe("when the call is a guardrail", () => {
    /** @scenario "A guardrail goes on past a model that refuses the text" */
    it("asks the next model, as a check run directly does", async () => {
      const { classify, asked } = harness({ second: answers() });

      const judgement = await classify([Q], { isGuardrail: true });

      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
      expect(judgement.routing).toMatchObject({ refused: { "one-a": 1 } });
      expect(asked()).toEqual(["model-one", "model-two"]);
    });

    /** @scenario "A guardrail goes on past a model that refuses the text" */
    it("is skipped as refused when every model refuses, never passed", async () => {
      const judgement = await harness().classify([Q], { isGuardrail: true });

      expect(judgement).toMatchObject({ verdicts: [], skippedReason: "classifier_refused" });
    });
  });
});
