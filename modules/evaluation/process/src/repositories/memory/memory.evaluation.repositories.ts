import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { memoryObjectStorage } from "@langwatch/process-stores";

import { isOnlineRun } from "../../rules/evaluation-online-origin.rules.ts";
import { evaluatorErrorCodeOf } from "../../rules/evaluator-error-code.rules.ts";
import { compareProjectEvaluators } from "../../rules/evaluator-project-usage.rules.ts";
import type { EvaluationAnalyticsFoldCacheRepository } from "../evaluation-analytics-fold-cache.repository.ts";
import type { EvaluationRepositories } from "../evaluation.repositories.ts";
import {
  MonitorPerformanceRepository,
  type EvaluatorOutcomeRow,
  type EvaluatorOutcomeRowQuery,
  type EvaluatorProjectUsageRow,
  type EvaluatorProjectUsageRowQuery,
  type EvaluatorTypeUsageRow,
  type EvaluatorTypeUsageRowQuery,
  type EvaluatorTypeVersionRowQuery,
  type EvaluatorTypeVersionRead,
  type EvaluatorTypeVersionRow,
  type MonitorPerformanceBucket,
  type OnlineRunTallyQuery,
  type OnlineRunTallyRow,
  type ProjectLastRunRow,
} from "../monitor-performance.repository.ts";
import { ObjectStorageEvaluationLangevalsStagingRepository } from "../object-storage/object-storage.evaluation-langevals-staging.repository.ts";
import { MemoryEvaluationBackfillRepository } from "./memory.evaluation-backfill.repository.ts";
import { MemoryEvaluationBatchWindowRepository } from "./memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationConversationMarkRepository } from "./memory.evaluation-conversation-mark.repository.ts";
import { MemoryEvaluationCostRepository } from "./memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailyCheckRepository } from "./memory.evaluation-daily-check.repository.ts";
import { MemoryEvaluationInputRepository } from "./memory.evaluation-input.repository.ts";
import { MemoryEvaluationLateCallRepository } from "./memory.evaluation-late-call.repository.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "./memory.evaluation-microbatch-queue.repository.ts";
import { MemoryEvaluationReviewBatchRepository } from "./memory.evaluation-review-batch.repository.ts";
import { MemoryEvaluationRunRepository } from "./memory.evaluation-run.repository.ts";
import { MemoryEvaluationStoredErrorRepository } from "./memory.evaluation-stored-error.repository.ts";
import { MemoryEvaluationStoredSizeRepository } from "./memory.evaluation-stored-size.repository.ts";
import { MemoryEvaluationStuckRunRepository } from "./memory.evaluation-stuck-run.repository.ts";
import { MemoryMonitorErrorRateRepository } from "./memory.monitor-error-rate.repository.ts";
import { MemoryOnlineEvaluationEstimateCacheRepository } from "./memory.online-evaluation-estimate-cache.repository.ts";
import { MemoryOnlineEvaluationResultsRepository } from "./memory.online-evaluation-results.repository.ts";

/** The trend over no traces; outcome counts fold over the memory runs. */
class MemoryMonitorPerformanceRepository extends MonitorPerformanceRepository {
  static create({
    runs,
  }: {
    runs: MemoryEvaluationRunRepository;
  }): MemoryMonitorPerformanceRepository {
    return new MemoryMonitorPerformanceRepository(runs);
  }

  private constructor(private readonly runs: MemoryEvaluationRunRepository) {
    super();
  }

  async findBuckets(): Promise<MonitorPerformanceBucket[]> {
    return [];
  }

  async findOutcomeRows(input: EvaluatorOutcomeRowQuery): Promise<EvaluatorOutcomeRow[]> {
    return [...new Set(input.tenantIds)].flatMap((tenantId) =>
      this.findTenantOutcomeRows({ ...input, tenantId }),
    );
  }

  async findLastRunRows(
    input: Omit<EvaluatorOutcomeRowQuery, "limitPerTenant">,
  ): Promise<ProjectLastRunRow[]> {
    return [...new Set(input.tenantIds)].flatMap((tenantId) => {
      let lastRunAt = Number.NEGATIVE_INFINITY;
      for (const run of this.runs.findTenantRuns({ tenantId })) {
        const at = run.scheduledAt ?? run.createdAt;
        if (at >= input.since && at < input.until && at > lastRunAt) lastRunAt = at;
      }
      return Number.isFinite(lastRunAt) ? [{ tenantId, lastRunAt }] : [];
    });
  }

  private findTenantOutcomeRows(
    input: Omit<EvaluatorOutcomeRowQuery, "tenantIds"> & { tenantId: string },
  ): EvaluatorOutcomeRow[] {
    const rows = new Map<string, EvaluatorOutcomeRow>();
    for (const run of this.runs.findTenantRuns({ tenantId: input.tenantId })) {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      if (scheduledAt < input.since || scheduledAt >= input.until) continue;
      const isError = run.status === "error";
      const errorCode = isError ? evaluatorErrorCodeOf(run.error, { reason: run.reason }) : "";
      const key = `${run.evaluatorId}\u0000${errorCode}`;
      const row = rows.get(key) ?? {
        tenantId: input.tenantId,
        evaluatorId: run.evaluatorId,
        evaluatorType: run.evaluatorType,
        errorCode,
        runs: 0,
        errors: 0,
        skipped: 0,
        lastErrorAt: null,
      };
      row.runs += 1;
      if (run.status === "skipped") row.skipped += 1;
      if (isError) {
        row.errors += 1;
        const settledAt = run.completedAt ?? run.updatedAt;
        row.lastErrorAt = Math.max(row.lastErrorAt ?? 0, settledAt);
      }
      rows.set(key, row);
    }
    return [...rows.values()].slice(0, input.limitPerTenant);
  }

  async findTypeUsageRows(input: EvaluatorTypeUsageRowQuery): Promise<EvaluatorTypeUsageRow[]> {
    const rows = new Map<string, EvaluatorTypeUsageRow & { tenants: Set<string> }>();
    for (const { tenantId, run } of this.runs.findEveryRun()) {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      if (scheduledAt < input.since || scheduledAt >= input.until) continue;
      const row = rows.get(run.evaluatorType) ?? {
        evaluatorType: run.evaluatorType,
        projects: 0,
        runs: 0,
        errors: 0,
        skipped: 0,
        errorsByCode: {},
        tenants: new Set<string>(),
      };
      row.tenants.add(tenantId);
      row.runs += 1;
      if (run.status === "skipped") row.skipped += 1;
      if (run.status === "error") {
        row.errors += 1;
        const code = evaluatorErrorCodeOf(run.error, { reason: run.reason });
        row.errorsByCode[code] = (row.errorsByCode[code] ?? 0) + 1;
      }
      rows.set(run.evaluatorType, row);
    }
    return [...rows.values()]
      .map(({ tenants, ...row }) => ({ ...row, projects: tenants.size }))
      .toSorted((a, b) => b.runs - a.runs || (a.evaluatorType < b.evaluatorType ? -1 : 1))
      .slice(0, input.limit);
  }

  async findTypeVersionRows(
    input: EvaluatorTypeVersionRowQuery,
  ): Promise<EvaluatorTypeVersionRead> {
    const evaluators = new Map<string, { type: string; runs: number; versioned: number }>();
    for (const { tenantId, run } of this.runs.findEveryRun()) {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      if (scheduledAt < input.since || scheduledAt >= input.until) continue;
      const key = `${tenantId}\u0000${run.evaluatorId}\u0000${run.evaluatorType}`;
      const evaluator = evaluators.get(key) ?? { type: run.evaluatorType, runs: 0, versioned: 0 };
      evaluator.runs += 1;
      if (run.evaluatorVersion != null) evaluator.versioned += 1;
      evaluators.set(key, evaluator);
    }
    const rows = new Map<string, EvaluatorTypeVersionRow>();
    for (const evaluator of evaluators.values()) {
      const row = rows.get(evaluator.type) ?? {
        evaluatorType: evaluator.type,
        runs: 0,
        versionedRuns: 0,
        evaluators: 0,
        versionedEvaluators: 0,
        mixedEvaluators: 0,
      };
      row.runs += evaluator.runs;
      row.versionedRuns += evaluator.versioned;
      row.evaluators += 1;
      if (evaluator.versioned > 0) row.versionedEvaluators += 1;
      if (evaluator.versioned > 0 && evaluator.versioned < evaluator.runs) row.mixedEvaluators += 1;
      rows.set(evaluator.type, row);
    }
    return {
      rows: [...rows.values()].toSorted(
        (a, b) => b.runs - a.runs || (a.evaluatorType < b.evaluatorType ? -1 : 1),
      ),
      unreadServers: 0,
    };
  }

  async findOnlineRunTallies(input: OnlineRunTallyQuery): Promise<OnlineRunTallyRow[]> {
    const evaluatorIds = new Set(input.evaluatorIds);
    const rows = new Map<string, OnlineRunTallyRow>();
    for (const run of this.runs.findTenantRuns({ tenantId: input.tenantId })) {
      if (!isTalliedRun({ run, evaluatorIds })) continue;
      if ((run.scheduledAt ?? run.createdAt) < input.since) continue;
      if (run.status === "scheduled" || run.status === "in_progress") continue;
      const engine = run.engine ?? null;
      const key = `${engine}\u0000${run.evaluatorType}`;
      const row = rows.get(key) ?? {
        engine,
        evaluatorType: run.evaluatorType,
        runs: 0,
        errors: 0,
        skipped: 0,
      };
      if (run.status === "skipped") row.skipped += 1;
      else row.runs += 1;
      if (run.status === "error") row.errors += 1;
      rows.set(key, row);
    }
    return [...rows.values()];
  }

  async findTypeProjectRows(
    input: EvaluatorProjectUsageRowQuery,
  ): Promise<EvaluatorProjectUsageRow[]> {
    const rows = new Map<string, TypeProjectFold>();
    for (const { tenantId, run } of this.runs.findEveryRun()) {
      const scheduledAt = run.scheduledAt ?? run.createdAt;
      if (scheduledAt < input.since || scheduledAt >= input.until) continue;
      if (run.evaluatorType !== input.evaluatorType) continue;
      rows.set(
        tenantId,
        foldTypeProjectRun({ row: rows.get(tenantId), tenantId, run, scheduledAt, input }),
      );
    }
    return [...rows.values()]
      .map(({ seen: _seen, ...row }) => ({
        ...row,
        evaluators: row.evaluators.toSorted(compareProjectEvaluators),
      }))
      .toSorted((a, b) => b.runs - a.runs || (a.tenantId < b.tenantId ? -1 : 1))
      .slice(0, input.limit);
  }
}

type TypeProjectFold = EvaluatorProjectUsageRow & { seen: Set<string> };

/** One run of the type added to its project's row; its evaluator is kept up to the cap. */
function foldTypeProjectRun({
  row: found,
  tenantId,
  run,
  scheduledAt,
  input,
}: {
  row: TypeProjectFold | undefined;
  tenantId: string;
  run: EvaluationRunData;
  scheduledAt: number;
  input: EvaluatorProjectUsageRowQuery;
}): TypeProjectFold {
  const row = found ?? {
    tenantId,
    runs: 0,
    errors: 0,
    lastRunAt: scheduledAt,
    evaluators: [],
    seen: new Set<string>(),
  };
  row.runs += 1;
  if (run.status === "error") row.errors += 1;
  row.lastRunAt = Math.max(row.lastRunAt, scheduledAt);
  const key = `${run.evaluatorId}\u0000${run.isGuardrail}`;
  if (!row.seen.has(key) && row.seen.size < input.evaluatorsPerRow) {
    row.seen.add(key);
    row.evaluators.push({ evaluatorId: run.evaluatorId, guardrail: run.isGuardrail });
  }
  return row;
}

/** No cache tier in memory: the durable store is already as fast as a cache. */
export class MemoryEvaluationAnalyticsFoldCacheRepository implements EvaluationAnalyticsFoldCacheRepository {
  private constructor() {}

  static create(): MemoryEvaluationAnalyticsFoldCacheRepository {
    return new MemoryEvaluationAnalyticsFoldCacheRepository();
  }

  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State> {
    return store;
  }
}

export class MemoryEvaluationRepositories {
  static readonly requires = [] as const;

  static create(): EvaluationRepositories {
    const runs = MemoryEvaluationRunRepository.create();
    return {
      costs: MemoryEvaluationCostRepository.create(),
      runs,
      monitorPerformance: MemoryMonitorPerformanceRepository.create({ runs }),
      analyticsFoldCache: MemoryEvaluationAnalyticsFoldCacheRepository.create(),
      monitorErrorRates: MemoryMonitorErrorRateRepository.create(),
      microbatchQueue: MemoryEvaluationMicrobatchQueueRepository.create(),
      conversationMarks: MemoryEvaluationConversationMarkRepository.create(),
      lateCalls: MemoryEvaluationLateCallRepository.create(),
      batchWindows: MemoryEvaluationBatchWindowRepository.create(),
      reviewBatches: MemoryEvaluationReviewBatchRepository.create(),
      dailyChecks: MemoryEvaluationDailyCheckRepository.create(),
      backfills: MemoryEvaluationBackfillRepository.create(),
      estimateCache: MemoryOnlineEvaluationEstimateCacheRepository.create(),
      onlineResults: MemoryOnlineEvaluationResultsRepository.create({ runs }),
      storedErrors: MemoryEvaluationStoredErrorRepository.create(),
      stuckRuns: MemoryEvaluationStuckRunRepository.create({ runs }),
      storedSizes: MemoryEvaluationStoredSizeRepository.create(),
      inputs: MemoryEvaluationInputRepository.create(),
      langevalsStaging: ObjectStorageEvaluationLangevalsStagingRepository.create({
        objectStorage: memoryObjectStorage(),
      }),
    };
  }
}

/** Recorded as online, or without an origin under an evaluation that still exists. */
function isTalliedRun({
  run,
  evaluatorIds,
}: {
  run: EvaluationRunData;
  evaluatorIds: ReadonlySet<string>;
}): boolean {
  return isOnlineRun(run) && (run.origin != null || evaluatorIds.has(run.evaluatorId));
}
