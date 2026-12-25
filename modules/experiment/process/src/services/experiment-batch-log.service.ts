/**
 * One SDK batch evaluation, recorded: its experiment, its run, its target and
 * evaluator rows, and the verdicts it reports to evaluation.
 * @see specs/monitors/guardrails-api-compatibility.feature
 */
import type { DatasetApi } from "@langwatch/dataset-contract";
import {
  EvaluationLogResultsTooLargeError,
  type EvaluationApi,
} from "@langwatch/evaluation-contract";
import {
  ExperimentResultsNotSavedError,
  eSBatchEvaluationSchema,
  mapLegacyExperimentTargets,
  type ESBatchEvaluation,
  type ExperimentRunExpectedCounts,
  type LogBatchEvaluationInput,
} from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import { gatedVerdictFields, normalizeTargets } from "../rules/experiment-batch-log.rules.ts";
import type { ExperimentFindOrCreateService } from "./experiment-find-or-create.service.ts";
import type { ExperimentService } from "./experiment.service.ts";

const logger = createLogger("langwatch:experiment:batch-log");

/** What one batch's rows are written through. */
type ExperimentBatchLogDeps = Readonly<{
  /** The experiment an SDK batch's rows are grouped under, found or created. */
  runLookup: Pick<ExperimentFindOrCreateService, "resolve">;
  /** The run history the batch is written into, one call per phase. */
  runs: Pick<
    ExperimentService,
    "startExperimentRun" | "recordTargetResult" | "recordEvaluatorResult" | "completeExperimentRun"
  >;
  /** Each verdict travels evaluation's own processing pipeline. */
  report: Pick<EvaluationApi, "reportEvaluation">;
  /** The size limits the project's organization answers. */
  limits: Pick<DatasetApi, "getLimits">;
}>;

export class ExperimentBatchLogService {
  static create(deps: ExperimentBatchLogDeps): ExperimentBatchLogService {
    return new ExperimentBatchLogService(deps);
  }

  private constructor(private readonly deps: ExperimentBatchLogDeps) {}

  /**
   * One batch is sized to carry one full dataset row with its images inline,
   * so its body answers the organization's row limit. Refused before the body
   * is parsed.
   */
  async assertWithinLimit({
    projectId,
    payloadBytes,
  }: {
    projectId: string;
    payloadBytes: number;
  }): Promise<void> {
    const { rowBytes: maxBytes } = await this.deps.limits.getLimits({ projectId });
    if (payloadBytes > maxBytes) {
      throw new EvaluationLogResultsTooLargeError({ maxBytes });
    }
  }

  /**
   * The experiment is resolved first, because every row below is written
   * against its id; the schema then validates the whole batch before a single
   * row is dispatched.
   */
  async log({ projectId, params }: LogBatchEvaluationInput): Promise<void> {
    const experiment = await this.deps.runLookup.resolve({
      projectId,
      experimentId: params.experiment_id ?? undefined,
      experimentSlug: params.experiment_slug ?? undefined,
      experimentType: "BATCH_EVALUATION_V2",
      experimentName: params.name ?? undefined,
      workflowId: params.workflow_id ?? undefined,
    });

    const batchEvaluation: ESBatchEvaluation = {
      ...params,
      experiment_id: experiment.id,
      project_id: projectId,
      targets: normalizeTargets(params.targets),
      dataset: params.dataset ?? [],
      evaluations: params.evaluations ?? [],
      timestamps: {
        ...params.timestamps,
        created_at: params.timestamps?.created_at ?? nowInstant().epochMilliseconds,
        inserted_at: nowInstant().epochMilliseconds,
        updated_at: nowInstant().epochMilliseconds,
      },
    };

    eSBatchEvaluationSchema.parse(batchEvaluation);

    await this.#dispatch({
      projectId,
      experimentId: experiment.id,
      batchEvaluation,
      expected: params.expected ?? undefined,
    });
  }

  async #dispatch({
    projectId,
    experimentId,
    batchEvaluation,
    expected,
  }: {
    projectId: string;
    experimentId: string;
    batchEvaluation: ESBatchEvaluation;
    expected: ExperimentRunExpectedCounts | undefined;
  }): Promise<void> {
    const { run_id: runId } = batchEvaluation;
    const targets = mapLegacyExperimentTargets(batchEvaluation.targets ?? []);

    try {
      await this.deps.runs.startExperimentRun({
        tenantId: projectId,
        runId,
        experimentId,
        total: batchEvaluation.total || batchEvaluation.dataset.length,
        targets,
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.error({ error, runId, projectId }, "Failed to dispatch startExperimentRun to CH");

      throw error;
    }

    const rows = await Promise.allSettled([
      ...batchEvaluation.dataset.map((entry) =>
        this.deps.runs.recordTargetResult({
          tenantId: projectId,
          runId,
          experimentId,
          index: entry.index,
          targetId: entry.target_id ?? "",
          entry: entry.entry,
          predicted: entry.predicted ?? undefined,
          cost: entry.cost ?? undefined,
          duration: entry.duration ?? undefined,
          error: entry.error ?? undefined,
          traceId: entry.trace_id ?? undefined,
          targets,
          occurredAt: nowInstant().epochMilliseconds,
        }),
      ),
      ...batchEvaluation.evaluations.map((evaluation) =>
        this.deps.runs.recordEvaluatorResult({
          tenantId: projectId,
          runId,
          experimentId,
          index: evaluation.index,
          targetId: evaluation.target_id ?? "",
          evaluatorId: evaluation.evaluator,
          evaluatorName: evaluation.name ?? undefined,
          status: evaluation.status,
          score: typeof evaluation.score === "number" ? evaluation.score : undefined,
          label: evaluation.label ?? undefined,
          passed: evaluation.passed ?? undefined,
          details: evaluation.details ?? undefined,
          cost: evaluation.cost ?? undefined,
          inputs: evaluation.inputs ?? undefined,
          duration: typeof evaluation.duration === "number" ? evaluation.duration : undefined,
          occurredAt: nowInstant().epochMilliseconds,
        }),
      ),
    ]);
    // The run still ends and its verdicts still go when a row failed: a sender that never
    // resends would otherwise leave the run open, and rows that arrive later still count.
    const completion = await Promise.allSettled(
      this.#completeRun({ projectId, experimentId, batchEvaluation, expected }),
    );
    const verdicts = await Promise.allSettled(this.#reportVerdicts({ projectId, batchEvaluation }));

    assertAllSaved({ projectId, runId, writes: [...rows, ...completion, ...verdicts] });
  }

  /** A batch that reported a finish or a stop closes its run; one still going writes nothing. */
  #completeRun({
    projectId,
    experimentId,
    batchEvaluation,
    expected,
  }: {
    projectId: string;
    experimentId: string;
    batchEvaluation: ESBatchEvaluation;
    expected: ExperimentRunExpectedCounts | undefined;
  }): Promise<void>[] {
    const { finished_at: finishedAt, stopped_at: stoppedAt } = batchEvaluation.timestamps;

    if (!finishedAt && !stoppedAt) return [];

    return [
      this.deps.runs.completeExperimentRun({
        tenantId: projectId,
        runId: batchEvaluation.run_id,
        experimentId,
        finishedAt: finishedAt ?? undefined,
        stoppedAt: stoppedAt ?? undefined,
        expected,
        occurredAt: nowInstant().epochMilliseconds,
      }),
    ];
  }

  /** The same pipeline every other verdict travels on, one row at a time. */
  #reportVerdicts({
    projectId,
    batchEvaluation,
  }: {
    projectId: string;
    batchEvaluation: ESBatchEvaluation;
  }): Promise<void>[] {
    const { run_id: runId } = batchEvaluation;
    const rowsByIndex = indexRows({ dataset: batchEvaluation.dataset });

    return batchEvaluation.evaluations.map((evaluation) => {
      const targetId = evaluation.target_id ?? "";
      const traceId = namesTrace(evaluation.trace_id)
        ? evaluation.trace_id
        : findRowTraceId({ rowsByIndex, evaluation });

      return this.deps.report.reportEvaluation({
        tenantId: projectId,
        evaluationId: `local_eval_${runId}_${evaluation.evaluator}_${evaluation.index}_${targetId}`,
        evaluatorId: evaluation.evaluator,
        evaluatorType: evaluation.evaluator,
        evaluatorName: evaluation.name ?? undefined,
        traceId: traceId ?? undefined,
        status: evaluation.status,
        ...gatedVerdictFields(evaluation),
        details: evaluation.details ?? undefined,
        occurredAt: nowInstant().epochMilliseconds,
      });
    });
  }
}

/** Refuses a batch any of whose writes failed: one log line for the batch, never one per row. */
function assertAllSaved({
  projectId,
  runId,
  writes,
}: {
  projectId: string;
  runId: string;
  writes: readonly PromiseSettledResult<void>[];
}): void {
  const causes = writes.flatMap((write): unknown[] =>
    write.status === "rejected" ? [write.reason] : [],
  );
  if (causes.length === 0) return;

  const failed = causes.length;
  const saved = writes.length - failed;
  logger.error(
    { error: causes[0], runId, projectId, saved, failed },
    "Some writes of an SDK batch were not saved; the first cause is attached",
  );

  throw new ExperimentResultsNotSavedError({ saved, failed });
}

type DatasetRow = ESBatchEvaluation["dataset"][number];

const ABSENT_TRACE_ID = /^0*$/;

/** SDKs send "" or the all-zero id when no span was active: neither names a trace. */
function namesTrace(traceId: string | null | undefined): traceId is string {
  return !!traceId && !ABSENT_TRACE_ID.test(traceId);
}

/** The batch's rows by index, built once per batch. */
function indexRows({ dataset }: { dataset: DatasetRow[] }): Map<number, DatasetRow[]> {
  const rowsByIndex = new Map<number, DatasetRow[]>();
  for (const entry of dataset) {
    const rows = rowsByIndex.get(entry.index);
    if (rows) rows.push(entry);
    else rowsByIndex.set(entry.index, [entry]);
  }
  return rowsByIndex;
}

/**
 * The trace of the dataset row a verdict judged: same index, same target when
 * both name one. Every matching row must name that one trace; a row with no
 * trace or a different one leaves the verdict unlinked.
 */
function findRowTraceId({
  rowsByIndex,
  evaluation,
}: {
  rowsByIndex: Map<number, DatasetRow[]>;
  evaluation: ESBatchEvaluation["evaluations"][number];
}): string | undefined {
  const traceIds = new Set(
    (rowsByIndex.get(evaluation.index) ?? [])
      .filter(
        (entry) =>
          !evaluation.target_id || !entry.target_id || entry.target_id === evaluation.target_id,
      )
      .map((entry) => (namesTrace(entry.trace_id) ? entry.trace_id : undefined)),
  );
  if (traceIds.size !== 1) return undefined;
  const [traceId] = traceIds;
  return traceId;
}
