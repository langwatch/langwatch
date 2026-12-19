import type { EvaluationRunData } from "@langwatch/evaluation-contract";

import {
  type BatchWindowRunCounts,
  batchCountsOfRuns,
} from "../../rules/evaluation-batch.rules.ts";
import { bucketStartOf, sumCounts } from "../../rules/online-evaluation-results.rules.ts";
import {
  MATCHED_RESULT_LABEL,
  type OnlineEvaluationBatchCountsQuery,
  OnlineEvaluationResultsRepository,
  type OnlineEvaluationResultBucket,
  type OnlineEvaluationResultBucketQuery,
  type OnlineEvaluationScoreQuery,
  type OnlineEvaluationScoreSpread,
} from "../online-evaluation-results.repository.ts";
import type { MemoryEvaluationRunRepository } from "./memory.evaluation-run.repository.ts";

/** A run without an origin predates the column: online unless a guardrail, as in ClickHouse. */
const isOnline = (run: EvaluationRunData): boolean =>
  run.origin === "online" || run.origin === "backfill" || (run.origin == null && !run.isGuardrail);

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
    const counted = countedRuns({ runs, conversationMonitorIds: input.conversationMonitorIds });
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

  async findBatchCounts(
    input: OnlineEvaluationBatchCountsQuery,
  ): Promise<(BatchWindowRunCounts | null)[]> {
    const runs = this.runs
      .findTenantRuns({ tenantId: input.tenantId })
      .filter((run) => run.evaluatorId === input.monitorId && run.batchPeriodEnd != null);
    return input.periodEndsMs.map((periodEndMs) => {
      const windowRuns = runs.flatMap((run) =>
        run.batchPeriodEnd === periodEndMs
          ? [
              {
                traceId: run.traceId ?? run.evaluationId,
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

/** The runs whose result counts: a conversation-level evaluation's latest per conversation. */
function countedRuns({
  runs,
  conversationMonitorIds = [],
}: {
  runs: readonly EvaluationRunData[];
  conversationMonitorIds?: readonly string[];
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
    if (!known || compareLatest(run, known) > 0) latest.set(key, run);
  }
  for (const run of latest.values()) counted.add(run);
  return counted;
}

/** Positive when `left` is the later run: by time, then by id in byte order, as ClickHouse. */
function compareLatest(left: EvaluationRunData, right: EvaluationRunData): number {
  const leftAt = left.scheduledAt ?? left.createdAt;
  const rightAt = right.scheduledAt ?? right.createdAt;
  if (leftAt !== rightAt) return leftAt - rightAt;
  if (left.evaluationId === right.evaluationId) return 0;
  return left.evaluationId < right.evaluationId ? -1 : 1;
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
  };
}
