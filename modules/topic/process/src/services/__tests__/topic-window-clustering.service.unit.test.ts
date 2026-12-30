/**
 * One online evaluation window's topics, over a memory topic set and scripted models.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
 */
import {
  EmbeddingsSpentError,
  ModelNotConfiguredError,
  type ModelProviderApi,
  type ModelProviderEmbeddingInput,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationTopicRepository } from "../../repositories/memory/memory.evaluation-topic.repository.ts";
import {
  TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
  TopicWindowClusteringService,
} from "../topic-window-clustering.service.ts";

const SCOPE = { projectId: "project_1", monitorId: "monitor_1" };
const MODEL = "openai/text-embedding-3-small";
const SUBJECTS = ["billing", "shipping", "returns", "login", "pricing"] as const;
const NAMES: Record<string, string> = {
  billing: "Billing",
  shipping: "Shipping",
  returns: "Returns",
  login: "Login",
  pricing: "Pricing",
};

/** A subject's texts sit on its own axis, each nudged a little along a shared noise axis. */
function vectorOf(text: string): number[] {
  const vector = Array.from({ length: 16 }, () => 0);
  const subject = SUBJECTS.findIndex((name) => text.startsWith(name));
  const nameIndex = Object.values(NAMES).findIndex((name) => text === name);
  if (subject >= 0) vector[subject] = 1;
  else if (nameIndex >= 0) vector[8 + nameIndex] = 1;
  else vector[15] = 1;
  const n = Number(/(\d+)$/.exec(text)?.[1] ?? 0);
  vector[6] = ((n * 7919) % 97) / 2000;
  vector[7] = ((n * 104729) % 89) / 2000;
  return vector;
}

function textsOf(subject: string, count: number, from = 0): string[] {
  return Array.from({ length: count }, (_, index) => `${subject} question ${from + index}`);
}

type JudgeCall = { system: string; user: string } & Pick<
  Parameters<ModelProviderApi["judgeStructured"]>[0],
  "temperature" | "deterministic" | "onlineEvaluation"
>;
type Calls = { embeds: ModelProviderEmbeddingInput[]; judges: JudgeCall[] };

function modelsOver(options: {
  name?: (input: { system: string; user: string }) => Record<string, string>;
  embed?: (texts: readonly string[]) => number[][];
  embeddingsModel?: string;
  failEmbed?: unknown;
}) {
  const calls: Calls = { embeds: [], judges: [] };
  const models = createApiFixture<ModelProviderApi>({
    embedTexts: async (input) => {
      calls.embeds.push(input);
      if (options.failEmbed) throw options.failEmbed;
      return {
        embeddings: (options.embed ?? ((texts) => texts.map(vectorOf)))(input.texts),
        model: options.embeddingsModel ?? MODEL,
        tokens: input.texts.length * 10,
        costUsd: 0.01,
      };
    },
    judgeStructured: async (input) => {
      const user = input.messages[0]?.content;
      const text = Array.isArray(user) && user[0]?.type === "text" ? user[0].text : "";
      calls.judges.push({
        system: input.system,
        user: text,
        temperature: input.temperature,
        deterministic: input.deterministic,
        onlineEvaluation: input.onlineEvaluation,
      });
      const answer = (options.name ?? nameBySamples)({ system: input.system, user: text });
      return {
        object: input.schema.parse(answer),
        model: "openai/gpt-5-mini",
        usage: {
          inputTokens: 1,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        costUsd: 0.02,
      } as never;
    },
  });
  return { models, calls };
}

/** Names each topic in a naming call after the subject of its first sample. */
function nameBySamples({ user }: { user: string }): Record<string, string> {
  const answer: Record<string, string> = {};
  for (const [, index, sample] of user.matchAll(/# Topic (\d+) Samples\n\n(\w+)/g)) {
    answer[`topic_${index}`] = NAMES[sample!] ?? sample!;
  }
  return answer;
}

function serviceOver(models: ModelProviderApi, topics = MemoryEvaluationTopicRepository.create()) {
  return { service: TopicWindowClusteringService.create({ models, topics }), topics };
}

const window = (texts: string[]) => ({ ...SCOPE, seed: "window-1", texts });

describe("TopicWindowClusteringService", () => {
  describe("when an evaluation has no topics yet", () => {
    /** @scenario "A first window finds topics, names them and keeps them for the evaluation" */
    it("finds the subjects, names them in one call and keeps them", async () => {
      const { models, calls } = modelsOver({});
      const { service, topics } = serviceOver(models);
      const texts = [
        ...textsOf("billing", 14),
        ...textsOf("shipping", 13),
        ...textsOf("returns", 13),
      ];

      const result = await service.cluster(window(texts));

      expect(calls.embeds[0]).toMatchObject({
        featureKey: TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
        texts,
      });
      expect(calls.judges.filter((call) => call.user.startsWith("# Topic 0"))).toHaveLength(1);
      expect(result).toMatchObject({ kind: "clustered", mode: "first", embeddingsModel: MODEL });
      if (result.kind !== "clustered") return;
      expect(result.assignments).toEqual(texts.map((text) => NAMES[text.split(" ")[0]!]));
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.map((row) => row.name).toSorted()).toEqual(["Billing", "Returns", "Shipping"]);
      expect(stored.every((row) => row.embeddingsModel === MODEL)).toBe(true);
      expect(stored.every((row) => row.centroid.length === 1536 && row.p95Distance < 1)).toBe(true);
    });

    /** @scenario "Every model call of a window names the online evaluation it is made for" */
    it("names the evaluation on each embedding and naming call", async () => {
      const { models, calls } = modelsOver({});
      const { service } = serviceOver(models);

      await service.cluster({
        ...window([...textsOf("billing", 14), ...textsOf("shipping", 13)]),
        monitorName: "Topics",
      });

      const named = [...calls.embeds, ...calls.judges].map((call) => call.onlineEvaluation);
      expect(calls.judges.length).toBeGreaterThan(0);
      expect(new Set(named.map((reference) => JSON.stringify(reference)))).toEqual(
        new Set([JSON.stringify({ id: SCOPE.monitorId, name: "Topics" })]),
      );
    });

    /** @scenario "A first window with fewer than 10 texts finds no topics" */
    it("answers too few texts, with the count, and calls no model", async () => {
      const { models, calls } = modelsOver({});
      const { service } = serviceOver(models);

      await expect(service.cluster(window(textsOf("billing", 6)))).resolves.toEqual({
        kind: "too_few_texts",
        count: 6,
        minimum: 10,
        costUsd: 0,
      });
      expect(calls.embeds).toHaveLength(0);
      expect(calls.judges).toHaveLength(0);
    });

    /** @scenario "Ward runs on an even spread of at most 2,000 texts and the rest are assigned" */
    it("links 2,000 of 5,000 texts and assigns the other 3,000", { timeout: 120_000 }, async () => {
      const { models, calls } = modelsOver({});
      const { service } = serviceOver(models);
      const texts = Array.from(
        { length: 5_000 },
        (_, index) => `${SUBJECTS[index % 3]} question ${index}`,
      );

      const result = await service.cluster(window(texts));

      expect(result.kind).toBe("clustered");
      if (result.kind !== "clustered") return;
      const spread = new Set(
        Array.from({ length: 2_000 }, (_, index) => Math.floor((index * 5_000) / 2_000)),
      );
      const samples = calls.judges[0]!.user.match(/question \d+/g)!.map((match) =>
        Number(match.slice("question ".length)),
      );
      expect(samples.length).toBeGreaterThan(0);
      expect(samples.every((index) => spread.has(index))).toBe(true);
      const outside = texts.flatMap((text, index) => (spread.has(index) ? [] : [index]));
      expect(outside).toHaveLength(3_000);
      const assigned = outside.filter((index) => result.assignments[index] !== null);
      expect(assigned.length).toBeGreaterThan(2_850);
      for (const index of assigned) {
        expect(result.assignments[index]).toBe(NAMES[texts[index]!.split(" ")[0]!]);
      }
    });
  });

  describe("when the evaluation has stored topics", () => {
    async function seeded(embeddingsModel = MODEL) {
      const topics = MemoryEvaluationTopicRepository.create();
      await topics.replaceForEvaluation({
        ...SCOPE,
        topics: ["billing", "shipping"].map((subject) => ({
          name: NAMES[subject]!,
          centroid: padded(vectorOf(`${subject} question 0`)),
          p95Distance: 0.05,
          embeddingsModel,
        })),
      });
      return topics;
    }

    /** @scenario "A later window assigns texts to the stored topics within 1.1 times their p95" */
    it("assigns texts near a stored topic and leaves the far ones without a topic", async () => {
      const { models, calls } = modelsOver({});
      const { service } = serviceOver(models, await seeded());

      const result = await service.cluster(
        window([...textsOf("billing", 3), ...textsOf("login", 2)]),
      );

      expect(result).toMatchObject({
        kind: "clustered",
        mode: "stable",
        assignments: ["Billing", "Billing", "Billing", null, null],
        topics: ["Billing", "Shipping"],
      });
      expect(calls.judges).toHaveLength(0);
    });

    /** @scenario "More than 100 texts that fit no stored topic become new topics" */
    it("clusters 120 unassigned texts into a new topic named away from the stored names", async () => {
      const { models, calls } = modelsOver({});
      const topics = await seeded();
      const { service } = serviceOver(models, topics);

      const result = await service.cluster(window(textsOf("login", 120)));

      expect(result).toMatchObject({ kind: "clustered", mode: "stable" });
      if (result.kind !== "clustered") return;
      expect(result.assignments.every((name) => name === "Login")).toBe(true);
      expect(calls.judges[0]!.system).toContain("Billing\nShipping");
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.map((row) => row.name)).toEqual(["Billing", "Shipping", "Login"]);
    });

    /** @scenario "A new topic whose centroid sits close to a stored topic keeps the stored name" */
    it("gives billing texts drifted past the stored p95 the stored Billing name", async () => {
      const drifted = (texts: readonly string[]) =>
        texts.map((text) => {
          const vector = vectorOf(text.replace("late ", ""));
          vector[14] = 0.4;
          return vector;
        });
      const { models, calls } = modelsOver({ embed: drifted });
      const topics = await seeded();
      const { service } = serviceOver(models, topics);

      const result = await service.cluster(window(textsOf("billing late", 120)));

      expect(result).toMatchObject({ kind: "clustered", topics: ["Billing", "Shipping"] });
      if (result.kind !== "clustered") return;
      expect(result.assignments.every((name) => name === "Billing")).toBe(true);
      expect(calls.judges.filter((call) => call.user.startsWith("# Topic 0"))).toHaveLength(0);
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.map((row) => row.name)).toEqual(["Billing", "Shipping", "Billing"]);
    });

    /** @scenario "A new topic named like a stored topic takes the stored name" */
    it("stores a new topic the naming calls 'billing ' under the stored Billing name", async () => {
      const { models } = modelsOver({ name: () => ({ topic_0: "billing " }) });
      const topics = await seeded();
      const { service } = serviceOver(models, topics);

      const result = await service.cluster(window(textsOf("login", 120)));

      expect(result).toMatchObject({ kind: "clustered", topics: ["Billing", "Shipping"] });
      if (result.kind !== "clustered") return;
      expect(result.assignments.every((name) => name === "Billing")).toBe(true);
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.map((row) => row.name)).toEqual(["Billing", "Shipping", "Billing"]);
    });

    /** @scenario "A changed embeddings model keeps the topic names" */
    it("re-embeds the kept names with the new model and labels the texts that match them", async () => {
      const { models, calls } = modelsOver({ embed: namesNearTheirSubject });
      const topics = await seeded("openai/text-embedding-ada-002");
      const { service } = serviceOver(models, topics);

      const result = await service.cluster(
        window([...textsOf("billing", 12), ...textsOf("login", 12)]),
      );

      expect(calls.embeds[1]?.texts).toEqual(["Billing", "Shipping"]);
      expect(calls.embeds[1]?.onlineEvaluation?.id).toBe(SCOPE.monitorId);
      expect(result).toMatchObject({
        kind: "clustered",
        mode: "stable",
        topics: ["Billing", "Shipping"],
        embeddingsModel: MODEL,
        assignments: [
          ...Array.from({ length: 12 }, () => "Billing"),
          ...Array.from({ length: 12 }, () => null),
        ],
      });
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.map((row) => row.name)).toEqual(["Billing", "Shipping"]);
      expect(stored.every((row) => row.embeddingsModel === MODEL)).toBe(true);
      const shipping = stored.find((row) => row.name === "Shipping")!;
      expect(shipping.centroid).toEqual(padded(namesNearTheirSubject(["Shipping"])[0]!));
      expect(shipping.p95Distance).toBe(0.05);
    });

    it("keeps the names but labels nothing when no text matches a kept name", async () => {
      const { models } = modelsOver({});
      const topics = await seeded("openai/text-embedding-ada-002");
      const { service } = serviceOver(models, topics);

      const result = await service.cluster(
        window([...textsOf("returns", 12), ...textsOf("pricing", 12)]),
      );

      expect(result).toMatchObject({
        kind: "clustered",
        topics: ["Billing", "Shipping"],
        assignments: Array.from({ length: 24 }, () => null),
      });
      const stored = await topics.findForEvaluation(SCOPE);
      expect(stored.every((row) => row.embeddingsModel === MODEL)).toBe(true);
    });

    describe("when the topics were carried over from the daily clustering", () => {
      /** @scenario "The next window keeps the carried-over names" */
      it("labels texts close to a carried-over topic with its old name", async () => {
        const { models, calls } = modelsOver({});
        const { service } = serviceOver(models, await seeded());

        const result = await service.cluster(window(textsOf("shipping", 4)));

        expect(result).toMatchObject({
          kind: "clustered",
          mode: "stable",
          assignments: ["Shipping", "Shipping", "Shipping", "Shipping"],
        });
        expect(calls.judges).toHaveLength(0);
      });

      /** @scenario "Topics embedded with a model the project no longer uses keep their names on the first window" */
      it("labels the first window's texts with the carried-over names", async () => {
        const { models } = modelsOver({ embed: namesNearTheirSubject });
        const topics = await seeded("azure/text-embedding-retired");
        const { service } = serviceOver(models, topics);
        const texts = [...textsOf("billing", 12), ...textsOf("shipping", 12)];

        const result = await service.cluster(window(texts));

        expect(result).toMatchObject({
          kind: "clustered",
          topics: ["Billing", "Shipping"],
          assignments: texts.map((text) => NAMES[text.split(" ")[0]!]),
        });
        const stored = await topics.findForEvaluation(SCOPE);
        expect(stored.map((row) => row.name)).toEqual(["Billing", "Shipping"]);
        expect(stored.every((row) => row.embeddingsModel === MODEL)).toBe(true);
      });
    });

    it("answers too few texts with the embeddings cost when a model change finds 6", async () => {
      const { models } = modelsOver({});
      const topics = await seeded("openai/text-embedding-ada-002");
      const { service } = serviceOver(models, topics);

      await expect(service.cluster(window(textsOf("billing", 6)))).resolves.toEqual({
        kind: "too_few_texts",
        count: 6,
        minimum: 10,
        costUsd: 0.01,
      });
    });
  });

  describe("when topics are named", () => {
    const texts = [...textsOf("billing", 12), ...textsOf("shipping", 12)];
    const similar = (names: Record<string, string>) => (input: { system: string }) =>
      input.system.includes("topics A and B") ? { topic_a: "Orders", topic_b: "Order" } : names;
    const nearNames = (all: readonly string[]) =>
      all.map((name) => padded(name.startsWith("Order") ? [1, 0.1] : [0, 1]));

    /** @scenario "Similar names are told apart at most three times" */
    it("renames the closest pair at most three times", async () => {
      const { models, calls } = modelsOver({
        name: similar({ topic_0: "Orders", topic_1: "Order" }),
        embed: (all) => (all[0]!.includes("question") ? all.map(vectorOf) : nearNames(all)),
      });
      const { service } = serviceOver(models);

      await service.cluster(window(texts));

      const pairCalls = calls.judges.filter((call) => call.system.includes("topics A and B"));
      expect(pairCalls).toHaveLength(3);
      expect(pairCalls[0]!.user).toMatch(/^# Topic A: Orders\n\n/);
    });

    /** @scenario "A first window whose naming fails every time fails with the naming error" */
    it("fails with the naming error and keeps no topic when the naming call fails twice", async () => {
      const refusal = new Error("provider timed out");
      const { models, calls } = modelsOver({
        name: () => {
          throw refusal;
        },
      });
      const { service, topics } = serviceOver(models);

      const result = await service.cluster(window(texts));

      expect(calls.judges).toHaveLength(2);
      expect(result).toEqual({ kind: "failed", costUsd: 0.01, error: refusal });
      await expect(topics.findForEvaluation(SCOPE)).resolves.toEqual([]);
    });

    /** @scenario "Naming asks for a deterministic answer, never a fixed temperature" */
    it("asks each naming call for a deterministic answer without a temperature", async () => {
      const { models, calls } = modelsOver({});
      const { service } = serviceOver(models);

      await service.cluster(window(texts));

      expect(calls.judges.length).toBeGreaterThan(0);
      expect(
        calls.judges.every((call) => call.temperature === undefined && call.deterministic),
      ).toBe(true);
    });
  });

  /** @scenario "The cost is the naming calls plus the embeddings at the model's input rate" */
  it("costs the embeddings, the naming call and the name embeddings together", async () => {
    const { models } = modelsOver({});
    const { service } = serviceOver(models);

    const result = await service.cluster(
      window([...textsOf("billing", 12), ...textsOf("shipping", 12)]),
    );

    expect(result).toMatchObject({ kind: "clustered" });
    if (result.kind !== "clustered") throw new Error(`expected clustered, got ${result.kind}`);
    expect(result.costUsd).toBeCloseTo(0.01 + 0.02 + 0.01);
  });

  /** @scenario "No embeddings model configured fails the window by name" */
  it("fails with the model-provider error naming the missing embeddings model", async () => {
    const { models } = modelsOver({
      failEmbed: new ModelNotConfiguredError({
        featureKey: TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
        role: "EMBEDDINGS" as never,
        featureDisplayName: "Topic clustering embeddings",
        projectId: SCOPE.projectId,
      }),
    });
    const { service } = serviceOver(models);

    await expect(service.cluster(window(textsOf("billing", 12)))).rejects.toMatchObject({
      code: "model_not_configured",
    });
  });
});

describe("TopicWindowClusteringService, when keeping the topics fails", () => {
  /** @scenario "A failure after the embeddings returns what they cost with the error" */
  it("reports the spend so far and the error when keeping the topics fails", async () => {
    const { models } = modelsOver({});
    const topics = MemoryEvaluationTopicRepository.create();
    const failure = new Error("topic store unavailable");
    topics.replaceForEvaluation = async () => {
      throw failure;
    };
    const { service } = serviceOver(models, topics);

    const result = await service.cluster(
      window([...textsOf("billing", 12), ...textsOf("shipping", 12)]),
    );

    expect(result).toMatchObject({ kind: "failed", error: failure });
    if (result.kind !== "failed") throw new Error(`expected failed, got ${result.kind}`);
    expect(result.costUsd).toBeGreaterThan(0);
  });

  /** @scenario "An embeddings call that fails partway returns what its answered calls cost" */
  it("reports the spend of the embedding calls that answered before one failed", async () => {
    const failure = new Error("provider unavailable");
    const { models } = modelsOver({
      failEmbed: new EmbeddingsSpentError({ costUsd: 0.03, cause: failure }),
    });
    const { service, topics } = serviceOver(models);

    const result = await service.cluster(
      window([...textsOf("billing", 12), ...textsOf("shipping", 12)]),
    );

    expect(result).toEqual({ kind: "failed", costUsd: 0.03, error: failure });
    await expect(topics.findForEvaluation(SCOPE)).resolves.toEqual([]);
  });

  /** @scenario "An embeddings call that fails partway returns what its answered calls cost" */
  it("adds the spent part of a failed name re-embedding to the window's cost", async () => {
    const { models: answering } = modelsOver({});
    const providerDown = new Error("provider down");
    const spent = new EmbeddingsSpentError({ costUsd: 0.03, cause: providerDown });
    let embedCalls = 0;
    const models = createApiFixture<ModelProviderApi>({
      embedTexts: async (input) => {
        embedCalls++;
        if (embedCalls === 2) throw spent;
        return answering.embedTexts(input);
      },
      judgeStructured: (input) => answering.judgeStructured(input),
    });
    const topics = MemoryEvaluationTopicRepository.create();
    await topics.replaceForEvaluation({
      ...SCOPE,
      topics: [
        {
          name: "Billing",
          centroid: padded(vectorOf("billing question 0")),
          p95Distance: 0.05,
          embeddingsModel: "openai/text-embedding-ada-002",
        },
      ],
    });
    const { service } = serviceOver(models, topics);

    const result = await service.cluster(window(textsOf("billing", 12)));

    if (result.kind !== "failed") throw new Error(`expected failed, got ${result.kind}`);
    expect(result.error).toBe(providerDown);
    expect(result.costUsd).toBeCloseTo(0.04);
  });
});

/** Embeds a topic name on its subject's axis, as a real model places a name near its texts. */
function namesNearTheirSubject(texts: readonly string[]): number[][] {
  return texts.map((text) => {
    const subject = Object.keys(NAMES).find((key) => NAMES[key] === text);
    return vectorOf(subject ? `${subject} topic` : text);
  });
}

function padded(vector: number[]): number[] {
  return [...vector, ...Array.from({ length: 1536 - vector.length }, () => 0)];
}

describe("TopicWindowClusteringService, for a test of an unsaved evaluation", () => {
  /** @scenario "A test window finds topics from scratch and keeps none" */
  it("finds a test's topics as a first window does, leaving the kept topics as they were", async () => {
    const { models } = modelsOver({});
    const { service, topics } = serviceOver(models);
    await service.cluster(window([...textsOf("login", 20), ...textsOf("pricing", 20)]));
    const kept = await topics.findForEvaluation(SCOPE);
    const texts = [...textsOf("billing", 20), ...textsOf("shipping", 20)];

    const result = await service.cluster({ ...window(texts), isTest: true });

    expect(result).toMatchObject({ kind: "clustered", mode: "first" });
    if (result.kind !== "clustered") return;
    expect(result.topics.toSorted()).toEqual(["Billing", "Shipping"]);
    expect(await topics.findForEvaluation(SCOPE)).toEqual(kept);
  });
});
