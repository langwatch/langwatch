/**
 * What a refusal means further on in a route: which steps still get the question, which no longer
 * do, and the one reason a call without an answer gives. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalSkipped,
  type InstantEvalJudgeRoutePricing,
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
    "four-d": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 1 },
    "five-e": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 1 },
  },
};
const Q = yesNo("q", "is the user upset");
const Q2 = yesNo("q2", "is the user confused");
const HOW2 = rating("how2", "how confused is the user");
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
const OUTAGE = "classifier_provider_unavailable";
const REFUSED = "classifier_refused";

/** Two decision models and two LLMs on the slots a test gives; a rating may have its own slot. */
function harness({
  slot,
  scoreSlot = slot,
  fallbacks = {},
  isTwoOff = false,
  one = refuses,
  two = refuses,
  three = llmSkips(REFUSED),
  four = llmSkips(REFUSED),
  delayTwo,
  onFive = () => {},
}: {
  slot: Record<string, unknown>;
  scoreSlot?: Record<string, unknown>;
  fallbacks?: Partial<Record<"one-a" | "two-b" | "three-c" | "four-d", string[]>>;
  isTwoOff?: boolean;
  one?: Decide;
  two?: Decide;
  three?: Judge;
  four?: Judge;
  /** Holds the second model's answer back until this settles. */
  delayTwo?: Promise<void>;
  /** The fifth model answers every question, and tells when it is asked. */
  onFive?: () => void;
}) {
  const behind = (name: keyof typeof fallbacks) => ({ fallbacks: fallbacks[name] ?? [] });
  const table = syntheticRouteTable({
    backends: {
      "one-a": { kind: "systemone", model: "model-one", ...behind("one-a") },
      "two-b": { kind: "decisions", model: "model-two", enabled: !isTwoOff, ...behind("two-b") },
      "three-c": { kind: "openai_responses", model: "model-three", ...behind("three-c") },
      "four-d": { kind: "openai_responses", model: "model-four", ...behind("four-d") },
      "five-e": { kind: "decisions", model: "model-five" },
    },
    search: { instant: slot },
    kinds: { score: { sureness: "spread", default: { instant: scoreSlot } } },
  });
  const asked: [model: string, ids: string[]][] = [];
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: async (request) => {
      asked.push([request.model, request.questions.map(({ id }) => id)]);
      if (request.model === "model-one") return one(request);
      if (request.model === "model-five") {
        onFive();
        return answers()(request);
      }
      await delayTwo;
      return two(request);
    },
  });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({
    answer: (request) => {
      asked.push([request.model, [request.question.id]]);
      return (request.model === "model-three" ? three : four)(request);
    },
  });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: undefined,
    hostedDecisions,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create({ waitMs: 0 }),
    logger: { error: vi.fn(), warn: vi.fn() },
  });
  const classify = (questions: InstantEvalQuestion[] = [Q], isGuardrail = false) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions,
      route: {
        job: "search",
        mode: "instant",
        tokens: 500,
        ...(isGuardrail ? { isGuardrail } : {}),
      },
    });
  const modelsAsked = () => asked.map(([model]) => model);
  return { classify, asked, modelsAsked };
}

describe("a refusal further on in a route", () => {
  describe("when several questions get no answer for different reasons", () => {
    const mixed =
      (refusedId: string): Judge =>
      (request) =>
        llmSkips(request.question.id === refusedId ? REFUSED : OUTAGE)(request);

    /** @scenario "The reason a call gives does not depend on the order of its questions" */
    it.each(["q", "q2"])(
      "names the outage of an LLM call, whichever it refused (%s)",
      async (id) => {
        const judgement = await harness({
          slot: { primary: "three-c" },
          three: mixed(id),
        }).classify([Q, Q2]);

        expect(judgement.skippedReason).toBe(OUTAGE);
        expect(judgement.refusedQuestionIds).toEqual([id]);
      },
    );

    /** @scenario "The reason a call gives does not depend on the order of its questions" */
    it("says refused when an LLM refused every one", async () => {
      const judgement = await harness({ slot: { primary: "three-c" } }).classify([Q, Q2]);

      expect(judgement.skippedReason).toBe(REFUSED);
    });

    /** @scenario "The reason a call gives does not depend on the order of its questions" */
    it.each([
      ["first", refuses, down],
      ["second", down, refuses],
    ])("names the outage of a pair whose %s model refused", async (_name, one, two) => {
      const judgement = await harness({
        slot: { primary: "one-a", pairWith: "two-b" },
        one,
        two,
      }).classify();

      expect(judgement.skippedReason).toBe(OUTAGE);
    });

    /** @scenario "The reason a call gives does not depend on the order of its questions" */
    it.each([
      ["yes or no first", [Q, HOW]],
      ["the rating first", [HOW, Q]],
    ])("names the outage of two kinds with their own routes, %s", async (_name, questions) => {
      const judgement = await harness({
        slot: { primary: "one-a" },
        scoreSlot: { primary: "two-b" },
        two: down,
      }).classify(questions);

      expect(judgement.skippedReason).toBe(OUTAGE);
    });
  });

  describe("when two steps share a fallback that refused", () => {
    /** @scenario "A model that refused a question is not asked it again" */
    it("asks that fallback once", async () => {
      const { classify, modelsAsked } = harness({
        slot: { primary: "one-a", escalateTo: "three-c", threshold: 0.3 },
        fallbacks: { "one-a": ["four-d"], "three-c": ["four-d"] },
        one: down,
        three: llmSkips(OUTAGE),
      });

      await classify();

      expect(modelsAsked()).toEqual(["model-one", "model-four", "model-three"]);
    });

    /** @scenario "A model that refused a question is not asked it again" */
    it("asks a shared fallback that was down again, as before", async () => {
      const { classify, modelsAsked } = harness({
        slot: { primary: "one-a", escalateTo: "three-c", threshold: 0.3 },
        fallbacks: { "one-a": ["four-d"], "three-c": ["four-d"] },
        one: down,
        three: llmSkips(OUTAGE),
        four: llmSkips(OUTAGE),
      });

      await classify();

      expect(modelsAsked()).toEqual(["model-one", "model-four", "model-three", "model-four"]);
    });
  });

  describe("when the fallback after the refusal is switched off", () => {
    /** @scenario "A switched-off model leaves the refusal before it as the reason" */
    it("still says refused, and names the question", async () => {
      const { classify, modelsAsked } = harness({
        slot: { primary: "one-a" },
        fallbacks: { "one-a": ["two-b"] },
        isTwoOff: true,
      });

      const judgement = await classify();

      expect(modelsAsked()).toEqual(["model-one"]);
      expect(judgement).toMatchObject({ skippedReason: REFUSED, refusedQuestionIds: ["q"] });
    });
  });

  describe("when two kinds share the first send and one has a later step", () => {
    const plain = { primary: "one-a" };
    const escalating = { primary: "one-a", escalateTo: "three-c", threshold: 0.3 };

    /** @scenario "A refused question goes where its own kind's route sends it" */
    it.each([
      ["the rating has the later step", "q", plain, escalating, [Q, HOW]],
      ["the same, asked the other way round", "q", plain, escalating, [HOW, Q]],
      ["the yes or no has the later step", "how", escalating, plain, [Q, HOW]],
    ])(
      "asks the fallback for the other kind: %s",
      async (_name, id, slot, scoreSlot, questions) => {
        const { classify, asked } = harness({
          slot,
          scoreSlot,
          fallbacks: { "one-a": ["two-b"] },
          one: answers({ refusing: [id] }),
          two: answers(),
        });

        const judgement = await classify(questions);

        expect(asked).toEqual([
          ["model-one", ["q", "how"]],
          ["model-two", [id]],
        ]);
        expect(judgement.verdicts).toHaveLength(2);
        expect(judgement).not.toHaveProperty("refusedQuestionIds");
      },
    );
  });

  describe("when that kind got an answer to another question from the shared send", () => {
    /** @scenario "A refused question goes where its own kind's route sends it" */
    it("still asks its fallback for the refused one alone", async () => {
      const { classify, asked } = harness({
        slot: { primary: "one-a", escalateTo: "three-c", threshold: 0.3 },
        scoreSlot: { primary: "one-a" },
        fallbacks: { "one-a": ["two-b"] },
        one: answers({ refusing: ["how2"] }),
        two: answers(),
      });

      const judgement = await classify([Q, HOW, HOW2]);

      expect(asked).toEqual([
        ["model-one", ["q", "how", "how2"]],
        ["model-two", ["how2"]],
      ]);
      expect(judgement.verdicts.map(({ questionId }) => questionId)).toEqual(["q", "how", "how2"]);
      expect(judgement).not.toHaveProperty("refusedQuestionIds");
    });
  });

  describe("when one model of a pair refuses", () => {
    const pair = {
      slot: { primary: "one-a", pairWith: "two-b" },
      fallbacks: { "one-a": ["five-e"] },
    };

    /** @scenario "A pair's other answer settles a refused question" */
    it("takes the other model's answer and asks no fallback", async () => {
      const { classify, modelsAsked } = harness({ ...pair, two: answers() });

      const judgement = await classify();

      expect(modelsAsked()).toEqual(["model-one", "model-two"]);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
      expect(judgement).not.toHaveProperty("refusedQuestionIds");
    });

    /** @scenario "A pair's other answer settles a refused question" */
    it.each([
      ["is down", down],
      ["refuses too", refuses],
    ])("asks the fallback once when the other model %s", async (_name, two) => {
      const { classify, modelsAsked } = harness({ ...pair, two });

      const judgement = await classify();

      expect(modelsAsked()).toEqual(["model-one", "model-two", "model-five"]);
      expect(judgement.verdicts).toEqual([{ questionId: "q", probability: 0.9 }]);
    });

    /** @scenario "A pair's other answer settles a refused question" */
    it("does not wait for the other model on a guardrail", async () => {
      let release = () => {};
      const delayTwo = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { classify, modelsAsked } = harness({
        ...pair,
        two: answers(),
        onFive: () => release(),
        delayTwo,
      });

      const judgement = await classify([Q], true);

      expect(modelsAsked()).toEqual(["model-one", "model-two", "model-five"]);
      expect(judgement.verdicts).toHaveLength(1);
    });
  });
});
