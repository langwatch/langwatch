import {
  type Authorization,
  internalActor,
  narrowAuthorizationOrNotFound,
} from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EvaluationNotFoundError,
  evaluationInputsQuerySchema,
  evaluationOutcomesQuerySchema,
  evaluationRunDataSchema,
  evaluationRunLookupSchema,
  evaluationRunsByTraceQuerySchema,
  evaluationExecutionResultSchema,
  executeEvaluationCommandSchema,
  upsertEvaluationRunCommandSchema,
  type EvaluationExecutionResult,
  type EvaluationRunData,
  type EvaluationRunLookup,
  type EvaluatorOutcomeCount,
  type EvaluatorOutcomeCountQuery,
  type ProjectLastEvaluation,
  type EvaluatorProjectUsageList,
  type EvaluatorProjectUsageQuery,
  type EvaluatorTypeUsage,
  type EvaluatorTypeUsageQuery,
  type EvaluatorVersionCoverageCount,
  type MonitorPerformanceQuery,
  type OnlineEvaluationPerformance,
  type ExecuteEvaluationCommand,
  type UpsertEvaluationRunCommand,
  type EvaluationInputsQuery,
  type EvaluationOutcomePage,
  type EvaluationOutcomesQuery,
  type EvaluationInputs,
  type TraceEvaluationData,
  OFFLOADED_INPUTS_MARKER_KEY,
  readStoredEvaluationInputs,
} from "@langwatch/evaluation-contract";
import { canReadEvaluationContent, type TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { StoredInputsResolution } from "../features/batch/services/evaluation-batch-item-inputs.service.ts";
import type { EvaluationExecutionService } from "../features/execution/services/evaluation-execution.service.ts";
import { EvaluatorOutcomeService } from "../features/monitors/services/evaluator-outcome.service.ts";
import { MonitorPerformanceService } from "../features/monitors/services/monitor-performance.service.ts";
import type {
  EvaluationRunRepository,
  EvaluationRetentionLookup,
} from "../repositories/evaluation.repository.ts";
import type { MonitorPerformanceRepository } from "../repositories/monitor-performance.repository.ts";

type EvaluationServiceOptions = {
  repository: EvaluationRunRepository;
  monitorPerformance: MonitorPerformanceRepository;
  retention: EvaluationRetentionLookup;
  execution: Pick<EvaluationExecutionService, "execute">;
  inputResolution: StoredInputsResolution;
  workflows: WorkflowApi;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  /** Mints the own-only proof the `*Api` run reads are fenced by (ruling AGG-EVAL-PROOF). */
  authz: Pick<AuthzApi, "authorizeInternal">;
};

/** The internal actor the `*Api` run reads mint their proof as. */
const RUN_READ_CODE_PATH = "evaluation.run-read";

/** One canonical Evaluation capability for API, workers and projections. */
export class EvaluationService {
  static create(options: EvaluationServiceOptions): EvaluationService {
    return new EvaluationService(options);
  }

  private readonly monitorPerformance: MonitorPerformanceService;
  private readonly evaluatorOutcomes: EvaluatorOutcomeService;

  private constructor(private readonly options: EvaluationServiceOptions) {
    // The trend is composable on its own, and one process composes it that
    // way: the monitors page reads it without an executor. Delegated rather
    // than duplicated so both callers fold the same buckets the same way.
    this.monitorPerformance = MonitorPerformanceService.create({
      repository: options.monitorPerformance,
    });
    this.evaluatorOutcomes = EvaluatorOutcomeService.create({
      repository: options.monitorPerformance,
    });
  }

  async executeForTrace(input: ExecuteEvaluationCommand): Promise<EvaluationExecutionResult> {
    const command = executeEvaluationCommandSchema.parse(input);
    if (command.workflowId) {
      await this.options.workflows.assertInProject({
        workflowId: command.workflowId,
        projectId: command.projectId,
      });
    }

    return evaluationExecutionResultSchema.parse(await this.options.execution.execute(command));
  }

  async upsertRun(input: UpsertEvaluationRunCommand): Promise<void> {
    const command = upsertEvaluationRunCommandSchema.parse(input);
    const data = evaluationRunDataSchema.parse(command.data);
    await this.options.repository.upsert({
      data,
      tenantId: command.tenantId,
      retentionDays: command.retentionDays,
    });
  }

  async upsertRuns(input: UpsertEvaluationRunCommand[]): Promise<void> {
    const commands = input.map((entry) => upsertEvaluationRunCommandSchema.parse(entry));
    await this.options.repository.upsertBatch(
      commands.map((command) => ({
        data: evaluationRunDataSchema.parse(command.data),
        tenantId: command.tenantId,
        retentionDays: command.retentionDays,
      })),
    );
  }

  async getRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData> {
    const { tenantId, ...lookup } = evaluationRunLookupSchema.parse(input);
    return this.options.repository.getByEvaluationId({
      ...lookup,
      authorization: await this.ownProof({
        projectId: tenantId,
        entry: "EvaluationService.getRunByEvaluationId",
      }),
      retention: this.options.retention,
    });
  }

  async findRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData | null> {
    try {
      return await this.getRunByEvaluationId(input);
    } catch (error) {
      if (error instanceof EvaluationNotFoundError) return null;
      throw error;
    }
  }

  async resolveRunInputs(input: EvaluationRunLookup): Promise<Record<string, unknown>> {
    const run = await this.findRunByEvaluationId(input);
    return this.readStoredInputs({ tenantId: input.tenantId, inputs: run?.inputs });
  }

  /** Stored inputs with the offloaded ones read back; none where there is nothing to read. */
  async readStoredInputs({
    tenantId,
    inputs: stored,
  }: {
    tenantId: string;
    inputs: Record<string, unknown> | null | undefined;
  }): Promise<Record<string, unknown>> {
    if (!stored) return {};
    // A batch item read that failed is thrown, so the job retries rather than writing no inputs.
    const inputs = await this.options.inputResolution.resolveInputsForBackgroundJob({
      tenantId,
      inputs: stored,
    });

    // An offload that could not be read back is gone, not a set of variables.
    return OFFLOADED_INPUTS_MARKER_KEY in inputs ? {} : inputs;
  }

  async findRunsByTraceId(input: {
    tenantId: string;
    traceId: string;
  }): Promise<EvaluationRunData[]> {
    const { tenantId, traceId } = evaluationRunsByTraceQuerySchema.parse(input);
    return this.options.repository.findByTraceId({
      authorization: await this.ownProof({
        projectId: tenantId,
        entry: "EvaluationService.findRunsByTraceId",
      }),
      traceId,
    });
  }

  /** Every run on any of these traces; without its inputs, which are heavy, unless asked for. */
  async findRunsOfTraces({
    tenantId,
    traceIds,
    withInputs,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    withInputs: boolean;
  }): Promise<TraceEvaluationData[]> {
    if (traceIds.length === 0) return [];
    return this.options.repository.findTraceEvaluations({
      authorization: await this.ownProof({
        projectId: tenantId,
        entry: "EvaluationService.findRunsOfTraces",
      }),
      traceIds,
      withoutInputs: !withInputs,
    });
  }

  /** A page of finished runs on a trace; a full page names where the next resumes. */
  async listEvaluationOutcomes(input: EvaluationOutcomesQuery): Promise<EvaluationOutcomePage> {
    const { tenantId, sinceMs, after, limit } = evaluationOutcomesQuerySchema.parse(input);
    const outcomes = await this.options.repository.findOutcomesSince({
      authorization: await this.ownProof({
        projectId: tenantId,
        entry: "EvaluationService.listEvaluationOutcomes",
      }),
      sinceMs,
      after,
      limit,
    });
    const last = outcomes.at(-1);
    return {
      outcomes,
      next:
        outcomes.length === limit && last
          ? { occurredAt: last.occurredAt, evaluationId: last.evaluationId }
          : null,
    };
  }

  /** The `*Api` names a tenant, not a proof: the platform reads that one project as itself. */
  private ownProof({
    projectId,
    entry,
  }: {
    projectId: string;
    entry: string;
  }): Promise<Authorization> {
    return this.options.authz.authorizeInternal({
      actor: internalActor(RUN_READ_CODE_PATH),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry },
    });
  }

  /**
   * One evaluation's inputs through the proof (ADR-177 block F): on an aggregate it narrows to the
   * member holding them. Gated on the viewer's protections before any offload marker resolves,
   * and the marker resolves under the member the row was read from.
   */
  async findInputs(
    input: EvaluationInputsQuery & { authorization: Authorization; userId: string | null },
  ): Promise<EvaluationInputs> {
    const query = evaluationInputsQuerySchema.parse(input);
    const authorization = narrowAuthorizationOrNotFound({
      authorization: input.authorization,
      tenantId: query.tenantId,
      notFound: () => new EvaluationNotFoundError(query.evaluationId),
    });

    const protections = await this.options.traces.resolveViewerProtections({
      projectId: query.projectId,
      userId: input.userId,
      authorization,
    });
    if (!canReadEvaluationContent(protections)) return null;

    const read = await this.options.repository.findInputs({
      authorization,
      evaluationId: query.evaluationId,
    });
    if (read === null || read.inputs === null) return null;

    const inputs = await this.options.inputResolution.resolveInputs({
      tenantId: read.tenantId,
      inputs: read.inputs,
    });
    const readable = readStoredEvaluationInputs(inputs);
    return readable.kind === "preview" ? readable.preview : readable.inputs;
  }

  getMonitorPerformance(input: MonitorPerformanceQuery): Promise<OnlineEvaluationPerformance[]> {
    return this.monitorPerformance.getMonitorPerformance(input);
  }

  countEvaluatorOutcomes(input: EvaluatorOutcomeCountQuery): Promise<EvaluatorOutcomeCount[]> {
    return this.evaluatorOutcomes.countEvaluatorOutcomes(input);
  }

  findLastEvaluations(input: EvaluatorOutcomeCountQuery): Promise<ProjectLastEvaluation[]> {
    return this.evaluatorOutcomes.findLastEvaluations(input);
  }

  countEvaluatorUsageByType(input: EvaluatorTypeUsageQuery): Promise<EvaluatorTypeUsage[]> {
    return this.evaluatorOutcomes.countEvaluatorUsageByType(input);
  }

  countEvaluatorVersionCoverage(
    input: EvaluatorTypeUsageQuery,
  ): Promise<EvaluatorVersionCoverageCount> {
    return this.evaluatorOutcomes.countEvaluatorVersionCoverage(input);
  }

  countEvaluatorRunsByProject(
    input: EvaluatorProjectUsageQuery,
  ): Promise<EvaluatorProjectUsageList> {
    return this.evaluatorOutcomes.countEvaluatorRunsByProject(input);
  }
}
