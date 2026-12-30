/**
 * How topics are named, as langevals names them: the samples each topic shows, the splits of at
 * most 150 samples, the prompts byte for byte, the forced `topicNames` tool and the closest pair
 * of names to tell apart. Sampling takes a seeded random source. Pure. ADR-262 decision 6.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import { HandledError } from "@langwatch/handled-error";

import { cosineDistance } from "./topic-vectors.rules.ts";

/** The tool every naming call is forced to answer with. */
export const TOPIC_NAMES_TOOL = "topicNames";
export const TOPIC_NAMES_TOOL_DESCRIPTION =
  'use this function to name the topics based on the examples provided, avoid using "and" or "&" in the name, try to name it with a single 2-3 words concept.';
/** Samples per subtopic, characters per sample and samples per topic in a naming request. */
export const NAMING_SAMPLES_PER_SUBTOPIC = 5;
export const NAMING_SAMPLE_CHARACTERS = 140;
export const NAMING_SAMPLES_PER_TOPIC = 30;
export const NAMING_SPLIT_MAX_SAMPLES = 150;
/** Names this close or closer by cosine distance are told apart, at most this many times. */
export const SIMILAR_NAME_DISTANCE = 0.6;
export const SIMILAR_NAME_ROUNDS = 3;

const gap = (spaces: number) => " ".repeat(spaces);

/** langevals' naming system prompt, the existing names appended when there are any. */
export function namingSystemPrompt({ existing }: { existing: readonly string[] }): string {
  const existingMessage =
    existing.length > 0
      ? `\n\nThose are the topics that already exist, avoid using any names that may overlap${gap(9)}in meaning with them, think how the current sample data is unique and different from those instead:\n\n${gap(12)}${existing.join("\n")}`
      : "";
  return [
    "You are a highly knowledgeable assistant tasked with taxonomy for naming topics",
    "based on a list of examples. Provide a single, descriptive name for each topic.",
    'Avoid using "and" or "&" in the name, try to summarize it with a single concept.',
    "Topic names should not be similar to each other, as the data is already organized,",
    `the disambiguation between two similar topics should be clear from the name alone.${gap(20)}${existingMessage}`,
  ].join(gap(17));
}

/** langevals' prompt for renaming two topics whose names are too close. */
export function pairSystemPrompt(): string {
  return [
    "You are a highly knowledgeable assistant tasked with taxonomy for naming topics,",
    "right now we have two topics with very similar names, and we need to disambiguate between them,",
    "to have a better name that really contrasts what one topic is about versus the other.",
    "Please look at the topics A and B and come up with a new, concise but constrasting name for each,",
    "based on their examples.",
  ].join(gap(21));
}

/** The user message of one naming call: each topic's samples under its index. */
export function namingUserMessage(topicSamples: readonly (readonly string[])[]): string {
  return topicSamples
    .map((samples, index) => `# Topic ${index} Samples\n\n${samples.join("\n")}`)
    .join("\n\n\n");
}

/** The user message of one pair call. */
export function pairUserMessage(input: {
  a: { name: string; samples: readonly string[] };
  b: { name: string; samples: readonly string[] };
}): string {
  return `# Topic A: ${input.a.name}\n\n${input.a.samples.join("\n")}\n\n# Topic B: ${input.b.name}\n\n${input.b.samples.join("\n")}`;
}

/** A random source in [0, 1), seeded from a string so a replay asks the same. */
export function seededRandom(seed: string): () => number {
  let state = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    state ^= seed.charCodeAt(i);
    state = Math.imul(state, 0x01000193) >>> 0;
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The items in a random order, as langevals' `sorted(x, key=lambda _: random())`. */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  return items
    .map((item) => ({ item, key: random() }))
    .toSorted((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

/** A topic's naming samples: 5 distinct texts per subtopic, cut to 140, shuffled, 30 at most. */
export function topicSamplesOf({
  subtopicTexts,
  random,
}: {
  subtopicTexts: readonly (readonly string[])[];
  random: () => number;
}): string[] {
  const perSubtopic = subtopicTexts.flatMap((texts) =>
    shuffled([...new Set(texts)], random)
      .slice(0, NAMING_SAMPLES_PER_SUBTOPIC)
      .map((text) => text.slice(0, NAMING_SAMPLE_CHARACTERS)),
  );
  return shuffled(perSubtopic, random).slice(0, NAMING_SAMPLES_PER_TOPIC);
}

/**
 * Topic indexes per naming call: a call closes once it holds the split's share of samples, and
 * before a topic would take it past 150, where langevals would overshoot.
 */
export function namingSplitsOf(topicSamples: readonly (readonly string[])[]): number[][] {
  const total = topicSamples.reduce((sum, samples) => sum + samples.length, 0);
  const splitPoint = Math.min(
    Math.ceil(total / Math.max(1, Math.ceil(total / NAMING_SPLIT_MAX_SAMPLES))),
    NAMING_SPLIT_MAX_SAMPLES,
  );
  const splits: number[][] = [];
  let batch: number[] = [];
  let count = 0;
  topicSamples.forEach((samples, index) => {
    if (batch.length > 0 && count + samples.length > NAMING_SPLIT_MAX_SAMPLES) {
      splits.push(batch);
      batch = [];
      count = 0;
    }
    batch.push(index);
    count += samples.length;
    if (count >= splitPoint) {
      splits.push(batch);
      batch = [];
      count = 0;
    }
  });
  if (batch.length > 0) splits.push(batch);
  return splits;
}

/** Two named topics to tell apart, or none when no pair of names is close enough. */
export type ClosestNamedPair =
  | { kind: "similar"; a: number; b: number; distance: number }
  | { kind: "none" };

/** The two named topics whose name embeddings are closest, scanning i then j as langevals does. */
export function closestNamedPair({
  names,
  embeddings,
}: {
  names: readonly (string | null)[];
  embeddings: readonly ArrayLike<number>[];
}): ClosestNamedPair {
  let closest = { a: -1, b: -1, distance: Infinity };
  for (let i = 0; i < names.length; i++) {
    for (let j = 0; j < names.length; j++) {
      if (i === j || !names[i] || !names[j]) continue;
      const distance = cosineDistance(embeddings[i]!, embeddings[j]!);
      if (distance < closest.distance) closest = { a: i, b: j, distance };
    }
  }
  return closest.a !== -1 && closest.distance <= SIMILAR_NAME_DISTANCE
    ? { kind: "similar", ...closest }
    : { kind: "none" };
}

const CONFIGURATION_REFUSALS: ReadonlySet<string> = new Set([
  "model_not_configured",
  "model_provider_disabled",
  "model_provider_unavailable",
  "model_restricted_for_feature",
  "model_restricted_for_execution",
  "model_execution_unavailable",
]);

/** A missing, disabled or refused model fails the window by name instead of leaving it unnamed. */
export function isConfigurationRefusal(error: unknown): boolean {
  return HandledError.isHandled(error) && CONFIGURATION_REFUSALS.has(error.code);
}

/** Each name once, in first-seen order. */
export function uniqueNamesOf(names: readonly string[]): string[] {
  return [...new Set(names)];
}
