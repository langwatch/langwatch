import type { LangevalsPayloadStaging } from "../channels/langevals.channel.ts";
import type { EvaluationAnalyticsFoldCacheRepository } from "./evaluation-analytics-fold-cache.repository.ts";
import type { EvaluationBackfillRepository } from "./evaluation-backfill.repository.ts";
import type { EvaluationBatchWindowRepository } from "./evaluation-batch-window.repository.ts";
import type { EvaluationConversationMarkRepository } from "./evaluation-conversation-mark.repository.ts";
import type { EvaluationCostRepository } from "./evaluation-cost.repository.ts";
import type { EvaluationDailyCheckRepository } from "./evaluation-daily-check.repository.ts";
import type { EvaluationInputRepository } from "./evaluation-input.repository.ts";
import type { EvaluationLateCallRepository } from "./evaluation-late-call.repository.ts";
import type { EvaluationMicrobatchQueueRepository } from "./evaluation-microbatch-queue.repository.ts";
import type { EvaluationReviewBatchRepository } from "./evaluation-review-batch.repository.ts";
import type { EvaluationStoredErrorRepository } from "./evaluation-stored-error.repository.ts";
import type { EvaluationStoredSizeRepository } from "./evaluation-stored-size.repository.ts";
import type { EvaluationStuckRunRepository } from "./evaluation-stuck-run.repository.ts";
import type { EvaluationRunRepository } from "./evaluation.repository.ts";
import type { MonitorErrorRateRepository } from "./monitor-error-rate.repository.ts";
import type { MonitorPerformanceRepository } from "./monitor-performance.repository.ts";
import type { OnlineEvaluationEstimateCacheRepository } from "./online-evaluation-estimate-cache.repository.ts";
import type { OnlineEvaluationResultsRepository } from "./online-evaluation-results.repository.ts";

/**
 * The rows Evaluation owns: the cost ledger in Prisma, run history and the monitor trend in
 * ClickHouse, the analytics fold's cache, the monitors' error-rate counts in Redis,
 * oversized inputs and staged langevals payloads in object storage.
 */
export interface EvaluationRepositories {
  readonly costs: EvaluationCostRepository;
  readonly runs: EvaluationRunRepository;
  readonly monitorPerformance: MonitorPerformanceRepository;
  readonly analyticsFoldCache: EvaluationAnalyticsFoldCacheRepository;
  /** Each on-message monitor's settled runs and errors over the last hour. */
  readonly monitorErrorRates: MonitorErrorRateRepository;
  /** The traces each micro-batch online evaluation waits to check, for up to a day (ADR-246). */
  readonly microbatchQueue: EvaluationMicrobatchQueueRepository;
  /** Each batch-level evaluation's windows (ADR-261). */
  readonly batchWindows: EvaluationBatchWindowRepository;
  /** The batches of results people reviewed, by online evaluation (ADR-283). */
  readonly reviewBatches: EvaluationReviewBatchRepository;
  /** What each day's checks of a judge found, and the results judged again (ADR-283). */
  readonly dailyChecks: EvaluationDailyCheckRepository;
  /** Each online evaluation's backfills over stored traces (ADR-277). */
  readonly backfills: EvaluationBackfillRepository;
  /** The judged mark of each conversation end, for 30 days (ADR-260). */
  readonly conversationMarks: EvaluationConversationMarkRepository;
  /** Each plain JSON evaluate call whose 504 left its judge running, for minutes. */
  readonly lateCalls: EvaluationLateCallRepository;
  /** The cost strip's traffic, counts and call sizes, for a few minutes (ADR-243). */
  readonly estimateCache: OnlineEvaluationEstimateCacheRepository;
  /** The online evaluations list and Results tab read over the runs (ADR-245). */
  readonly onlineResults: OnlineEvaluationResultsRepository;
  /** Stored runs whose error texts may hold a key, for the redaction step. */
  readonly storedErrors: EvaluationStoredErrorRepository;
  /** Runs left scheduled or in progress with no change, across tenants, for the stuck-run sweep. */
  readonly stuckRuns: EvaluationStuckRunRepository;
  /** Whether evaluation_runs stores the size the storage meter sums, per ClickHouse target. */
  readonly storedSizes: EvaluationStoredSizeRepository;
  readonly inputs: EvaluationInputRepository;
  /** Parks an oversized langevals body in object storage while its call is in flight. */
  readonly langevalsStaging: LangevalsPayloadStaging;
}
