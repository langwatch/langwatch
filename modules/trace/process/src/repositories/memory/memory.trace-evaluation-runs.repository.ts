import { type Authorization, projectIdsReadBy } from "@langwatch/authorization";
import type {
  EvaluationRunData,
  EvaluationSummary,
  TraceEvaluationData,
} from "@langwatch/evaluation-contract";

import { TraceEvaluationRunsReadRepository } from "../trace-evaluation-runs.repository.ts";

/** A run as a test seeds it, with the tenant that recorded it; already its latest version. */
type SeededRun = EvaluationRunData & { readonly tenantId: string };

/** Evaluation's shared run rows in memory, seeded by a test; trace writes none. */
export class MemoryTraceEvaluationRunsRepository extends TraceEvaluationRunsReadRepository {
  static create({
    runs = [],
  }: { runs?: readonly SeededRun[] } = {}): MemoryTraceEvaluationRunsRepository {
    return new MemoryTraceEvaluationRunsRepository(runs);
  }

  private constructor(private readonly runs: readonly SeededRun[]) {
    super();
  }

  async findRunsByTraceId(input: {
    tenantId: string;
    traceId: string;
  }): Promise<EvaluationRunData[]> {
    return this.runs
      .filter((run) => run.tenantId === input.tenantId && run.traceId === input.traceId)
      .map(({ tenantId: _tenantId, ...run }) => run);
  }

  async findReadableRunsByTraceId(input: {
    authorization: Authorization;
    traceId: string;
  }): Promise<EvaluationRunData[]> {
    const readable = new Set(projectIdsReadBy(input.authorization));
    return this.runs
      .filter((run) => readable.has(run.tenantId) && run.traceId === input.traceId)
      .map(({ tenantId: _tenantId, ...run }) => run);
  }

  async findSummariesByTraceIds(input: {
    authorization: Authorization;
    traceIds: readonly string[];
    since: number;
  }): Promise<(EvaluationSummary & { tenantId: string })[]> {
    const output: (EvaluationSummary & { tenantId: string })[] = [];
    const runs = projectIdsReadBy(input.authorization).flatMap((tenantId) =>
      this.#within({ tenantId, traceIds: input.traceIds }),
    );
    for (const run of runs) {
      if ((run.scheduledAt ?? 0) < input.since || !run.traceId || run.origin === "audit") continue;
      output.push({
        tenantId: run.tenantId,
        evaluationId: run.evaluationId,
        evaluatorId: run.evaluatorId,
        evaluatorType: run.evaluatorType,
        evaluatorName: run.evaluatorName,
        traceId: run.traceId,
        isGuardrail: run.isGuardrail,
        status: run.status,
        score: run.score,
        passed: run.passed,
        label: run.label,
      });
    }
    return output;
  }

  async findTraceEvaluations(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Record<string, TraceEvaluationData[]>> {
    const output = Object.fromEntries(
      input.traceIds.map((traceId) => [traceId, [] as TraceEvaluationData[]]),
    );
    for (const run of this.#within(input)) {
      if (!run.traceId) continue;
      (output[run.traceId] ??= []).push({
        evaluationId: run.evaluationId,
        evaluatorId: run.evaluatorId,
        evaluatorType: run.evaluatorType,
        evaluatorName: run.evaluatorName,
        traceId: run.traceId,
        isGuardrail: run.isGuardrail,
        status: run.status,
        score: run.score,
        passed: run.passed,
        label: run.label,
        details: run.details,
        error: run.error,
        inputs: run.inputs,
        timestamps: {
          scheduledAt: run.scheduledAt,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
        },
        attempts: run.attempts ?? 0,
        lastAttemptAt: run.lastAttemptAt ?? null,
        lastAttemptError: run.lastAttemptError ?? null,
        nextAttemptAt: run.nextAttemptAt ?? null,
      });
    }
    return output;
  }

  async findReadableTraceEvaluations(input: {
    authorization: Authorization;
    traceIds: readonly string[];
  }): Promise<Record<string, TraceEvaluationData[]>> {
    const output: Record<string, TraceEvaluationData[]> = {};
    for (const tenantId of projectIdsReadBy(input.authorization)) {
      const read = await this.findTraceEvaluations({ tenantId, traceIds: input.traceIds });
      for (const [traceId, evaluations] of Object.entries(read)) {
        (output[traceId] ??= []).push(...evaluations);
      }
    }
    return output;
  }

  #within(input: { tenantId: string; traceIds: readonly string[] }): SeededRun[] {
    const wanted = new Set(input.traceIds);
    return this.runs.filter(
      (run) => run.tenantId === input.tenantId && run.traceId !== null && wanted.has(run.traceId),
    );
  }
}
