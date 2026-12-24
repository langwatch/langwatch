/**
 * Topic windows against Postgres, with models that answer as providers do: a key that cannot
 * embed, a reasoning model refusing a temperature, no naming model, 3,100 texts, a second window.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import { randomUUID } from "node:crypto";

import {
  AiCallFailedError,
  type ModelProviderApi,
  ModelNotConfiguredError,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaEvaluationTopicRepository } from "../../repositories/prisma/prisma.evaluation-topic.repository.ts";
import {
  TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
  TOPIC_WINDOW_NAMING_FEATURE_KEY,
  TopicWindowClusteringService,
} from "../topic-window-clustering.service.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-topic-window-${randomUUID()}`;
const projectId = `${namespace}-project`;
const EMBEDDINGS_MODEL = "openai/text-embedding-3-small";
const SUBJECTS = ["billing", "shipping", "returns"] as const;
const NAMES: Record<string, string> = {
  billing: "Billing",
  shipping: "Shipping",
  returns: "Returns",
};

/** A subject's texts sit on its own axis, each nudged a little along two noise axes. */
function vectorOf(text: string): number[] {
  const vector = Array.from({ length: 16 }, () => 0);
  const subject = SUBJECTS.findIndex((name) => text.startsWith(name));
  const name = Object.values(NAMES).indexOf(text);
  if (subject >= 0) vector[subject] = 1;
  else if (name >= 0) vector[8 + name] = 1;
  else vector[15] = 1;
  const n = Number(/(\d+)$/.exec(text)?.[1] ?? 0);
  vector[6] = ((n * 7919) % 97) / 2000;
  vector[7] = ((n * 104729) % 89) / 2000;
  return vector;
}

const textsOf = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `${SUBJECTS[index % 3]} question ${from + index}`);

/** What a naming model does with a call: names it, or throws as the provider would. */
type Naming = (input: { temperature?: number; deterministic?: boolean }) => void;

const refusal = (role: "EMBEDDINGS" | "FAST", message: string) =>
  new AiCallFailedError({
    featureKey:
      role === "EMBEDDINGS" ? TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY : TOPIC_WINDOW_NAMING_FEATURE_KEY,
    role,
    featureDisplayName: "Topic clustering",
    originalErrorMessage: message,
    retryable: false,
  });

/** Models that answer as the providers do; `embed` and `name` throw where a provider refuses. */
function modelsOf({ embed, name }: { embed?: () => void; name?: Naming }) {
  const calls = { embeds: 0, judges: 0 };
  const models = createApiFixture<ModelProviderApi>({
    embedTexts: async (input) => {
      calls.embeds += 1;
      embed?.();
      return {
        embeddings: input.texts.map(vectorOf),
        model: EMBEDDINGS_MODEL,
        tokens: input.texts.length * 10,
        costUsd: input.texts.length * 0.000_001,
      };
    },
    judgeStructured: async (input) => {
      calls.judges += 1;
      name?.({ temperature: input.temperature, deterministic: input.deterministic });
      const user = input.messages[0]?.content;
      const text = Array.isArray(user) && user[0]?.type === "text" ? user[0].text : "";
      const answer: Record<string, string> = {};
      for (const [, index, sample] of text.matchAll(/# Topic (\d+) Samples\n\n(\w+)/g)) {
        answer[`topic_${index}`] = NAMES[sample!] ?? sample!;
      }
      if (input.system.includes("topics A and B")) {
        answer.topic_a = "Billing";
        answer.topic_b = "Shipping";
      }
      return {
        object: input.schema.parse(answer),
        model: "openai/my-reasoning-deployment",
        usage: {
          inputTokens: 1,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        costUsd: 0.000_5,
      } as never;
    },
  });
  return { models, calls };
}

describe.skipIf(!databaseUrl)("topic clustering windows over Postgres", () => {
  let connection: PrismaConnection;
  let topics: PrismaEvaluationTopicRepository;

  const serviceOf = (models: ModelProviderApi) =>
    TopicWindowClusteringService.create({ models, topics });
  const windowOf = (monitorId: string, texts: string[], seed = "window-1") => ({
    projectId,
    monitorId,
    seed,
    texts,
  });
  const storedOf = (monitorId: string) => topics.findForEvaluation({ projectId, monitorId });

  beforeAll(() => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:topic:test:topic-window"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    topics = PrismaEvaluationTopicRepository.create({ database: connection.client });
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.client.evaluationTopic.deleteMany({ where: { projectId } });
    await connection.closeOnce();
  });

  describe("when the provider key cannot call embedding models", () => {
    /** @scenario "No embeddings model configured fails the window by name" */
    it("fails with the embeddings refusal, names the embeddings role and keeps nothing", async () => {
      const monitorId = `${namespace}-chat-only`;
      const { models, calls } = modelsOf({
        embed: () => {
          throw refusal("EMBEDDINGS", "403 Missing scopes: model.request");
        },
      });

      const failure = await serviceOf(models)
        .cluster(windowOf(monitorId, textsOf(40)))
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "ai_call_failed",
        retryable: false,
        meta: { role: "EMBEDDINGS" },
      });
      expect(calls.judges).toBe(0);
      await expect(storedOf(monitorId)).resolves.toEqual([]);
    });
  });

  describe("when the naming model is a reasoning model the catalogue does not know", () => {
    /** @scenario "Naming asks for a deterministic answer, never a fixed temperature" */
    it("names the topics, since naming sends no temperature for it to refuse", async () => {
      const monitorId = `${namespace}-reasoning`;
      const { models } = modelsOf({
        name: ({ temperature }) => {
          if (temperature !== undefined) {
            throw refusal("FAST", "400 Unsupported value: 'temperature' does not support 0");
          }
        },
      });

      const result = await serviceOf(models).cluster(windowOf(monitorId, textsOf(60)));

      expect(result).toMatchObject({ kind: "clustered", mode: "first" });
      if (result.kind !== "clustered") return;
      expect(result.topics.toSorted()).toEqual(["Billing", "Returns", "Shipping"]);
      const stored = await storedOf(monitorId);
      expect(stored.map((row) => row.name).toSorted()).toEqual(["Billing", "Returns", "Shipping"]);
    });

    /** @scenario "A first window whose naming fails every time fails with the naming error" */
    it("fails with the naming refusal when every naming call is refused, never zero topics", async () => {
      const monitorId = `${namespace}-refused`;
      const { models } = modelsOf({
        name: () => {
          throw refusal("FAST", "400 This model does not support tool_choice");
        },
      });

      const result = await serviceOf(models).cluster(windowOf(monitorId, textsOf(60)));

      expect(result).toMatchObject({
        kind: "failed",
        error: { code: "ai_call_failed", meta: { role: "FAST" } },
      });
      await expect(storedOf(monitorId)).resolves.toEqual([]);
    });
  });

  describe("when the project has no naming model", () => {
    it("fails by name with the embeddings already spent, and keeps nothing", async () => {
      const monitorId = `${namespace}-no-naming-model`;
      const { models, calls } = modelsOf({
        name: () => {
          throw new ModelNotConfiguredError({
            featureKey: TOPIC_WINDOW_NAMING_FEATURE_KEY,
            role: "FAST",
            featureDisplayName: "Topic clustering",
            projectId,
          });
        },
      });

      const result = await serviceOf(models).cluster(windowOf(monitorId, textsOf(60)));

      expect(result).toMatchObject({
        kind: "failed",
        costUsd: 60 * 0.000_001,
        error: { code: "model_not_configured", meta: { role: "FAST" } },
      });
      expect(calls.judges).toBe(1);
      await expect(storedOf(monitorId)).resolves.toEqual([]);
    });
  });

  describe("when a window holds 3,100 texts", () => {
    /** @scenario "Ward runs on an even spread of at most 2,000 texts and the rest are assigned" */
    it(
      "groups them, keeps the topics in Postgres and a second window reuses them unchanged",
      { timeout: 180_000 },
      async () => {
        const monitorId = `${namespace}-large`;
        const { models, calls } = modelsOf({});
        const service = serviceOf(models);
        const first = textsOf(3_100);

        const one = await service.cluster(windowOf(monitorId, first));

        expect(one).toMatchObject({ kind: "clustered", mode: "first" });
        if (one.kind !== "clustered") return;
        const firstStored = await storedOf(monitorId);
        expect(firstStored.map((row) => row.name).toSorted()).toEqual([
          "Billing",
          "Returns",
          "Shipping",
        ]);
        const assignedFirst = one.assignments.filter(
          (name, index) => name === NAMES[first[index]!.split(" ")[0]!],
        );
        expect(assignedFirst.length).toBeGreaterThan(3_000);

        const judgesBefore = calls.judges;
        const second = textsOf(3_100, 3_100);
        const two = await service.cluster(windowOf(monitorId, second, "window-2"));

        expect(two).toMatchObject({ kind: "clustered", mode: "stable" });
        if (two.kind !== "clustered") return;
        expect(calls.judges).toBe(judgesBefore);
        expect(two.topics.toSorted()).toEqual(["Billing", "Returns", "Shipping"]);
        const assignedSecond = two.assignments.filter(
          (name, index) => name === NAMES[second[index]!.split(" ")[0]!],
        );
        expect(assignedSecond.length).toBeGreaterThan(3_000);
        const secondStored = await storedOf(monitorId);
        expect(secondStored.map(({ id, name }) => ({ id, name })).toSorted(byName)).toEqual(
          firstStored.map(({ id, name }) => ({ id, name })).toSorted(byName),
        );
      },
    );
  });
});

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
