import { type Authorization, projectIdsReadBy } from "@langwatch/authorization";
import {
  EvaluationNotFoundError,
  type EvaluationOutcome,
  type EvaluationOutcomeCursor,
  type EvaluationRunData,
  OFFLOADED_INPUTS_MARKER_KEY,
  type TraceEvaluationData,
} from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";

import {
  DEFAULT_SCHEDULED_AT_SLACK_MS,
  DEFAULT_TRACE_LOOKBACK_DAYS,
} from "../../rules/evaluation-run-lookup.rules.ts";
import {
  EvaluationRunRepository,
  type EvaluationInputsRead,
  type EvaluationRunFloorLookup,
  type OffloadedInputObject,
} from "../evaluation.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `evaluation_runs` over a map: each run's newest version wins, as the dedup read does. */
export class MemoryEvaluationRunRepository extends EvaluationRunRepository {
  readonly #runs = new Map<string, EvaluationRunData>();

  static create(): MemoryEvaluationRunRepository {
    return new MemoryEvaluationRunRepository();
  }

  protected constructor() {
    super();
  }

  async upsert(input: { data: EvaluationRunData; tenantId: string }): Promise<void> {
    const key = `${input.tenantId}\u0000${input.data.evaluationId}`;
    const current = this.#runs.get(key);
    if (current && current.updatedAt > input.data.updatedAt) return;

    this.#runs.set(key, input.data);
  }

  async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void> {
    for (const [key, run] of this.#runs) {
      const isTenantRun = key.startsWith(`${input.tenantId}\u0000`);
      if (isTenantRun && run.traceId !== null && input.traceIds.includes(run.traceId)) {
        this.#runs.delete(key);
      }
    }
  }

  async findInputObjectsOnlyOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<OffloadedInputObject[]> {
    const erased = new Map<string, OffloadedInputObject>();
    const keptHashes = new Set<string>();
    for (const run of this.#tenantRuns(input.tenantId)) {
      for (const object of offloadedInputObjectsOf(run.inputs)) {
        if (run.traceId !== null && input.traceIds.includes(run.traceId)) {
          erased.set(`${object.key}\u0000${object.sha256}`, object);
        } else if (object.sha256) {
          keptHashes.add(object.sha256);
        }
      }
    }
    return [...erased.values()].filter((object) => !keptHashes.has(object.sha256));
  }

  async upsertBatch(input: { data: EvaluationRunData; tenantId: string }[]): Promise<void> {
    for (const entry of input) await this.upsert(entry);
  }

  async getByEvaluationId(input: EvaluationRunFloorLookup): Promise<EvaluationRunData> {
    const run = projectIdsReadBy(input.authorization)
      .map((projectId) => this.#runs.get(`${projectId}\u0000${input.evaluationId}`))
      .find((candidate) => candidate !== undefined);
    // No partitions to prune and no TTL: only ClickHouse floors an unscheduled lookup.
    const from = input.scheduledAt
      ? input.scheduledAt.getTime() - (input.scheduledAtSlackMs ?? DEFAULT_SCHEDULED_AT_SLACK_MS)
      : Number.NEGATIVE_INFINITY;
    const to = input.scheduledAt
      ? input.scheduledAt.getTime() + (input.scheduledAtSlackMs ?? DEFAULT_SCHEDULED_AT_SLACK_MS)
      : Number.POSITIVE_INFINITY;
    if (!run || run.scheduledAt === null || run.scheduledAt < from || run.scheduledAt > to) {
      throw new EvaluationNotFoundError(input.evaluationId);
    }

    return run;
  }

  async findByTraceId(input: {
    authorization: Authorization;
    traceId: string;
    lookbackDays?: number;
  }): Promise<EvaluationRunData[]> {
    const days = input.lookbackDays ?? DEFAULT_TRACE_LOOKBACK_DAYS;
    const from = nowEpochMs() - days * DAY_MS;
    return (
      projectIdsReadBy(input.authorization)
        .flatMap((projectId) => this.#tenantRuns(projectId))
        .filter((run) => run.traceId === input.traceId)
        // ClickHouse writes a run with no ScheduledAt at its write time.
        .filter((run) => (run.scheduledAt ?? run.updatedAt) >= from)
        .toSorted((left, right) => right.updatedAt - left.updatedAt)
    );
  }

  async findTraceEvaluations(input: {
    authorization: Authorization;
    traceIds: readonly string[];
    withoutInputs?: boolean;
  }): Promise<TraceEvaluationData[]> {
    return projectIdsReadBy(input.authorization)
      .flatMap((projectId) => this.#tenantRuns(projectId))
      .flatMap((run) =>
        run.traceId !== null && input.traceIds.includes(run.traceId)
          ? [
              {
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
                inputs: input.withoutInputs ? null : run.inputs,
                evaluatorVersion: run.evaluatorVersion ?? null,
                timestamps: {
                  scheduledAt: run.scheduledAt,
                  startedAt: run.startedAt,
                  completedAt: run.completedAt,
                },
              },
            ]
          : [],
      );
  }

  async findOutcomesSince(input: {
    authorization: Authorization;
    sinceMs: number;
    after: EvaluationOutcomeCursor | null;
    limit: number;
  }): Promise<EvaluationOutcome[]> {
    return projectIdsReadBy(input.authorization)
      .flatMap((projectId) => this.#tenantRuns(projectId))
      .flatMap(outcomeOf)
      .filter((outcome) => outcome.occurredAt >= input.sinceMs)
      .filter((outcome) => isAfter({ outcome, after: input.after }))
      .toSorted(byOccurredAtThenId)
      .slice(0, input.limit);
  }

  async findInputs(input: {
    authorization: Authorization;
    evaluationId: string;
  }): Promise<EvaluationInputsRead | null> {
    const tenantId = projectIdsReadBy(input.authorization)
      .toSorted()
      .find((projectId) => this.#runs.has(`${projectId}\u0000${input.evaluationId}`));
    if (tenantId === undefined) return null;
    return {
      tenantId,
      inputs: this.#runs.get(`${tenantId}\u0000${input.evaluationId}`)?.inputs ?? null,
    };
  }

  /** Every stored run of one project, for the memory twins that fold over runs. */
  findTenantRuns({ tenantId }: { tenantId: string }): EvaluationRunData[] {
    return this.#tenantRuns(tenantId);
  }

  /** Every stored run with its project, for the memory twin of a platform-wide count. */
  findEveryRun(): { tenantId: string; run: EvaluationRunData }[] {
    return [...this.#runs.entries()].map(([key, run]) => ({
      tenantId: key.slice(0, key.indexOf("\u0000")),
      run,
    }));
  }

  #tenantRuns(tenantId: string): EvaluationRunData[] {
    return [...this.#runs.entries()]
      .filter(([key]) => key.startsWith(`${tenantId}\u0000`))
      .map(([, run]) => run);
  }
}

/** A finished run on a trace as its outcome; the memory tier keeps no last event id. */
function outcomeOf(run: EvaluationRunData): EvaluationOutcome[] {
  if (!run.traceId) return [];
  const { status } = run;
  if (status !== "processed" && status !== "error" && status !== "skipped") return [];
  return [
    {
      evaluationId: run.evaluationId,
      traceId: run.traceId,
      evaluatorName: run.evaluatorName,
      isGuardrail: run.isGuardrail,
      status,
      passed: run.passed,
      label: run.label,
      occurredAt: run.LastEventOccurredAt,
      lastEventId: "",
    },
  ];
}

/** Whether an outcome sorts after the cursor, in (occurredAt, evaluationId) order. */
function isAfter({
  outcome,
  after,
}: {
  outcome: EvaluationOutcome;
  after: EvaluationOutcomeCursor | null;
}): boolean {
  if (after === null) return true;
  if (outcome.occurredAt !== after.occurredAt) return outcome.occurredAt > after.occurredAt;
  return outcome.evaluationId > after.evaluationId;
}

function byOccurredAtThenId(left: EvaluationOutcome, right: EvaluationOutcome): number {
  if (left.occurredAt !== right.occurredAt) return left.occurredAt - right.occurredAt;
  if (left.evaluationId === right.evaluationId) return 0;
  return left.evaluationId < right.evaluationId ? -1 : 1;
}

/** The object a run's offloaded-inputs marker names, as the ClickHouse read extracts it. */
function offloadedInputObjectsOf(inputs: EvaluationRunData["inputs"]): OffloadedInputObject[] {
  const marker = inputs?.[OFFLOADED_INPUTS_MARKER_KEY];
  if (typeof marker !== "object" || marker === null) return [];
  const { key, sha256 } = marker as { key?: unknown; sha256?: unknown };
  return [
    {
      key: typeof key === "string" ? key : "",
      sha256: typeof sha256 === "string" ? sha256 : "",
    },
  ];
}
