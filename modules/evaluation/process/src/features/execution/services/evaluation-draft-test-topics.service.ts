/**
 * Test it on a topic clustering draft: the window's traces grouped in one call, from scratch,
 * keeping no topics, each trace answered with its topic. The call is one EVALUATION_TEST cost row.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import type {
  ExecuteEvaluationCommandData,
  OnlineEvaluationTestInput,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { TopicWindowClusteringResult } from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import { topicTextOf } from "../../../rules/evaluation-batch.rules.ts";
import {
  draftTestTraceOf,
  type DraftTestTraceInput,
  TIMED_OUT,
  TOO_LARGE,
} from "../../../rules/evaluation-draft-test.rules.ts";
import {
  topicResultOf,
  topicWindowFailureReasonOf,
} from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";

type TopicAnswer = NonNullable<NonNullable<ExecuteEvaluationCommandData["batch"]>["topic"]>;

/** Each text's answer from one grouping, or the error every trace reads, and its cost if known. */
type Grouping = Readonly<{ costUsd: number | null }> &
  (
    | Readonly<{ kind: "answered"; answers: readonly TopicAnswer[] }>
    | Readonly<{ kind: "error"; result: SingleEvaluationResult }>
  );

/** Each trace's topic, and what the grouping cost: null when its models have no known price. */
export async function groupDraftTopics({
  topics,
  costs,
  projectId,
  draft,
  userId,
  signal,
  inputs,
  tooLarge,
}: {
  topics: EvaluationTopics;
  costs: Pick<EvaluationCostService, "recordEntry">;
  projectId: string;
  draft: OnlineEvaluationTestInput["draft"];
  userId: string;
  signal: AbortSignal;
  inputs: readonly DraftTestTraceInput[];
  tooLarge: ReadonlySet<string>;
}): Promise<{ traces: OnlineEvaluationTestTrace[]; costUsd: number | null }> {
  const texts = inputs.map((input) =>
    tooLarge.has(input.traceId) ? "" : topicTextOf(input.variables),
  );
  const withText = inputs.flatMap((input, index) => (texts[index] ? [input] : []));
  const grouping = await groupingOf({
    topics,
    projectId,
    userId,
    signal,
    texts: texts.filter((text) => text.length > 0),
    onSpent: (amount) =>
      void recordDraftTestCost({
        costs,
        projectId,
        draft,
        userId,
        traceId: withText[0]?.traceId ?? "",
        result: { status: "processed", cost: { amount, currency: "USD" } },
      }),
  });
  const byTrace = new Map(
    withText.map((input, index) => [
      input.traceId,
      grouping.kind === "answered" ? grouping.answers[index] : undefined,
    ]),
  );
  const traces = inputs.map((input) =>
    draftTestTraceOf({ ...input, result: traceResultOf({ input, grouping, byTrace, tooLarge }) }),
  );
  return { traces, costUsd: grouping.costUsd };
}

/** A trace's answer: too large to read, the grouping's error, or its topic. */
function traceResultOf({
  input,
  grouping,
  byTrace,
  tooLarge,
}: {
  input: DraftTestTraceInput;
  grouping: Grouping;
  byTrace: ReadonlyMap<string, TopicAnswer | undefined>;
  tooLarge: ReadonlySet<string>;
}): SingleEvaluationResult {
  if (tooLarge.has(input.traceId)) return TOO_LARGE;
  if (grouping.kind === "error" && byTrace.has(input.traceId)) return grouping.result;
  const topic = byTrace.get(input.traceId) ?? { kind: "no_text" as const };
  return topicResultOf({ topic, isConversation: input.conversationId !== undefined });
}

/**
 * One grouping call over the texts; a failure or the deadline is every trace's error. A call still
 * running at the deadline is told to stop, and what it spent is recorded when it settles.
 */
async function groupingOf({
  topics,
  projectId,
  userId,
  signal,
  texts,
  onSpent,
}: {
  topics: EvaluationTopics;
  projectId: string;
  userId: string;
  signal: AbortSignal;
  texts: readonly string[];
  onSpent: (amount: number) => void;
}): Promise<Grouping> {
  if (texts.length === 0) return { kind: "answered", answers: [], costUsd: 0 };
  const run = Promise.resolve()
    .then(() =>
      topics.clusterWindow({
        projectId,
        monitorId: `test:${userId}`,
        seed: `test:${userId}`,
        texts: [...texts],
        isTest: true,
        signal,
      }),
    )
    .then((clustered) => {
      onSpent(clustered.costUsd ?? 0);
      return groupingAnsweredBy({ clustered, texts });
    })
    .catch((error: unknown): Grouping => {
      const result = signal.aborted ? TIMED_OUT : failureOf(error);
      return { kind: "error", result, costUsd: 0 };
    });
  const late = outOfTimeWhen(signal).then((result): Grouping => ({
    kind: "error",
    result,
    costUsd: 0,
  }));
  return Promise.race([run, late]);
}

/** A settled grouping as each text's answer. */
function groupingAnsweredBy({
  clustered,
  texts,
}: {
  clustered: TopicWindowClusteringResult;
  texts: readonly string[];
}): Grouping {
  const spent = clustered.costUsd;
  if (clustered.kind === "failed") {
    return { kind: "error", result: failureOf(clustered.error), costUsd: spent };
  }
  if (clustered.kind === "too_few_texts") {
    const { count, minimum } = clustered;
    return {
      kind: "answered",
      answers: texts.map(() => ({ kind: "too_few_texts", count, minimum })),
      costUsd: spent,
    };
  }
  const costUsd = clustered.costUsd === null ? null : clustered.costUsd / texts.length;
  return {
    kind: "answered",
    answers: texts.map((_, index) => ({
      kind: "topic",
      name: clustered.assignments[index] ?? null,
      costUsd,
    })),
    costUsd: spent,
  };
}

function failureOf(error: unknown): SingleEvaluationResult {
  return {
    status: "error",
    error_type: "TopicClusteringTestFailed",
    details: topicWindowFailureReasonOf(error),
    traceback: [],
  };
}
