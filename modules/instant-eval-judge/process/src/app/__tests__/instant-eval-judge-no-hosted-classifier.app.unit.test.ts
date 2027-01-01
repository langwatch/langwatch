/**
 * With a configured route table, the hosted classifier the install holds a key for is never
 * called unless the table names it; a call is routed only when its caller sends the route.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 * @vitest-environment node
 */
import {
  estimateInstantEvalRequestTokens,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalJudgement,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import {
  choiceOf,
  rating,
  SYNTHETIC_KINDS,
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalJudgeChannels } from "../../channels/memory/memory.instant-eval-judge.channels.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const price = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 };
const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: { "decision-a": price, "decision-b": price, "llm-a": price, "llm-b": price },
};

/** The synthetic table with its hosted classifier backend swapped for a second decision model. */
const tableWithoutClassifier = (kinds?: unknown): InstantEvalJudgeRouteTable =>
  syntheticRouteTable({
    backends: { "decision-b": { kind: "decisions", model: "decision-model-b" } },
    ...(kinds ? { kinds } : {}),
  });

function sure(questionIds: readonly string[]): InstantEvalJudgement {
  return {
    verdicts: questionIds.map((questionId) => ({ questionId, probability: 0.99 })),
    inputTokens: 5,
    isTextTruncated: false,
  };
}

async function boot({
  table,
  pricing = PRICING,
}: {
  table: InstantEvalJudgeRouteTable | undefined;
  pricing?: InstantEvalJudgeRoutePricing;
}) {
  const { logger, lines } = createTestLogger();
  const classifier = vi.fn(async () => sure(["q1"]));
  const decisions = ScriptedInstantEvalHostedDecisionsChannel.create({
    answer: ({ questions }) => sure(questions.map((question) => question.id)),
  });
  const config = {
    classifierBaseUrl: undefined,
    classifierModel: undefined,
    globalTokensPerSecond: 300_000,
    tenantTokensPerSecond: 150_000,
    judgeRoutes: table,
    judgeRoutePricing: table ? pricing : undefined,
    openAiBaseUrl: undefined,
    gatewayBaseUrl: undefined,
    isSaas: true,
    nodeEnvironment: "production",
  };
  const channels = {
    ...MemoryInstantEvalJudgeChannels.create(),
    classifier: MemoryInstantEvalClassifierChannel.create({ answer: classifier }),
    hostedDecisions: decisions,
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer: () => ({ outcome: "answered", verdict: true, inputTokens: 1, outputTokens: 1 }),
    }),
    logger,
  };
  const app = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: {
      ...MemoryInstantEvalJudgeRepositories.create(),
      projects: MemoryInstantEvalJudgeProjectRepository.create({
        rows: new Map([["project-1", { organizationId: "organization-1" }]]),
      }),
    },
    channels,
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: undefined as never,
  });
  return { app, classifier, decisions, lines };
}

const text = "Input: hi\nOutput: hello";

describe("given LangWatch Cloud with the hosted classifier key", () => {
  describe("and a configured route table that names no hosted classifier", () => {
    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("answers a routed call on the router, never the classifier", async () => {
      const { app, classifier, decisions } = await boot({ table: tableWithoutClassifier() });

      const judgement = await app.classify({
        projectId: "project-1",
        text,
        questions: [yesNo("q1", "The output answers the input")],
        route: SEARCH_ROUTE,
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(decisions.requests.length).toBeGreaterThan(0);
      expect(classifier).not.toHaveBeenCalled();
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("answers a call with no route on the search route, never the classifier", async () => {
      const { app, classifier, decisions } = await boot({ table: tableWithoutClassifier() });

      const judgement = await app.classify({
        projectId: "project-1",
        text,
        questions: [yesNo("q1", "The output answers the input")],
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.costNanoUsd).toBeGreaterThan(0);
      expect(decisions.requests.length).toBeGreaterThan(0);
      expect(classifier).not.toHaveBeenCalled();
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it.each([
      ["a score", [rating("q1", "How polite is the output")]],
      ["a category", [choiceOf("q1", "Which topic", ["a", "b"])]],
      [
        "21 yes or no questions",
        Array.from({ length: 21 }, (_, at) => yesNo(`q${at}`, "The output answers the input")),
      ],
    ])("sends %s with no route to the table's backends", async (_, questions) => {
      const { app, classifier, decisions } = await boot({
        table: tableWithoutClassifier(SYNTHETIC_KINDS),
      });

      const judgement = await app.classify({ projectId: "project-1", text, questions });

      expect(judgement.skippedReason).not.toBe("classifier_not_configured");
      expect(decisions.requests.length).toBeGreaterThan(0);
      expect(classifier).not.toHaveBeenCalled();
    });

    /** @scenario "Every call routes where no hosted classifier can answer" */
    it("says any call routes, and that no other answer exists", async () => {
      const { app } = await boot({ table: tableWithoutClassifier(SYNTHETIC_KINDS) });

      expect(
        await app.routedSearchCall({ text, questions: [rating("q1", "How polite")] }),
      ).toMatchObject({ outcome: "routed", isOnlyAnswer: true });
    });

    /** @scenario "A call nothing hosted here can answer has no estimated price" */
    it("knows no price for a kind the table cannot route, with a route or without", async () => {
      const { app } = await boot({ table: tableWithoutClassifier() });
      const call = { text, questions: [rating("q1", "How polite")] };
      const judgement = await app.classify({ projectId: "project-1", ...call });

      expect(judgement.skippedReason).toBe("classifier_not_configured");
      for (const route of [undefined, SEARCH_ROUTE]) {
        expect(await app.routedJudgeEstimate({ ...call, route })).toEqual({
          outcome: "unpriced",
          judgedTokens: estimateInstantEvalRequestTokens(call),
        });
      }
    });

    /** @scenario "A call with no route is estimated on the route it would be given" */
    it("estimates a call with no route on the search route it is judged by", async () => {
      const { app } = await boot({ table: tableWithoutClassifier() });
      const call = { text, questions: [yesNo("q1", "The output answers the input")] };

      const estimate = await app.routedJudgeEstimate(call);

      expect(estimate).toMatchObject({ outcome: "estimated" });
      expect(estimate).toEqual(await app.routedJudgeEstimate({ ...call, route: SEARCH_ROUTE }));
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("logs each kind the table has no slot for at start, and none it has", async () => {
      const without = await boot({ table: tableWithoutClassifier() });
      const withKinds = await boot({ table: tableWithoutClassifier(SYNTHETIC_KINDS) });
      const unanswered = (lines: readonly Record<string, unknown>[]) =>
        lines.filter((line) => line.problem === "route_kind_unanswered").map((line) => line.kind);

      expect(unanswered(without.lines)).toEqual(["score", "category"]);
      expect(unanswered(withKinds.lines)).toEqual([]);
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("never reaches a hosted classifier backend that no route or fallback names", async () => {
      const table = tableWithoutClassifier();
      const { app, classifier } = await boot({
        table: {
          ...table,
          backends: {
            ...table.backends,
            unused: { kind: "jev", enabled: true, fallbacks: [], timeoutMs: 600_000 },
          },
        },
      });

      const judgement = await app.classify({
        projectId: "project-1",
        text,
        questions: [yesNo("q1", "The output answers the input")],
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(classifier).not.toHaveBeenCalled();
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("skips a question the table cannot route as not configured", async () => {
      const { app, classifier } = await boot({ table: tableWithoutClassifier() });

      const judgement = await app.classify({
        projectId: "project-1",
        text,
        questions: [rating("q1", "How polite is the output")],
        route: SEARCH_ROUTE,
      });

      expect(judgement.skippedReason).toBe("classifier_not_configured");
      expect(classifier).not.toHaveBeenCalled();
    });

    /** @scenario "A judged query is held at the dearest rate a route can reach" */
    it("holds a judged query at the dearest rate its routes reach", async () => {
      const dear = { usdPerMillionInputTokens: 7, usdPerMillionOutputTokens: 0 };
      const { app } = await boot({
        table: tableWithoutClassifier(),
        pricing: { ...PRICING, backends: { ...PRICING.backends, "llm-a": dear } },
      });

      expect((await app.queryHoldPricing()).usdPerMillionInputTokens).toBe(7);
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("still reports itself configured, since the router answers", async () => {
      const { app } = await boot({ table: tableWithoutClassifier() });

      expect(await app.isClassifierConfigured()).toBe(true);
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("reports itself not configured when no search entry can be called", async () => {
      const { app } = await boot({
        table: tableWithoutClassifier(),
        pricing: { version: "test", backends: {} },
      });

      expect(await app.isClassifierConfigured()).toBe(false);
    });

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it.each([
      ["instant", false],
      ["balanced", true],
    ] as const)(
      "reads availability from the modes up to the default %s search mode",
      async (mode, isConfigured) => {
        const table = tableWithoutClassifier();
        const { app } = await boot({
          table: { ...table, defaultMode: { ...table.defaultMode, search: mode } },
          pricing: { version: "test", backends: { "llm-a": price, "llm-b": price } },
        });

        expect(await app.isClassifierConfigured()).toBe(isConfigured);
      },
    );

    /** @scenario "A configured route table that names no hosted classifier never reaches it" */
    it("reports itself not configured when the entry the router selects cannot be called", async () => {
      const entry = {
        instant: { primary: "decision-a" },
        balanced: { primary: "decision-a", escalateTo: "llm-a", threshold: 0.6 },
      };
      const table = tableWithoutClassifier();
      const search = Object.fromEntries(
        Object.keys(table.routes.search).map((slot) => [slot, entry]),
      );
      const { app } = await boot({
        table: instantEvalJudgeRouteTableSchema.parse({
          ...table,
          routes: { ...table.routes, search },
        }),
        pricing: { version: "test", backends: { "llm-a": price } },
      });

      expect(await app.isClassifierConfigured()).toBe(false);
    });
  });

  describe("and no route table", () => {
    /** @scenario "A call with no route keeps today's single classifier call" */
    it("asks the hosted classifier, which the key alone opts into", async () => {
      const { app, classifier } = await boot({ table: undefined });

      await app.classify({
        projectId: "project-1",
        text,
        questions: [yesNo("q1", "The output answers the input")],
      });

      expect(classifier).toHaveBeenCalledTimes(1);
    });
  });
});
