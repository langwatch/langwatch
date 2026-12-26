import { createHash } from "node:crypto";

import {
  type EvaluationRunData,
  OTHER_TOPIC_LABEL,
  type ReviewBatchItem,
} from "@langwatch/evaluation-contract";

import { UNJUDGED_SKIP_REASONS } from "../../rules/evaluation-backfill.rules.ts";
import {
  batchItemKeyOf,
  isInBatchConversationSpan,
} from "../../rules/evaluation-batch-item.rules.ts";
import {
  type BatchWindowRunCounts,
  batchCountsOfRuns,
  batchItemOutcomeOf,
} from "../../rules/evaluation-batch.rules.ts";
import {
  bucketStartOf,
  shownFailureReasons,
  skipCodeFieldOf,
  sumCounts,
} from "../../rules/online-evaluation-results.rules.ts";
import {
  type FailureReason,
  type JudgedTrace,
  MATCHED_RESULT_LABEL,
  type OnlineEvaluationFailureReasonQuery,
  type OnlineEvaluationBatchCappedQuery,
  type OnlineEvaluationBatchConversationsQuery,
  type OnlineEvaluationBatchCountsQuery,
  type OnlineEvaluationBatchItems,
  type OnlineEvaluationBatchTracesQuery,
  type OnlineEvaluationJudgedTracesQuery,
  type OnlineEvaluationLatestResultQuery,
  OnlineEvaluationResultsRepository,
  type OnlineEvaluationResultBucket,
  type OnlineEvaluationResultBucketQuery,
  type OnlineEvaluationReviewSampleQuery,
  type OnlineEvaluationScoreQuery,
  type OnlineEvaluationScoreSpread,
  type OnlineEvaluationTopicCountsQuery,
  type OnlineEvaluationTopicOutcomeQuery,
  type OnlineEvaluationTopicOverlap,
  type OnlineEvaluationTopicWindow,
  type StoredLatestResult,
  type TopicItemCounts,
} from "../online-evaluation-results.repository.ts";
import type { MemoryEvaluationRunRepository } from "./memory.evaluation-run.repository.ts";

/** A run without an origin predates the column: online unless a guardrail, as in ClickHouse. */
const isOnline = (run: EvaluationRunData): boolean =>
  run.origin === "online" || run.origin === "backfill" || (run.origin == null && !run.isGuardrail);

/** What the run counts as in its batch window. */
const itemOf = ({
  run,
  byConversation,
}: {
  run: EvaluationRunData;
  byConversation: boolean;
}): string =>
  batchItemKeyOf({
    traceId: run.traceId || run.evaluationId,
    conversationId: run.conversationId,
    byConversation,
  });

/** The ClickHouse read's twin over the memory runs, each stored at its latest revision. */
export class MemoryOnlineEvaluationResultsRepository extends OnlineEvaluationResultsRepository {
  static create({
    runs,
  }: {
    runs: MemoryEvaluationRunRepository;
  }): MemoryOnlineEvaluationResultsRepository {
    return new MemoryOnlineEvaluationResultsRepository(runs);
  }

  private constructor(private readonly runs: MemoryEvaluationRunRepository) {
    super();
  }

  async findBuckets(
    input: OnlineEvaluationResultBucketQuery,
  ): Promise<OnlineEvaluationResultBucket[]> {
    const buckets = new Map<string, OnlineEvaluationResultBucket>();
    const runs = this.windowRuns(input);
    const { conversationMonitorIds, batchItems } = input;
    const counted = countedRuns({ runs, conversationMonitorIds, batchItems });
    for (const run of runs) {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      const start = bucketStartOf({
        ms: scheduledAt,
        granularity: input.granularity,
        timeZone: input.timeZone,
      });
      const version = input.byVersion ? (run.evaluatorVersion ?? null) : null;
      const key = `${run.evaluatorId}\u0000${start}\u0000${version}`;
      const known = buckets.get(key);
      const counts = sumCounts([
        ...(known ? [known] : []),
        countsOf({ run, scheduledAt, isCounted: counted.has(run) }),
      ]);
      buckets.set(key, { monitorId: run.evaluatorId, start, version, ...counts });
    }
    return [...buckets.values()].toSorted(
      (left, right) =>
        left.monitorId.localeCompare(right.monitorId) ||
        left.start - right.start ||
        (left.version ?? 0) - (right.version ?? 0),
    );
  }

  async findScoreSpread(
    input: OnlineEvaluationScoreQuery,
  ): Promise<OnlineEvaluationScoreSpread | null> {
    const runs = this.windowRuns({ ...input, monitorIds: [input.monitorId] });
    const counted = countedRuns({
      runs,
      conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
      batchItems: input.batchItems,
    });
    const scores = runs.flatMap((run) =>
      counted.has(run) && run.status === "processed" && run.score !== null ? [run.score] : [],
    );
    if (scores.length === 0 || input.bins < 1) return null;
    const min = Math.min(...scores);
    const max = Math.max(...scores);
    const counts = Array.from({ length: input.bins }, () => 0);
    for (const score of scores) {
      const index =
        max === min
          ? 0
          : Math.min(Math.floor(((score - min) / (max - min)) * input.bins), input.bins - 1);
      counts[index] = (counts[index] ?? 0) + 1;
    }
    return { min, max, counts };
  }

  async findBatchTraceIds(input: OnlineEvaluationBatchTracesQuery): Promise<string[]> {
    const judged = new Set(
      this.runs
        .findTenantRuns({ tenantId: input.tenantId })
        .filter((run) => run.evaluatorId === input.monitorId)
        .filter((run) => run.batchPeriodEnd === input.periodEndMs)
        .map((run) => run.traceId),
    );
    return input.traceIds.filter((traceId) => judged.has(traceId));
  }

  async findBatchConversationIds(
    input: OnlineEvaluationBatchConversationsQuery,
  ): Promise<string[]> {
    const judged = new Set(
      this.runs
        .findTenantRuns({ tenantId: input.tenantId })
        .filter((run) => run.evaluatorId === input.monitorId)
        .filter((run) => run.batchPeriodEnd === input.periodEndMs)
        .map((run) => run.conversationId),
    );
    return input.conversationIds.filter((id) => judged.has(id));
  }

  async findBatchCappedTraceIds(input: OnlineEvaluationBatchCappedQuery): Promise<string[]> {
    const listed = new Set(input.items);
    const latest = new Map<string, EvaluationRunData>();
    for (const run of this.runs.findTenantRuns({ tenantId: input.tenantId })) {
      if (run.evaluatorId !== input.monitorId || run.batchPeriodEnd !== input.periodEndMs) continue;
      const item = itemOf({ run, byConversation: input.byConversation });
      const known = latest.get(item);
      if (listed.has(item) && (!known || run.updatedAt >= known.updatedAt)) latest.set(item, run);
    }
    return [...latest.values()].flatMap((run) =>
      run.traceId && batchItemOutcomeOf({ status: run.status, reason: run.reason }) === "capped"
        ? [run.traceId]
        : [],
    );
  }

  async findBatchCounts(
    input: OnlineEvaluationBatchCountsQuery,
  ): Promise<(BatchWindowRunCounts | null)[]> {
    const runs = this.runs
      .findTenantRuns({ tenantId: input.tenantId })
      .filter((run) => run.evaluatorId === input.monitorId && run.batchPeriodEnd != null);
    const countsConversations = new Set(input.conversationEndsMs);
    return input.periodEndsMs.map((periodEndMs) => {
      const windowRuns = runs.flatMap((run) =>
        run.batchPeriodEnd === periodEndMs
          ? [
              {
                item: itemOf({ run, byConversation: countsConversations.has(periodEndMs) }),
                status: run.status,
                reason: run.reason ?? null,
                updatedAt: run.updatedAt,
                passed: run.passed ?? null,
                score: run.score ?? null,
              },
            ]
          : [],
      );
      return windowRuns.length === 0 ? null : batchCountsOfRuns(windowRuns);
    });
  }

  async findTopicOutcomeOverlap(
    input: OnlineEvaluationTopicOutcomeQuery,
  ): Promise<OnlineEvaluationTopicOverlap[]> {
    const topics = this.topicItems(input);
    return input.candidateMonitorIds.flatMap((monitorId) => {
      if (monitorId === input.monitorId) return [];
      const verdicts = this.verdictItems({ ...input, outcomeMonitorId: monitorId });
      const sharedItems = [...verdicts.keys()].filter((key) => topics.has(key)).length;
      return sharedItems > 0 ? [{ monitorId, sharedItems }] : [];
    });
  }

  async findTopicCounts(input: OnlineEvaluationTopicCountsQuery): Promise<TopicItemCounts[]> {
    const verdicts =
      input.outcomeMonitorId && input.outcomeMonitorId !== input.monitorId
        ? this.verdictItems({ ...input, outcomeMonitorId: input.outcomeMonitorId })
        : new Map<string, boolean>();
    const counts = new Map<string, TopicItemCounts>();
    for (const [key, topic] of this.topicItems(input)) {
      const known = counts.get(topic) ?? {
        topic,
        items: 0,
        conversations: 0,
        judged: 0,
        passed: 0,
      };
      const verdict = verdicts.get(key);
      counts.set(topic, {
        topic,
        items: known.items + 1,
        conversations: known.conversations + (key.startsWith("conversation:") ? 1 : 0),
        judged: known.judged + (verdict === undefined ? 0 : 1),
        passed: known.passed + (verdict === true ? 1 : 0),
      });
    }
    return [...counts.values()];
  }

  async findFailureReasons(input: OnlineEvaluationFailureReasonQuery): Promise<FailureReason[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    const runs = this.windowRuns({ ...input, monitorIds: [input.monitorId] });
    const counted = countedRuns({
      runs,
      conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
      batchItems: input.batchItems,
    });
    const counts = new Map<string, FailureReason>();
    for (const run of counted) {
      if (run.status !== "error" && run.status !== "skipped") continue;
      const text = ((run.status === "error" ? run.error : run.details) ?? "").trim();
      if (text === "") continue;
      const key = `${run.status}\u0000${text}`;
      const known = counts.get(key);
      counts.set(key, {
        status: run.status,
        message: text,
        count: (known?.count ?? 0) + 1,
        ...skipCodeFieldOf({ status: run.status, reason: known?.skipCode ?? run.reason }),
      });
    }
    return shownFailureReasons({ stored: [...counts.values()], limit: input.limit });
  }

  async findJudgedTraces(input: OnlineEvaluationJudgedTracesQuery): Promise<JudgedTrace[]> {
    const asked = new Set(input.traceIds);
    const judged = new Map<string, JudgedTrace>();
    for (const run of this.windowRuns({ ...input, monitorIds: [input.monitorId] })) {
      const { traceId } = run;
      if (!traceId || !asked.has(traceId) || !isGoodResult(run)) continue;
      const isAtVersion = (run.evaluatorVersion ?? null) === input.evaluatorVersion;
      const known = judged.get(traceId);
      judged.set(traceId, {
        traceId,
        atVersion: isAtVersion || (known?.atVersion ?? false),
        atOtherVersion: !isAtVersion || (known?.atOtherVersion ?? false),
      });
    }
    return [...judged.values()];
  }

  async findLatestResults(input: OnlineEvaluationLatestResultQuery): Promise<StoredLatestResult[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    const runs = this.windowRuns({ ...input, monitorIds: [input.monitorId] });
    const counted = countedRuns({
      runs,
      conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
      batchItems: input.batchItems,
    });
    return [...counted]
      .flatMap((run): StoredLatestResult[] => {
        const { status } = run;
        if (status !== "processed" && status !== "error" && status !== "skipped") return [];
        return [
          {
            evaluationId: run.evaluationId,
            traceId: run.traceId ?? "",
            conversationId: run.conversationId ?? null,
            scheduledAt: run.scheduledAt ?? run.createdAt,
            status,
            passed: run.passed ?? null,
            score: run.score ?? null,
            label: run.label ?? null,
            text: (status === "error" ? run.error : run.details) ?? null,
            ...skipCodeFieldOf({ status, reason: run.reason }),
          },
        ];
      })
      .toSorted(
        (left, right) =>
          right.scheduledAt - left.scheduledAt || byteOrder(right.evaluationId, left.evaluationId),
      )
      .slice(0, input.limit);
  }

  /** In id order: the pick is arbitrary here, where the ClickHouse read hashes by the seed. */
  async findReviewSample(input: OnlineEvaluationReviewSampleQuery): Promise<ReviewBatchItem[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    const runs = this.windowRuns({ ...input, monitorIds: [input.monitorId] });
    const counted = countedRuns({
      runs,
      conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
      batchItems: input.batchItems,
    });
    // The seed decides the order, as it does in ClickHouse; the two hashes differ.
    const orderOf = ({ evaluationId }: ReviewBatchItem): string =>
      createHash("sha256").update(`${input.seed}:${evaluationId}`).digest("hex");
    return [...counted]
      .flatMap(({ evaluationId, traceId, status, evaluatorVersion = null, ...run }) => {
        const answer = { passed: run.passed, score: run.score, label: run.label };
        const answered = Object.values(answer).some((value) => value !== null);
        if (status !== "processed" || !traceId || !answered) return [];
        return evaluatorVersion === input.version ? [{ evaluationId, traceId, ...answer }] : [];
      })
      .toSorted((left, right) => byteOrder(orderOf(left), orderOf(right)))
      .slice(0, input.limit);
  }

  /** Each item's latest processed result under one evaluation, keyed as the ClickHouse read. */
  private latestPerItem(
    input: OnlineEvaluationTopicWindow & { withVerdict?: boolean },
  ): Map<string, EvaluationRunData> {
    const latest = new Map<string, EvaluationRunData>();
    for (const run of this.windowRuns({ ...input, monitorIds: [input.monitorId] })) {
      const key = itemKeyOf(run);
      if (run.status !== "processed" || key === "") continue;
      if (input.withVerdict && run.passed == null) continue;
      const known = latest.get(key);
      if (!known || compareLatest(run, known) > 0) latest.set(key, run);
    }
    return latest;
  }

  private topicItems(input: OnlineEvaluationTopicWindow): Map<string, string> {
    return new Map(
      [...this.latestPerItem(input)].map(([key, run]) => [key, run.label ?? OTHER_TOPIC_LABEL]),
    );
  }

  private verdictItems(
    input: OnlineEvaluationTopicWindow & { outcomeMonitorId: string },
  ): Map<string, boolean> {
    const runs = this.latestPerItem({
      ...input,
      monitorId: input.outcomeMonitorId,
      withVerdict: true,
    });
    return new Map(
      [...runs].flatMap(([key, run]) => (run.passed == null ? [] : [[key, run.passed] as const])),
    );
  }

  private windowRuns(input: {
    tenantId: string;
    monitorIds: readonly string[];
    startMs: number;
    endMs: number;
  }): EvaluationRunData[] {
    const monitors = new Set(input.monitorIds);
    return this.runs.findTenantRuns({ tenantId: input.tenantId }).filter((run) => {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      return (
        monitors.has(run.evaluatorId) &&
        scheduledAt >= input.startMs &&
        scheduledAt < input.endMs &&
        isOnline(run)
      );
    });
  }
}

/** The batch runs a later one of the same item in the same window replaced. */
function supersededBatchRuns({
  runs,
  batchItems: { conversationSpans: spans },
}: {
  runs: readonly EvaluationRunData[];
  batchItems: OnlineEvaluationBatchItems;
}): ReadonlySet<EvaluationRunData> {
  const latest = new Map<string, EvaluationRunData>();
  const superseded = new Set<EvaluationRunData>();
  for (const run of runs) {
    const { evaluatorId: monitorId, batchPeriodEnd: periodEndMs } = run;
    if (periodEndMs == null) continue;
    const byConversation = isInBatchConversationSpan({ spans, monitorId, periodEndMs });
    const key = `${monitorId}\u0000${periodEndMs}\u0000${itemOf({ run, byConversation })}`;
    const known = latest.get(key);
    const isLater = !known || compareWritten(run, known) > 0;
    if (isLater) latest.set(key, run);
    if (known) superseded.add(isLater ? known : run);
  }
  return superseded;
}

/**
 * The runs whose result counts: a conversation-level evaluation's latest per conversation, and a
 * batch item's latest in its window.
 */
function countedRuns({
  runs,
  conversationMonitorIds = [],
  batchItems,
}: {
  runs: readonly EvaluationRunData[];
  conversationMonitorIds?: readonly string[];
  batchItems?: OnlineEvaluationBatchItems;
}): ReadonlySet<EvaluationRunData> {
  const byConversation = new Set(conversationMonitorIds);
  const latest = new Map<string, EvaluationRunData>();
  const counted = new Set<EvaluationRunData>();
  for (const run of runs) {
    if (!run.conversationId || !byConversation.has(run.evaluatorId)) {
      counted.add(run);
      continue;
    }
    const key = `${run.evaluatorId}\u0000${run.conversationId}`;
    const known = latest.get(key);
    if (!known || compareDatedThenWritten(run, known) > 0) latest.set(key, run);
  }
  for (const run of latest.values()) counted.add(run);
  if (batchItems) {
    for (const run of supersededBatchRuns({ runs, batchItems })) counted.delete(run);
  }
  return counted;
}

/** Processed, or skipped by the evaluator itself, not by what kept it from running. */
function isGoodResult(run: EvaluationRunData): boolean {
  if (run.status === "processed") return true;
  return run.status === "skipped" && !UNJUDGED_SKIP_REASONS.includes(run.reason ?? "");
}

/** Negative when `left` sorts first in byte order, as ClickHouse orders strings. */
function byteOrder(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** An item is its conversation, or its trace when it has none, the kind kept apart. */
function itemKeyOf(run: EvaluationRunData): string {
  if (run.conversationId) return `conversation:${run.conversationId}`;
  return run.traceId ? `trace:${run.traceId}` : "";
}

/** Positive when `left` is the later run: by time, then by id in byte order, as ClickHouse. */
function compareLatest(left: EvaluationRunData, right: EvaluationRunData): number {
  const leftAt = left.scheduledAt ?? left.createdAt;
  const rightAt = right.scheduledAt ?? right.createdAt;
  if (leftAt !== rightAt) return leftAt - rightAt;
  if (left.evaluationId === right.evaluationId) return 0;
  return left.evaluationId < right.evaluationId ? -1 : 1;
}

/** Positive when `left` was written later, then by id in byte order, as ClickHouse. */
function compareWritten(left: EvaluationRunData, right: EvaluationRunData): number {
  return left.updatedAt - right.updatedAt || byteOrder(left.evaluationId, right.evaluationId);
}

/** As `compareLatest`, but among runs of one time the later written wins, as in a batch window. */
function compareDatedThenWritten(left: EvaluationRunData, right: EvaluationRunData): number {
  const leftAt = left.scheduledAt ?? left.createdAt;
  const rightAt = right.scheduledAt ?? right.createdAt;
  return leftAt - rightAt || compareWritten(left, right);
}

type RunCounts = Omit<OnlineEvaluationResultBucket, "monitorId" | "start" | "version">;

/** A run's counts, or only its cost and tokens when its result does not count. */
function countsOf({
  run,
  scheduledAt,
  isCounted,
}: {
  run: EvaluationRunData;
  scheduledAt: number;
  isCounted: boolean;
}): RunCounts {
  const counts = runCountsOf(run, scheduledAt);
  if (isCounted) return counts;
  return {
    ...counts,
    runs: 0,
    errors: 0,
    skipped: 0,
    passed: 0,
    passCount: 0,
    matched: 0,
    scoreSum: 0,
    scoreCount: 0,
    labelCounts: {},
  };
}

function runCountsOf(run: EvaluationRunData, scheduledAt: number): RunCounts {
  const processed = run.status === "processed";
  return {
    runs: processed ? 1 : 0,
    errors: run.status === "error" ? 1 : 0,
    skipped: run.status === "skipped" ? 1 : 0,
    passed: processed && run.passed === true ? 1 : 0,
    passCount: processed && run.passed !== null ? 1 : 0,
    matched: processed && run.label === MATCHED_RESULT_LABEL ? 1 : 0,
    scoreSum: processed ? (run.score ?? 0) : 0,
    scoreCount: processed && run.score !== null ? 1 : 0,
    labelCounts: processed && run.label ? { [run.label]: 1 } : {},
    costUsd: run.costUsd ?? 0,
    costCount: run.costUsd == null ? 0 : 1,
    judgeInputTokens: run.judgeInputTokens ?? 0,
    judgeCacheReadTokens: run.judgeCacheReadTokens ?? 0,
    firstRunAt: scheduledAt,
    lastRunAt: scheduledAt,
    lastJudgedAt: run.updatedAt,
  };
}
