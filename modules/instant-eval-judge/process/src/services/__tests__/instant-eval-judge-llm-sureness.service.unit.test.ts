/**
 * The router with an LLM primary: how sure it says it is decides the escalation, only the answers
 * the router compares are asked for it, and no verdict carries it. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  instantEvalJudgeRouteTableSchema,
  instantEvalSkipped,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalJudgement,
  type InstantEvalJudgeRouteEntry,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import {
  choiceOf,
  gatedRouteTable,
  rating,
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import type { InstantEvalHostedDecisionsRequest } from "../../channels/instant-eval-hosted-decisions.channel.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeRequest,
} from "../../channels/instant-eval-llm-judge.channel.ts";
import { InstantEvalJudgeRouterService } from "../instant-eval-judge-router.service.ts";

const UPSET = yesNo("upset", "is the user upset");
const POLITE = rating("polite", "how polite is the reply, 1 to 5");
const TOPIC = choiceOf("topic", "which topic is this", ["billing", "shipping"]);

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "gate-a": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 },
    "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "llm-a": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
    "llm-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
    "llm-c": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
  },
};

/** The LLM first, a second LLM when its sureness is under 0.6, for every kind. */
const LLM_FIRST = { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 };

function tableOf(
  entry: InstantEvalJudgeRouteEntry,
  backends: Record<string, unknown> = {},
): InstantEvalJudgeRouteTable {
  const base = syntheticRouteTable({
    backends: { "decision-c": { kind: "decisions", model: "decision-model-c" }, ...backends },
  });
  const slot = { instant: entry, balanced: entry };
  const kind = { default: slot, routes: {} };
  return instantEvalJudgeRouteTableSchema.parse({
    ...base,
    routes: {
      ...base.routes,
      search: { short: slot, medium: slot, long: slot, arithmetic: slot },
    },
    kinds: { score: { sureness: "spread", ...kind }, category: { sureness: "margin", ...kind } },
  });
}

type Said = { verdict: boolean } | { score: number } | { label: string };

const says = (said: Said, statedPercent?: number): InstantEvalLlmJudgeAnswer => ({
  outcome: "answered",
  ...said,
  ...(statedPercent === undefined ? {} : { statedPercent }),
  inputTokens: 2000,
  outputTokens: 100,
});

const DOWN: InstantEvalLlmJudgeAnswer = {
  outcome: "skipped",
  reason: "classifier_provider_unavailable",
  inputTokens: 0,
  outputTokens: 0,
};

const DECISIONS_DOWN: InstantEvalJudgement = {
  ...instantEvalSkipped("classifier_provider_unavailable"),
  inputTokens: 0,
};

type DecisionsAsk = Readonly<{ model: string; ids: readonly string[] }>;

function harness({
  table = tableOf(LLM_FIRST),
  llm,
  classifierScore = 0,
  decisions = DECISIONS_DOWN,
}: {
  table?: InstantEvalJudgeRouteTable;
  llm: (request: InstantEvalLlmJudgeRequest) => InstantEvalLlmJudgeAnswer;
  /** What the gate rates every question. */
  classifierScore?: number;
  /** What a decision model answers; it is down by default. */
  decisions?: InstantEvalJudgement | ((ask: DecisionsAsk) => InstantEvalJudgement);
}) {
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({ answer: llm });
  const decisionsAskOf = ({ model, questions }: InstantEvalHostedDecisionsRequest) => ({
    model,
    ids: questions.map(({ id }) => id),
  });
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: (request) =>
      typeof decisions === "function" ? decisions(decisionsAskOf(request)) : decisions,
  });
  const router = InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: MemoryInstantEvalClassifierChannel.create({
      answer: async ({ questions }) => ({
        verdicts: questions.map(({ id }) => ({ questionId: id, score: classifierScore })),
        inputTokens: 10,
        isTextTruncated: false,
      }),
    }),
    hostedDecisions,
    llmJudge,
    limiter: MemoryInstantEvalRateLimiter.create(),
  });
  const classify = (
    questions: InstantEvalQuestion[],
    costCeiling?: InstantEvalJudgeCostCeiling,
    isGuardrail = false,
  ) =>
    router.classify({
      projectId: "project-1",
      text: "user: late again",
      questions,
      route: { job: "search", tokens: 500, ...(isGuardrail ? { isGuardrail } : {}) },
      ...(costCeiling ? { costCeiling } : {}),
    });
  const asked = () =>
    llmJudge.requests.map(({ model, question, asksSureness }) => ({
      model,
      id: question.id,
      asksSureness,
    }));
  const decisionsAsked = () => hostedDecisions.requests.map(decisionsAskOf);
  return { classify, asked, decisionsAsked, llmJudge };
}

/** A judgement without the time each leg took, which real time decides. */
const withoutLegTimes = (judgement: InstantEvalJudgement) => ({
  ...judgement,
  routing: { ...judgement.routing, legMs: undefined },
});

/** The first model says `first`, the second `second`. */
const inTurn =
  (first: InstantEvalLlmJudgeAnswer, second: InstantEvalLlmJudgeAnswer) =>
  ({ model }: InstantEvalLlmJudgeRequest) =>
    model === "llm-model-a" ? first : second;

describe("InstantEvalJudgeRouterService with an LLM primary that escalates", () => {
  describe("when the primary says it is less sure than the threshold", () => {
    /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
    it("answers with the escalation on the full text and bills both calls", async () => {
      const { classify, asked, llmJudge } = harness({
        llm: inTurn(says({ verdict: true }, 79), says({ verdict: false })),
      });

      const judgement = await classify([UPSET]);

      expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0 }]);
      expect(judgement.routing).toMatchObject({ answeredBy: { "llm-b": 1 }, escalated: 1 });
      expect(asked()).toEqual([
        { model: "llm-model-a", id: "upset", asksSureness: true },
        { model: "llm-model-b", id: "upset", asksSureness: undefined },
      ]);
      expect(llmJudge.requests[1]?.text).toBe("user: late again");
      // llm-a 2000 x 2 + 100 x 8, llm-b 2000 x 1 + 100 x 5, in nano-USD per thousand tokens
      expect(judgement.costNanoUsd).toBe(4_800_000 + 2_500_000);
      expect(judgement.inputTokens).toBe(4000);
    });

    /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
    it("escalates a score and a category by the same number", async () => {
      const { classify } = harness({
        llm: ({ model, question }) => {
          const isFirst = model === "llm-model-a";
          return question.kind === "score"
            ? says({ score: isFirst ? 2 : 4 }, isFirst ? 60 : undefined)
            : says({ label: isFirst ? "billing" : "shipping" }, isFirst ? 95 : undefined);
        },
      });

      const judgement = await classify([POLITE, TOPIC]);

      expect(judgement.verdicts).toEqual([
        { questionId: "polite", score: 4 },
        { questionId: "topic", label: "billing", probabilities: { billing: 1, shipping: 0 } },
      ]);
      expect(judgement.routing).toMatchObject({ escalated: 1 });
    });
  });

  describe("when the primary says it is at least as sure as the threshold", () => {
    /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
    it("keeps its verdict and never asks the escalation", async () => {
      const { classify, asked } = harness({
        llm: inTurn(says({ verdict: true }, 80), says({ verdict: false })),
      });

      const judgement = await classify([UPSET]);

      expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 1 }]);
      expect(judgement.routing).toMatchObject({ answeredBy: { "llm-a": 1 }, escalated: 0 });
      expect(asked()).toHaveLength(1);
    });

    /** @scenario "How sure an LLM says it is never reaches a verdict" */
    it.each([
      [UPSET, { verdict: true }, { questionId: "upset", probability: 1 }],
      [POLITE, { score: 3 }, { questionId: "polite", score: 3 }],
      [
        TOPIC,
        { label: "billing" },
        { questionId: "topic", label: "billing", probabilities: { billing: 1, shipping: 0 } },
      ],
    ])(
      "gives a kept answer 70 percent sure no trace of the number",
      async (question, said, verdict) => {
        const { classify, asked } = harness({
          table: tableOf({ ...LLM_FIRST, threshold: 0.4 }),
          llm: () => says(said, 70),
        });

        const judgement = await classify([question]);

        expect(judgement.verdicts).toEqual([verdict]);
        expect(judgement.routing).toMatchObject({ answeredBy: { "llm-a": 1 }, escalated: 0 });
        expect(asked()).toEqual([{ model: "llm-model-a", id: question.id, asksSureness: true }]);
      },
    );
  });

  describe("when the primary does not say how sure it is", () => {
    /** @scenario "An LLM primary that does not say how sure it is escalates" */
    it("escalates, and keeps the primary's answer when the escalation is down", async () => {
      const up = harness({ llm: inTurn(says({ verdict: true }), says({ verdict: false })) });
      expect((await up.classify([UPSET])).verdicts).toEqual([
        { questionId: "upset", probability: 0 },
      ]);

      const down = harness({ llm: inTurn(says({ verdict: true }), DOWN) });
      const judgement = await down.classify([UPSET]);
      expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 1 }]);
      expect(judgement.routing?.flags).toContain("escalation_failed");
    });
  });
});

describe("InstantEvalJudgeRouterService with an LLM standing in for a decision primary", () => {
  const ENTRY = { primary: "decision-c", escalateTo: "llm-b", threshold: 0.6 };
  const standIn = (fallback: string) => ({
    "decision-c": { kind: "decisions", model: "decision-model-c", fallbacks: [fallback] },
  });

  /** @scenario "A model that already answered a question is not asked it again" */
  it("keeps the escalation's own answer when it stood in, and pays for it once", async () => {
    const { classify, asked } = harness({
      table: tableOf(ENTRY, standIn("llm-b")),
      llm: () => says({ verdict: true }, 60),
    });

    const judgement = await classify([UPSET]);

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 1 }]);
    expect(judgement.routing).toMatchObject({ answeredBy: { "llm-b": 1 }, escalated: 0 });
    expect(judgement.routing?.flags).not.toContain("escalation_failed");
    expect(asked()).toEqual([{ model: "llm-model-b", id: "upset", asksSureness: undefined }]);
    // llm-b 2000 x 1 + 100 x 5, once
    expect(judgement.costNanoUsd).toBe(2_500_000);
  });

  /** @scenario "A model that already answered a question is not asked it again" */
  it("leaves out a stand-in that is also a fallback of the escalation that is down", async () => {
    const { classify, asked } = harness({
      table: tableOf(ENTRY, {
        ...standIn("llm-a"),
        "llm-b": { kind: "openai_responses", model: "llm-model-b", fallbacks: ["llm-a"] },
      }),
      llm: inTurn(says({ verdict: true }, 60), DOWN),
    });

    const judgement = await classify([UPSET]);

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 1 }]);
    expect(judgement.routing?.flags).toContain("escalation_failed");
    expect(asked().map(({ model }) => model)).toEqual(["llm-model-a", "llm-model-b"]);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("asks a stand-in two kinds share only for the kind it is not the escalation of", async () => {
    const base = tableOf(ENTRY, standIn("llm-b"));
    const score = { instant: { ...ENTRY, escalateTo: "llm-a" } };
    const table = instantEvalJudgeRouteTableSchema.parse({
      ...base,
      kinds: { ...base.kinds, score: { sureness: "spread", default: score, routes: {} } },
    });
    const { classify, asked } = harness({
      table,
      llm: ({ question }) =>
        question.kind === "score" ? says({ score: 3 }, 100) : says({ verdict: true }),
    });

    await classify([UPSET, POLITE]);

    expect(asked()).toEqual([
      { model: "llm-model-b", id: "upset", asksSureness: undefined },
      { model: "llm-model-b", id: "polite", asksSureness: true },
    ]);
  });

  /** @scenario "A model that already answered a question is not asked it again" */
  it("asks a fallback of the escalation only the questions it did not answer", async () => {
    const LATE = yesNo("late", "is the order late");
    const { classify, asked } = harness({
      table: tableOf(LLM_FIRST, {
        "llm-a": { kind: "openai_responses", model: "llm-model-a", fallbacks: ["llm-c"] },
        "llm-b": { kind: "openai_responses", model: "llm-model-b", fallbacks: ["llm-c"] },
        "llm-c": { kind: "openai_responses", model: "llm-model-c" },
      }),
      llm: ({ model, question }) => {
        if (model === "llm-model-b") return DOWN;
        if (model === "llm-model-c") return says({ verdict: false }, 60);
        return question.id === "late" ? DOWN : says({ verdict: true }, 60);
      },
    });

    const judgement = await classify([UPSET, LATE]);

    expect(judgement.verdicts).toEqual([
      { questionId: "upset", probability: 0 },
      { questionId: "late", probability: 0 },
    ]);
    expect(judgement.routing).toMatchObject({ answeredBy: { "llm-c": 2 }, escalated: 1 });
    expect(asked().filter(({ model }) => model === "llm-model-c")).toEqual([
      { model: "llm-model-c", id: "late", asksSureness: true },
      { model: "llm-model-c", id: "upset", asksSureness: undefined },
    ]);
  });

  /** @scenario "A model that already answered a question is not asked it again" */
  it("passes on what a decision fallback of the escalation leaves out, paying no answer twice", async () => {
    const LATE = yesNo("late", "is the order late");
    const LOST = yesNo("lost", "is the order lost");
    const { classify, asked, decisionsAsked } = harness({
      table: tableOf(ENTRY, {
        ...standIn("decision-a"),
        "decision-a": { kind: "decisions", model: "decision-model-a" },
        "llm-b": {
          kind: "openai_responses",
          model: "llm-model-b",
          fallbacks: ["decision-a", "llm-c"],
        },
        "llm-c": { kind: "openai_responses", model: "llm-model-c" },
      }),
      // The stand-in answers one question of each send: the first unsure, the second surely.
      decisions: ({ model, ids }) =>
        model === "decision-model-c"
          ? DECISIONS_DOWN
          : {
              verdicts: [{ questionId: ids[0]!, probability: ids[0] === "upset" ? 0.55 : 0.95 }],
              inputTokens: 10,
              isTextTruncated: false,
            },
      llm: ({ model }) => (model === "llm-model-b" ? DOWN : says({ verdict: false })),
    });

    const judgement = await classify([UPSET, LATE, LOST]);

    expect(judgement.verdicts).toEqual([
      { questionId: "upset", probability: 0 },
      { questionId: "late", probability: 0.95 },
      { questionId: "lost", probability: 0 },
    ]);
    expect(judgement.routing).toMatchObject({ answeredBy: { "decision-a": 1, "llm-c": 2 } });
    expect(judgement.routing?.flags).not.toContain("escalation_failed");
    expect(decisionsAsked()).toEqual([
      { model: "decision-model-c", ids: ["upset", "late", "lost"] },
      { model: "decision-model-a", ids: ["upset", "late", "lost"] },
      { model: "decision-model-a", ids: ["late", "lost"] },
    ]);
    expect(asked().flatMap(({ model, id }) => (model === "llm-model-c" ? [id] : []))).toEqual([
      "upset",
      "lost",
    ]);
  });

  /** @scenario "A model that already answered a question is not asked it again" */
  it("spends a guardrail's one retry on a model with a question left, not on one with none", async () => {
    const table = tableOf(LLM_FIRST, {
      "llm-a": { kind: "openai_responses", model: "llm-model-a", fallbacks: ["llm-d"] },
      "llm-b": { kind: "openai_responses", model: "llm-model-b", fallbacks: ["llm-d", "llm-c"] },
      "llm-c": { kind: "openai_responses", model: "llm-model-c" },
      "llm-d": { kind: "openai_responses", model: "llm-model-d" },
    });
    // As at boot, when the deployment has no key for the entry's own two.
    const off = (name: string) => ({ ...table.backends[name]!, enabled: false });
    const { classify, asked } = harness({
      table: {
        ...table,
        backends: { ...table.backends, "llm-a": off("llm-a"), "llm-b": off("llm-b") },
      },
      llm: ({ model }) =>
        model === "llm-model-d" ? says({ verdict: true }, 60) : says({ verdict: false }),
    });

    const judgement = await classify([UPSET], undefined, true);

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0 }]);
    expect(asked().map(({ model }) => model)).toEqual(["llm-model-d", "llm-model-c"]);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("asks it for the one kind a shared decision send left out, and escalates that kind", async () => {
    const { classify, asked } = harness({
      table: tableOf(ENTRY, standIn("llm-a")),
      decisions: {
        verdicts: [{ questionId: "upset", probability: 0.99 }],
        inputTokens: 10,
        isTextTruncated: false,
      },
      llm: ({ model }) => (model === "llm-model-a" ? says({ score: 2 }, 55) : says({ score: 4 })),
    });

    const judgement = await classify([UPSET, POLITE]);

    expect(judgement.verdicts).toEqual([
      { questionId: "upset", probability: 0.99 },
      { questionId: "polite", score: 4 },
    ]);
    expect(judgement.routing).toMatchObject({ escalated: 1 });
    expect(asked()).toEqual([
      { model: "llm-model-a", id: "polite", asksSureness: true },
      { model: "llm-model-b", id: "polite", asksSureness: undefined },
    ]);
  });
});

describe("InstantEvalJudgeRouterService with an LLM whose answer is compared with nothing", () => {
  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("does not ask an LLM that answers alone", async () => {
    const { classify, asked } = harness({
      table: tableOf({ primary: "llm-a" }),
      llm: () => says({ verdict: true }),
    });

    const judgement = await classify([UPSET]);

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 1 }]);
    expect(asked()).toEqual([{ model: "llm-model-a", id: "upset", asksSureness: undefined }]);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("asks and escalates on a guardrail as on the direct check", async () => {
    const answers = () => inTurn(says({ verdict: true }, 60), says({ verdict: false }));
    const guardrail = harness({ llm: answers() });
    const direct = harness({ llm: answers() });

    const judgement = await guardrail.classify([UPSET], undefined, true);

    expect(withoutLegTimes(judgement)).toEqual(withoutLegTimes(await direct.classify([UPSET])));
    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0 }]);
    expect(guardrail.asked()).toEqual([
      { model: "llm-model-a", id: "upset", asksSureness: true },
      { model: "llm-model-b", id: "upset", asksSureness: undefined },
    ]);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("does not ask the LLM a gate picks", async () => {
    const { classify, asked } = harness({
      table: gatedRouteTable(),
      classifierScore: 4,
      llm: () => says({ verdict: true }),
    });

    await classify([UPSET]);

    expect(asked()).toHaveLength(1);
    expect(asked()[0]?.asksSureness).toBeUndefined();
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("asks an LLM standing in for a decision primary, for the kinds that escalate alone", async () => {
    const base = tableOf({ primary: "decision-c", escalateTo: "llm-b", threshold: 0.6 });
    const table = instantEvalJudgeRouteTableSchema.parse({
      ...base,
      backends: {
        ...base.backends,
        "decision-c": { kind: "decisions", model: "decision-model-c", fallbacks: ["llm-a"] },
      },
      kinds: {
        score: { sureness: "spread", default: { instant: { primary: "decision-c" } }, routes: {} },
      },
    });
    const { classify, asked } = harness({
      table,
      llm: ({ question }) =>
        question.kind === "score" ? says({ score: 3 }) : says({ verdict: true }, 100),
    });

    await classify([UPSET, POLITE]);

    expect(asked()).toEqual([
      { model: "llm-model-a", id: "upset", asksSureness: true },
      { model: "llm-model-a", id: "polite", asksSureness: undefined },
    ]);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("holds the longer prompt's worst case only where the number is asked", async () => {
    const heldBy = async (entry: InstantEvalJudgeRouteEntry) => {
      const holds: number[] = [];
      const { classify } = harness({
        table: tableOf(entry),
        llm: () => says({ verdict: true }, 100),
      });
      await classify([UPSET], {
        hold: async (nanoUsd) => {
          holds.push(nanoUsd);
          return true;
        },
        settle: () => void 0,
      });
      return holds;
    };

    const [compared] = await heldBy(LLM_FIRST);
    const [alone] = await heldBy({ primary: "llm-a" });

    expect(compared).toBeGreaterThan(alone ?? Number.POSITIVE_INFINITY);
  });
});

describe("InstantEvalJudgeRouterService when the first model fails for every question", () => {
  const QUESTIONS = [UPSET, yesNo("late", "is the order late"), yesNo("lost", "is it lost")];
  const LEFT_OVER = {
    "llm-b": {
      kind: "openai_responses",
      model: "llm-model-b",
      fallbacks: ["decision-a", "llm-c"],
    },
    "llm-c": { kind: "openai_responses", model: "llm-model-c" },
  };
  const entry = { primary: "decision-c", escalateTo: "llm-b", threshold: 0.6 };
  const gated = gatedRouteTable({ backends: LEFT_OVER });

  /** @scenario "What an escalation's fallback leaves out goes to the next one" */
  it.each([
    { plan: "a plan with a threshold", table: tableOf(entry, LEFT_OVER) },
    {
      plan: "a gated plan's easy branch",
      table: instantEvalJudgeRouteTableSchema.parse({
        ...gated,
        backends: {
          ...gated.backends,
          "decision-c": { kind: "decisions", model: "decision-model-c" },
        },
        routes: {
          ...gated.routes,
          search: {
            ...gated.routes.search,
            all: {
              ...gated.routes.search["all"],
              balanced: { ...gated.routes.search["all"]!.balanced, primary: "decision-c" },
            },
          },
        },
      }),
    },
  ])("asks the next fallback what a decision model left out, on $plan", async ({ table }) => {
    const { classify, asked, decisionsAsked } = harness({
      table,
      decisions: ({ model, ids }) =>
        model === "decision-model-c"
          ? DECISIONS_DOWN
          : {
              verdicts: [{ questionId: ids[0]!, probability: 0.95 }],
              inputTokens: 10,
              isTextTruncated: false,
            },
      llm: ({ model }) => (model === "llm-model-b" ? DOWN : says({ verdict: false })),
    });

    const judgement = await classify(QUESTIONS);

    expect(judgement.verdicts).toEqual([
      { questionId: "upset", probability: 0.95 },
      { questionId: "late", probability: 0 },
      { questionId: "lost", probability: 0 },
    ]);
    expect(judgement.routing).toMatchObject({
      answeredBy: { "decision-a": 1, "llm-c": 2 },
      escalated: 3,
    });
    expect(decisionsAsked().map(({ model, ids }) => [model, ids.length])).toEqual([
      ["decision-model-c", 3],
      ["decision-model-a", 3],
    ]);
    expect(asked().flatMap(({ model, id }) => (model === "llm-model-c" ? [id] : []))).toEqual([
      "late",
      "lost",
    ]);
  });
});
