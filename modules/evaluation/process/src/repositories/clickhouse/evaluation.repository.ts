import type { Authorization } from "@langwatch/authorization";
import { AuthorizedClickHouse, type ClickHouseClientResolver } from "@langwatch/clickhouse-client";
import type {
  EvaluationOutcome,
  EvaluationOutcomeCursor,
  EvaluationRunData,
  TraceEvaluationData,
} from "@langwatch/evaluation-contract";

import {
  EvaluationRunRepository,
  type EvaluationInputsRead,
  type EvaluationRunFloorLookup,
  type OffloadedInputObject,
  type TraceRunsErasure,
} from "../evaluation.repository.ts";
import type { EvaluationClickHouseResolver } from "./clickhouse.evaluation-session.store.ts";
import { EvaluationRunClickHouseErasureRepository } from "./evaluation-run-erasure.repository.ts";
import { EvaluationRunClickHouseReadRepository } from "./evaluation-run-read.repository.ts";
import { EvaluationRunClickHouseWriteRepository } from "./evaluation-run-write.repository.ts";

/** Composes the read and write adapters for the evaluation_runs table. */
export class ClickHouseEvaluationRepository extends EvaluationRunRepository {
  static create(options: {
    resolveClient: EvaluationClickHouseResolver;
    /** The client the proof-fenced reads resolve (ADR-177 block C). */
    resolveQueryClient: ClickHouseClientResolver;
  }): ClickHouseEvaluationRepository {
    return new ClickHouseEvaluationRepository(options);
  }

  private readonly reader: EvaluationRunClickHouseReadRepository;
  private readonly writer: EvaluationRunClickHouseWriteRepository;
  private readonly erasure: EvaluationRunClickHouseErasureRepository;

  private constructor(
    private readonly options: {
      resolveClient: EvaluationClickHouseResolver;
      resolveQueryClient: ClickHouseClientResolver;
    },
  ) {
    super();
    this.reader = EvaluationRunClickHouseReadRepository.create({
      clickhouse: new AuthorizedClickHouse({ resolveClient: options.resolveQueryClient }),
      resolveQueryClient: options.resolveQueryClient,
    });
    this.writer = EvaluationRunClickHouseWriteRepository.create({
      resolveClient: options.resolveClient,
    });
    this.erasure = EvaluationRunClickHouseErasureRepository.create({
      resolveQueryClient: options.resolveQueryClient,
    });
  }

  eraseTraces(input: TraceRunsErasure): Promise<void> {
    return this.erasure.eraseTraces(input);
  }

  findInputObjectsOnlyOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<OffloadedInputObject[]> {
    return this.erasure.findInputObjectsOnlyOfTraces(input);
  }

  upsert(input: {
    data: EvaluationRunData;
    tenantId: string;
    retentionDays?: number;
  }): Promise<void> {
    return this.writer.upsert(input);
  }

  upsertBatch(
    input: {
      data: EvaluationRunData;
      tenantId: string;
      retentionDays?: number;
    }[],
  ): Promise<void> {
    return this.writer.upsertBatch(input);
  }

  getByEvaluationId(input: EvaluationRunFloorLookup): Promise<EvaluationRunData> {
    return this.reader.getByEvaluationId(input);
  }

  findByTraceId(input: {
    authorization: Authorization;
    traceId: string;
    lookbackDays?: number;
  }): Promise<EvaluationRunData[]> {
    return this.reader.findByTraceId(input);
  }

  findTraceEvaluations(input: {
    authorization: Authorization;
    traceIds: readonly string[];
    withoutInputs?: boolean;
  }): Promise<TraceEvaluationData[]> {
    return this.reader.findTraceEvaluations(input);
  }

  findOutcomesSince(input: {
    authorization: Authorization;
    sinceMs: number;
    after: EvaluationOutcomeCursor | null;
    limit: number;
  }): Promise<EvaluationOutcome[]> {
    return this.reader.findOutcomesSince(input);
  }

  findInputs(input: {
    authorization: Authorization;
    evaluationId: string;
  }): Promise<EvaluationInputsRead | null> {
    return this.reader.findInputs(input);
  }
}
