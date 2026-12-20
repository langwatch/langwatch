/**
 * Groups one online evaluation window's texts into topics and keeps the evaluation's topic set so
 * later windows assign to the same topics. ADR-262.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { EmbeddingsSpentError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import {
  TOPIC_FIRST_WINDOW_MIN_TEXTS,
  TOPIC_TEXT_MAX_CHARACTERS,
  TOPIC_WARD_MAX_ITEMS,
  type TopicWindowClusteringInput,
  type TopicWindowClusteringResult,
  type TopicWindowSignal,
} from "@langwatch/topic-contract";
import { z } from "zod";

import type {
  EvaluationTopicRepository,
  EvaluationTopicRow,
  NewEvaluationTopic,
} from "../repositories/evaluation-topic.repository.ts";
import {
  type AssignableTopic,
  type ClusterItem,
  evenSpreadOf,
  FIRST_WINDOW_P95_CEILING,
  type HierarchyTopic,
  isSameTopicName,
  meanP95Of,
  MINIMUM_UNASSIGNED_FOR_NEW_TOPICS,
  nearestTopicOf,
  repeatedTopicOf,
  topicHierarchyOf,
} from "../rules/topic-hierarchy.rules.ts";
import {
  type ClosestNamedPair,
  closestNamedPair,
  namingSplitsOf,
  namingSystemPrompt,
  namingUserMessage,
  pairSystemPrompt,
  pairUserMessage,
  seededRandom,
  SIMILAR_NAME_ROUNDS,
  TOPIC_NAMES_TOOL_DESCRIPTION,
  topicSamplesOf,
} from "../rules/topic-naming.rules.ts";
import { fixedSizeEmbedding } from "../rules/topic-vectors.rules.ts";
import {
  TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
  TopicWindowRebaseService,
} from "./topic-window-rebase.service.ts";

export { TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY };
export const TOPIC_WINDOW_NAMING_FEATURE_KEY = "analytics.topic_clustering_llm";
/** Attempts per naming split, and how long one naming call may take. */
const NAMING_ATTEMPTS = 2;
const NAMING_TIMEOUT_MS = 60_000;

type WindowModels = Pick<ModelProviderApi, "embedTexts" | "judgeStructured">;

type WindowInput = TopicWindowClusteringInput & { signal?: TopicWindowSignal };

/** A kept topic as a window assigns to it. */
type StableTopic = Pick<EvaluationTopicRow, "name" | "centroid" | "p95Distance">;

/** A topic the evaluation already keeps, as new topics are matched against it. */
type KnownTopic = AssignableTopic & Readonly<{ name: string }>;

/** A topic found in this window, with the window items it holds and its naming samples. */
type FoundTopic = Readonly<{ found: HierarchyTopic; samples: string[] }>;

/** The window's cost: the sum of its priced parts, or unpriced when no part had a price. */
type CostTotal = { kind: "priced"; costUsd: number } | { kind: "unpriced" };

/** Each priced part of the window; null parts could not be priced. */
class CostTally {
  readonly #parts: (number | null)[] = [];
  add(costUsd: number | null): void {
    this.#parts.push(costUsd);
  }
  total(): CostTotal {
    const priced = this.#parts.filter((part): part is number => part !== null);
    return priced.length === 0
      ? { kind: "unpriced" }
      : { kind: "priced", costUsd: priced.reduce((sum, part) => sum + part, 0) };
  }
}

/** The result's `costUsd`: null when no part of the window could be priced. */
function resultCostUsd(cost: CostTally): { costUsd: number | null } {
  const total = cost.total();
  return { costUsd: total.kind === "priced" ? total.costUsd : null };
}

const nonEmpty = z.string().trim().min(1);
const pairNamesSchema = z.object({ topic_a: nonEmpty, topic_b: nonEmpty });

/** One naming call's forced answer, `topic_0..topic_{size-1}`, built once per split size. */
const namingSchemas = new Map<number, ReturnType<typeof buildNamingSchema>>();
function buildNamingSchema({ size }: { size: number }) {
  const shape = Object.fromEntries(
    Array.from({ length: size }, (_, position) => [`topic_${position}`, nonEmpty]),
  );
  return z.object(shape).describe(TOPIC_NAMES_TOOL_DESCRIPTION);
}
function namingSchemaOf({ size }: { size: number }): ReturnType<typeof buildNamingSchema> {
  const cached = namingSchemas.get(size);
  if (cached) return cached;
  const schema = buildNamingSchema({ size });
  namingSchemas.set(size, schema);
  return schema;
}

export class TopicWindowClusteringService {
  static create(deps: {
    models: WindowModels;
    topics: EvaluationTopicRepository;
  }): TopicWindowClusteringService {
    const rebase = TopicWindowRebaseService.create({ models: deps.models });
    return new TopicWindowClusteringService(deps.models, deps.topics, rebase);
  }

  private constructor(
    private readonly models: WindowModels,
    private readonly topics: EvaluationTopicRepository,
    private readonly rebase: TopicWindowRebaseService,
  ) {}

  async cluster(input: WindowInput): Promise<TopicWindowClusteringResult> {
    const scope = { projectId: input.projectId, monitorId: input.monitorId };
    const stored = await this.topics.findForEvaluation(scope);
    if (stored.length === 0 && input.texts.length < TOPIC_FIRST_WINDOW_MIN_TEXTS) {
      return tooFew(input.texts.length);
    }
    const texts = input.texts.map((text) => text.slice(0, TOPIC_TEXT_MAX_CHARACTERS));
    const cost = new CostTally();
    const embedded = await this.models
      .embedTexts({
        projectId: input.projectId,
        featureKey: TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
        texts,
        ...(input.signal ? { signal: input.signal } : {}),
      })
      .catch((error: unknown) => {
        if (error instanceof EmbeddingsSpentError) return error;
        throw error;
      });
    if (embedded instanceof EmbeddingsSpentError) {
      return { kind: "failed", costUsd: embedded.costUsd, error: embedded.cause };
    }
    cost.add(embedded.costUsd);
    try {
      return await this.clusterEmbedded({ input, stored, texts, embedded, cost });
    } catch (error) {
      const { costUsd } = resultCostUsd(cost);
      if (!costUsd) throw error;
      return { kind: "failed", costUsd, error };
    }
  }

  /** The window once its texts are embedded: first-window topics, or the stored ones. */
  private async clusterEmbedded({
    input,
    stored,
    texts,
    embedded,
    cost,
  }: {
    input: WindowInput;
    stored: readonly EvaluationTopicRow[];
    texts: readonly string[];
    embedded: Readonly<{ model: string; embeddings: readonly (readonly number[])[] }>;
    cost: CostTally;
  }): Promise<TopicWindowClusteringResult> {
    const scope = { projectId: input.projectId, monitorId: input.monitorId };
    const model = embedded.model;
    const items: ClusterItem[] = texts.map((text, index) => ({
      index,
      text,
      vector: fixedSizeEmbedding(embedded.embeddings[index] ?? []),
    }));
    const random = seededRandom(input.seed);
    const sameModel = stored.length > 0 && stored.every((row) => row.embeddingsModel === model);

    if (!sameModel) {
      if (items.length < TOPIC_FIRST_WINDOW_MIN_TEXTS) return tooFew(items.length, cost);
      const { projectId, signal } = input;
      const { topics: rebased, costUsd } = await this.rebase
        .rebase({ projectId, ...(signal ? { signal } : {}), stored, items, model })
        .catch((error: unknown) => {
          // The part embedded before the failure was spent: the failed window reports it, with
          // the provider's own error.
          if (!(error instanceof EmbeddingsSpentError)) throw error;
          cost.add(error.costUsd);
          throw error.cause;
        });
      if (costUsd !== undefined) cost.add(costUsd);
      if (rebased.length > 0) {
        await this.topics.replaceForEvaluation({ ...scope, topics: rebased });
        return this.clusterStable({ input, stored: rebased, items, model, random, cost });
      }
      return this.clusterFirst({ input, items, model, random, cost });
    }

    return this.clusterStable({ input, stored, items, model, random, cost });
  }

  /** A window with no topics to reuse: finds and names its own, which replace the stored set. */
  private async clusterFirst({
    input,
    items,
    model,
    random,
    cost,
  }: {
    input: WindowInput;
    items: ClusterItem[];
    model: string;
    random: () => number;
    cost: CostTally;
  }): Promise<TopicWindowClusteringResult> {
    const named = await this.findAndName({
      input,
      items,
      ceiling: FIRST_WINDOW_P95_CEILING,
      known: [],
      random,
      cost,
    });
    // Topics found but none named would read as a window with no topics, so it fails instead.
    if (named.topics.length === 0 && named.namingError !== undefined) throw named.namingError;
    const scope = { projectId: input.projectId, monitorId: input.monitorId };
    await this.topics.replaceForEvaluation({ ...scope, topics: rowsOf(named, model) });
    return {
      kind: "clustered",
      mode: "first",
      assignments: assignmentsOf({ items, found: named.topics, names: named.names }),
      topics: uniqueNamesOf(named.names),
      ...resultCostUsd(cost),
      embeddingsModel: model,
    };
  }

  /** A window over stored topics: each item joins its nearest, and enough misfits make new ones. */
  private async clusterStable({
    input,
    stored,
    items,
    model,
    random,
    cost,
  }: {
    input: WindowInput;
    stored: readonly StableTopic[];
    items: ClusterItem[];
    model: string;
    random: () => number;
    cost: CostTally;
  }): Promise<TopicWindowClusteringResult> {
    const scope = { projectId: input.projectId, monitorId: input.monitorId };
    const storedTopics: AssignableTopic[] = stored.map((row) => ({
      centroid: row.centroid,
      p95: row.p95Distance,
    }));
    const assignments: (string | null)[] = items.map((item) => {
      const nearest = nearestTopicOf({ vector: item.vector, topics: storedTopics });
      return nearest.kind === "nearest" ? stored[nearest.index]!.name : null;
    });
    const unassigned = items.filter((item) => assignments[item.index] === null);
    let added: string[] = [];
    if (unassigned.length > MINIMUM_UNASSIGNED_FOR_NEW_TOPICS) {
      const named = await this.findAndName({
        input,
        items: unassigned,
        ceiling: meanP95Of(storedTopics),
        known: stored.map((row) => ({
          name: row.name,
          centroid: row.centroid,
          p95: row.p95Distance,
        })),
        random,
        cost,
      });
      await this.topics.addForEvaluation({ ...scope, topics: rowsOf(named, model) });
      const fresh = assignmentsOf({ items: unassigned, found: named.topics, names: named.names });
      unassigned.forEach((item, position) => {
        assignments[item.index] = fresh[position] ?? null;
      });
      added = named.names;
    }
    return {
      kind: "clustered",
      mode: "stable",
      assignments,
      topics: uniqueNamesOf([...stored.map((row) => row.name), ...added]),
      ...resultCostUsd(cost),
      embeddingsModel: model,
    };
  }

  /**
   * Ward on an even spread of the items, then names; only named topics are kept. A topic that
   * repeats a known one, by centroid or by name, takes the known name (ADR-262 decision 5).
   */
  private async findAndName(input: {
    input: WindowInput;
    items: readonly ClusterItem[];
    ceiling: number;
    known: readonly KnownTopic[];
    random: () => number;
    cost: CostTally;
  }): Promise<{ topics: HierarchyTopic[]; names: string[]; namingError?: unknown }> {
    const spread = evenSpreadOf({ count: input.items.length, limit: TOPIC_WARD_MAX_ITEMS });
    const found = topicHierarchyOf({
      items: spread.map((position) => input.items[position]!),
      p95Ceiling: input.ceiling,
    }).map((topic) => ({ topic, repeats: repeatedTopicOf({ topic, stored: input.known }) }));
    const fresh = found.flatMap(({ topic, repeats }) =>
      repeats.kind === "none"
        ? [
            {
              found: topic,
              samples: topicSamplesOf({
                subtopicTexts: topic.subtopics.map((members) => members.map((item) => item.text)),
                random: input.random,
              }),
            },
          ]
        : [],
    );
    const { names, namingError } = await this.nameTopics({
      ...input,
      found: fresh,
      existing: uniqueNamesOf(input.known.map((topic) => topic.name)),
    });
    let next = 0;
    const kept = found.flatMap(({ topic, repeats }) => {
      if (repeats.kind === "nearest") return [{ topic, name: input.known[repeats.index]!.name }];
      const name = names[next++];
      if (!name) return [];
      const known = input.known.find((candidate) => isSameTopicName(candidate.name, name));
      return [{ topic, name: known?.name ?? name }];
    });
    return {
      topics: kept.map(({ topic }) => topic),
      names: kept.map(({ name }) => name),
      ...(namingError === undefined ? {} : { namingError }),
    };
  }

  /**
   * langevals' split naming, then up to three renames of the closest pair of names. A split that
   * failed leaves its topics unnamed; `namingError` is the last failure, when any split failed.
   */
  private async nameTopics(input: {
    input: WindowInput;
    found: readonly FoundTopic[];
    existing: readonly string[];
    cost: CostTally;
  }): Promise<{ names: (string | null)[]; namingError?: unknown }> {
    const samples = input.found.map((topic) => topic.samples);
    const names: (string | null)[] = samples.map(() => null);
    const failures: unknown[] = [];
    const onFailure = (error: unknown) => failures.push(error);
    for (const split of namingSplitsOf(samples)) {
      const answer = await this.judgeWithRetry({
        onFailure,
        input: input.input,
        system: namingSystemPrompt({ existing: input.existing }),
        user: namingUserMessage(split.map((index) => samples[index]!)),
        schema: namingSchemaOf({ size: split.length }),
        cost: input.cost,
      });
      split.forEach((index, position) => {
        names[index] = answer?.[`topic_${position}`] ?? null;
      });
    }
    for (let round = 0; round < SIMILAR_NAME_ROUNDS; round++) {
      const pair = await this.closestPair({ input: input.input, names, cost: input.cost });
      if (pair.kind === "none") break;
      const answer = await this.judgeWithRetry({
        onFailure,
        input: input.input,
        system: pairSystemPrompt(),
        user: pairUserMessage({
          a: { name: names[pair.a]!, samples: samples[pair.a]! },
          b: { name: names[pair.b]!, samples: samples[pair.b]! },
        }),
        schema: pairNamesSchema,
        cost: input.cost,
      });
      if (!answer) break;
      names[pair.a] = answer.topic_a;
      names[pair.b] = answer.topic_b;
    }
    return failures.length === 0 ? { names } : { names, namingError: failures.at(-1) };
  }

  private async closestPair(input: {
    input: WindowInput;
    names: readonly (string | null)[];
    cost: CostTally;
  }): Promise<ClosestNamedPair> {
    const named = input.names.filter((name): name is string => Boolean(name));
    if (named.length < 2) return { kind: "none" };
    const embedded = await this.models.embedTexts({
      projectId: input.input.projectId,
      featureKey: TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
      texts: named,
      ...(input.input.signal ? { signal: input.input.signal } : {}),
    });
    input.cost.add(embedded.costUsd);
    let next = 0;
    const embeddings = input.names.map((name) =>
      name ? fixedSizeEmbedding(embedded.embeddings[next++] ?? []) : new Float32Array(0),
    );
    return closestNamedPair({ names: input.names, embeddings });
  }

  /**
   * One forced naming call, tried twice; a split that fails both times answers nothing and hands
   * its last error to `onFailure`. Deterministic, so a model that refuses a temperature gets none.
   */
  private async judgeWithRetry<Schema extends z.ZodType>(input: {
    onFailure: (error: unknown) => void;
    input: WindowInput;
    system: string;
    user: string;
    schema: Schema;
    cost: CostTally;
  }): Promise<z.infer<Schema> | undefined> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= NAMING_ATTEMPTS; attempt++) {
      try {
        const answer = await this.models.judgeStructured({
          projectId: input.input.projectId,
          featureKey: TOPIC_WINDOW_NAMING_FEATURE_KEY,
          system: input.system,
          messages: [{ role: "user", content: [{ type: "text", text: input.user }] }],
          schema: input.schema,
          timeoutMs: NAMING_TIMEOUT_MS,
          deterministic: true,
          maxRetries: 0,
          ...(input.input.signal ? { signal: input.input.signal } : {}),
        });
        input.cost.add(answer.costUsd);
        return answer.object;
      } catch (error) {
        if (input.input.signal?.aborted || isConfigurationRefusal(error)) throw error;
        lastError = error;
      }
    }
    input.onFailure(lastError);
    return undefined;
  }
}

/** A missing, disabled or refused model fails the window by name instead of leaving it unnamed. */
function isConfigurationRefusal(error: unknown): boolean {
  return HandledError.isHandled(error) && CONFIGURATION_REFUSALS.has(error.code);
}
const CONFIGURATION_REFUSALS = new Set<string>([
  "model_not_configured",
  "model_provider_disabled",
  "model_provider_unavailable",
  "model_restricted_for_feature",
  "model_restricted_for_execution",
  "model_execution_unavailable",
]);

/** Each name once, in first-seen order. */
function uniqueNamesOf(names: readonly string[]): string[] {
  return [...new Set(names)];
}

function tooFew(count: number, cost?: CostTally): TopicWindowClusteringResult {
  const costUsd = cost ? resultCostUsd(cost).costUsd : 0;
  return { kind: "too_few_texts", count, minimum: TOPIC_FIRST_WINDOW_MIN_TEXTS, costUsd };
}

function rowsOf(
  named: { topics: readonly HierarchyTopic[]; names: readonly string[] },
  embeddingsModel: string,
): NewEvaluationTopic[] {
  return named.topics.map((topic, index) => ({
    name: named.names[index]!,
    centroid: [...topic.centroid],
    p95Distance: topic.p95,
    embeddingsModel,
  }));
}

/** Ward members get their topic; every other item the nearest topic within 1.1 times its p95. */
function assignmentsOf(input: {
  items: readonly ClusterItem[];
  found: readonly HierarchyTopic[];
  names: readonly string[];
}): (string | null)[] {
  const byItem = new Map<number, string>();
  input.found.forEach((topic, index) => {
    for (const item of topic.items) byItem.set(item.index, input.names[index]!);
  });
  const spread = new Set(
    evenSpreadOf({ count: input.items.length, limit: TOPIC_WARD_MAX_ITEMS }).map(
      (position) => input.items[position]!.index,
    ),
  );
  return input.items.map((item) => {
    const member = byItem.get(item.index);
    if (member !== undefined) return member;
    if (spread.has(item.index)) return null;
    const nearest = nearestTopicOf({ vector: item.vector, topics: input.found });
    return nearest.kind === "nearest" ? input.names[nearest.index]! : null;
  });
}
