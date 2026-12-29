import type { ClickHouseSettings } from "@clickhouse/client";
import {
  analyticsEvaluationReadInputSchema,
  analyticsEvaluationRollupAppendBatchInputSchema,
  analyticsEvaluationRollupAppendInputSchema,
  analyticsEvaluationRowSchema,
  analyticsEvaluationUpsertBatchInputSchema,
  analyticsEvaluationUpsertInputSchema,
  type AnalyticsEvaluationReadMetrics,
  type AnalyticsEvaluationRollupRow,
  type AnalyticsEvaluationRow,
  type AnalyticsEvaluationReadInput,
  type AnalyticsEvaluationRollupAppendBatchInput,
  type AnalyticsEvaluationRollupAppendInput,
  type AnalyticsEvaluationUpsertInput,
} from "@langwatch/analytics-contract";
import {
  type ClickHouseQueryClient,
  type IdBoundOptions,
  queryWindowed,
  type WindowFragment,
} from "@langwatch/clickhouse-client";
import { EventUtils, SecurityError } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { AnalyticsEvaluationRepository } from "../analytics-persistence.repository.ts";

const SLIM_TABLE = "evaluation_analytics";
const ROLLUP_TABLE = "evaluation_analytics_rollup";
/** The newest version first; a tie keeps the one with the most applied events. */
const LATEST_ORDER = `ORDER BY OccurredAt DESC, CompletedAt DESC, StartedAt DESC,
          length(AppliedEventIds) DESC`;
const INSERT_SETTINGS = {
  async_insert: 1,
  wait_for_async_insert: 1,
  input_format_skip_unknown_fields: 0,
} as const;
const logger = createLogger("langwatch:analytics:evaluation-analytics-repository");

export type EvaluationAnalyticsClickHouseClient = {
  insert: (input: {
    table: string;
    values: Record<string, unknown>[];
    format: "JSONEachRow";
    clickhouse_settings?: ClickHouseSettings;
  }) => Promise<unknown>;
  query: (input: {
    query: string;
    query_params: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: ClickHouseSettings;
  }) => Promise<{
    json(): Promise<Record<string, unknown>[]>;
  }>;
};

/** A windowed read distinguishes a miss from an unwindowed read that cannot miss. */
function readOutcome({
  hasRecord,
  isWindowed,
}: {
  hasRecord: boolean;
  isWindowed: boolean;
}): "hit" | "unwindowed" | "windowed_empty" {
  if (!isWindowed) return "unwindowed";

  return hasRecord ? "hit" : "windowed_empty";
}

type AnalyticsEvaluationRepositoryOptions = {
  resolveClient: (tenantId: string) => Promise<EvaluationAnalyticsClickHouseClient | null>;
  /** Read per stamp: the owner of the default answers it, not this module. */
  defaultRetentionDays: () => number;
  readMetrics?: AnalyticsEvaluationReadMetrics;
  /** The routed client every read by id goes through, bounded by the evaluation id index. */
  clickhouse?: ClickHouseQueryClient;
};

export class ClickHouseAnalyticsEvaluationRepository extends AnalyticsEvaluationRepository {
  static create(
    options: AnalyticsEvaluationRepositoryOptions,
  ): ClickHouseAnalyticsEvaluationRepository {
    return new ClickHouseAnalyticsEvaluationRepository(options);
  }

  private readonly resolveClient: AnalyticsEvaluationRepositoryOptions["resolveClient"];
  private readonly defaultRetentionDays: () => number;
  private readonly readMetrics: AnalyticsEvaluationReadMetrics | undefined;
  private readonly clickhouse: ClickHouseQueryClient | undefined;

  private constructor(options: AnalyticsEvaluationRepositoryOptions) {
    super();
    this.resolveClient = options.resolveClient;
    this.defaultRetentionDays = options.defaultRetentionDays;
    this.readMetrics = options.readMetrics;
    this.clickhouse = options.clickhouse;
  }

  /**
   * Deletes every evaluation_analytics row of these traces, waiting for every replica (ADR-217).
   * The rollups carry no trace id; the EvaluationId index holds no trace content.
   */
  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    if (!this.clickhouse) {
      throw new Error("The evaluation analytics repository was built without its routed client");
    }
    await this.clickhouse.mutate({
      mutations: [
        {
          tenantId,
          table: "evaluation_analytics",
          change: "DELETE",
          where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
          params: { tenantId, traceIds: [...traceIds] },
        },
      ],
    });
  }

  async upsert(input: AnalyticsEvaluationUpsertInput): Promise<void> {
    const parsed = analyticsEvaluationUpsertInputSchema.parse(input);
    this.validateTenant(parsed.row.tenantId, "upsert");
    try {
      const client = await this.clientFor(parsed.row.tenantId);
      await client.insert({
        table: SLIM_TABLE,
        values: [
          toSlimRecord(
            parsed.row,
            parsed.retentionDays ?? this.defaultRetentionDays(),
            parsed.appliedEventIds,
          ),
        ],
        format: "JSONEachRow",
        clickhouse_settings: INSERT_SETTINGS,
      });
    } catch (error) {
      logger.warn(
        { tenantId: parsed.row.tenantId, evaluationId: parsed.row.evaluationId, error },
        "Failed to upsert evaluation analytics row",
      );
      throw error;
    }
  }

  async upsertBatch(input: AnalyticsEvaluationUpsertInput[]): Promise<void> {
    const entries = analyticsEvaluationUpsertBatchInputSchema.parse(input);
    if (entries.length === 0) return;

    const first = entries[0];
    if (!first) return;

    const tenantId = first.row.tenantId;
    this.validateTenant(tenantId, "upsertBatch");
    for (const entry of entries) {
      if (entry.row.tenantId !== tenantId) {
        throw new SecurityError({
          operation: "AnalyticsEvaluationRepository.upsertBatch",
          message: "all rows in a single batch must share one tenantId",
          tenantId,
          context: { mismatchedTenantId: entry.row.tenantId },
        });
      }
    }
    try {
      const client = await this.clientFor(tenantId);
      await client.insert({
        table: SLIM_TABLE,
        values: entries.map((entry) =>
          toSlimRecord(
            entry.row,
            entry.retentionDays ?? this.defaultRetentionDays(),
            entry.appliedEventIds,
          ),
        ),
        format: "JSONEachRow",
        clickhouse_settings: INSERT_SETTINGS,
      });
    } catch (error) {
      logger.warn(
        { tenantId, count: entries.length, error },
        "Failed to batch upsert evaluation analytics rows",
      );
      throw error;
    }
  }

  async findLatest(
    input: AnalyticsEvaluationReadInput,
  ): Promise<{ row: AnalyticsEvaluationRow; appliedEventIds: string[] }[]> {
    const parsed = analyticsEvaluationReadInputSchema.parse(input);
    this.validateTenant(parsed.tenantId, "findLatest");
    try {
      const rows = await this.findLatestRows(parsed);
      this.readMetrics?.record({
        table: "evaluation_analytics",
        outcome: readOutcome({ hasRecord: Boolean(rows[0]), isWindowed: Boolean(parsed.window) }),
      });
      return rows.map((row) => fromSlimRecord(row));
    } catch (error) {
      this.readMetrics?.record({ table: "evaluation_analytics", outcome: "error" });
      logger.warn(
        { tenantId: parsed.tenantId, evaluationId: parsed.evaluationId, error },
        "Failed to read evaluation analytics row",
      );
      throw error;
    }
  }

  /**
   * The caller's window reads as it always did, the outer read only (ADR-071), and its miss is
   * final; with no window the evaluation id index bounds the read, inner dedup subquery included.
   */
  private async findLatestRows(
    parsed: AnalyticsEvaluationReadInput,
  ): Promise<Record<string, unknown>[]> {
    const caller = parsed.window;
    if (caller === undefined) return this.readById({ parsed, idBound: { fallback: "unbounded" } });
    return queryWindowed({
      table: SLIM_TABLE,
      // The caller's [from, to], as the centre and half-width the windowed read takes.
      hintMs: (caller.fromMs + caller.toMs) / 2,
      windowMs: (caller.toMs - caller.fromMs) / 2,
      fallback: "none",
      isEmpty: (found: Record<string, unknown>[]) => found.length === 0,
      run: (window) => this.readInWindow({ parsed, window }),
    });
  }

  /** Whether the window holds any version, by key alone: a new evaluation has none to read. */
  private async holdsVersion({
    parsed,
    window,
  }: {
    parsed: AnalyticsEvaluationReadInput;
    window: WindowFragment;
  }): Promise<boolean> {
    const client = await this.clientFor(parsed.tenantId);
    const result = await client.query({
      // ID_BOUND_SKIP: the fold read-back's own window bounds it.
      query: `
        SELECT 1 AS held FROM ${SLIM_TABLE}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {evaluationId:String}
          ${window.sqlFor("OccurredAt")}
        LIMIT 1
      `,
      query_params: {
        tenantId: parsed.tenantId,
        evaluationId: parsed.evaluationId,
        ...window.params,
      },
      format: "JSONEachRow",
      clickhouse_settings: { max_threads: 1 },
    });
    return (await result.json()).length > 0;
  }

  /**
   * The latest version in the window. An evaluation's OccurredAt only rises, so a version inside
   * the window means the latest is no older than its start: the dedup reads from there.
   */
  private async readInWindow({
    parsed,
    window,
  }: {
    parsed: AnalyticsEvaluationReadInput;
    window: WindowFragment | null;
  }): Promise<Record<string, unknown>[]> {
    if (window !== null && !(await this.holdsVersion({ parsed, window }))) return [];
    const client = await this.clientFor(parsed.tenantId);
    const result = await client.query({
      // ID_BOUND_SKIP: a fold read-back's own window bounds it (ADR-071).
      query: `
        SELECT * FROM ${SLIM_TABLE}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {evaluationId:String}
          ${window?.sqlFor("OccurredAt") ?? ""}
          AND (TenantId, EvaluationId, UpdatedAt) IN (
            SELECT TenantId, EvaluationId, max(UpdatedAt)
            FROM ${SLIM_TABLE}
            WHERE TenantId = {tenantId:String}
              AND EvaluationId = {evaluationId:String}
              ${window === null ? "" : "AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})"}
            GROUP BY TenantId, EvaluationId
          )
        ${LATEST_ORDER}
        LIMIT 1
      `,
      query_params: {
        tenantId: parsed.tenantId,
        evaluationId: parsed.evaluationId,
        ...window?.params,
      },
      format: "JSONEachRow",
    });
    return result.json();
  }

  /** The latest row by id, bounded by the evaluation id index once ready (id-index plan §4). */
  private async readById({
    parsed,
    idBound,
  }: {
    parsed: AnalyticsEvaluationReadInput;
    idBound: IdBoundOptions;
  }): Promise<Record<string, unknown>[]> {
    const { rows } = await this.routed().query<Record<string, unknown>>({
      tenantId: parsed.tenantId,
      sql: `
        SELECT * FROM ${SLIM_TABLE}
        WHERE TenantId = {tenantId:String}
          AND EvaluationId = {evaluationId:String}
          {{idBound:evaluation_analytics.EvaluationId:evaluationId}}
          AND (TenantId, EvaluationId, UpdatedAt) IN (
            SELECT TenantId, EvaluationId, max(UpdatedAt)
            FROM ${SLIM_TABLE}
            WHERE TenantId = {tenantId:String}
              AND EvaluationId = {evaluationId:String}
              {{idBound:evaluation_analytics.EvaluationId:evaluationId}}
            GROUP BY TenantId, EvaluationId
          )
        ${LATEST_ORDER}
        LIMIT 1
      `,
      params: { tenantId: parsed.tenantId, evaluationId: parsed.evaluationId },
      table: SLIM_TABLE,
      idBound,
    });
    return rows;
  }

  private routed(): ClickHouseQueryClient {
    if (this.clickhouse === undefined) {
      throw new Error("This analytics repository was composed without a routed ClickHouse client");
    }
    return this.clickhouse;
  }

  async appendRollup(input: AnalyticsEvaluationRollupAppendInput): Promise<void> {
    const parsed = analyticsEvaluationRollupAppendInputSchema.parse(input);
    this.validateTenant(parsed.row.tenantId, "appendRollup");
    const client = await this.clientFor(parsed.row.tenantId);
    await client.insert({
      table: ROLLUP_TABLE,
      values: [toRollupRecord(parsed.row, parsed.retentionDays ?? this.defaultRetentionDays())],
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
    });
  }

  async appendRollupBatch(input: AnalyticsEvaluationRollupAppendBatchInput): Promise<void> {
    const parsed = analyticsEvaluationRollupAppendBatchInputSchema.parse(input);
    if (parsed.rows.length === 0) return;

    const first = parsed.rows[0];
    if (!first) return;

    const tenantId = first.tenantId;
    this.validateTenant(tenantId, "appendRollupBatch");
    for (const row of parsed.rows) {
      if (row.tenantId !== tenantId) {
        throw new SecurityError({
          operation: "AnalyticsEvaluationRepository.appendRollupBatch",
          message: "all rows in a single batch must share one tenantId",
          tenantId,
          context: { mismatchedTenantId: row.tenantId },
        });
      }
    }
    const client = await this.clientFor(tenantId);
    await client.insert({
      table: ROLLUP_TABLE,
      values: parsed.rows.map((row) =>
        toRollupRecord(row, parsed.retentionDays ?? this.defaultRetentionDays()),
      ),
      format: "JSONEachRow",
      clickhouse_settings:
        parsed.deduplicationToken === undefined
          ? { async_insert: 1, wait_for_async_insert: 1 }
          : {
              async_insert: 0,
              insert_deduplicate: 1,
              insert_deduplication_token: parsed.deduplicationToken,
            },
    });
  }

  private async clientFor(tenantId: string): Promise<EvaluationAnalyticsClickHouseClient> {
    const client = await this.resolveClient(tenantId);
    if (!client) throw new Error(`ClickHouse client unavailable for ${tenantId}`);
    return client;
  }

  private validateTenant(tenantId: string, operation: string): void {
    EventUtils.validateTenantId({ tenantId }, `AnalyticsEvaluationRepository.${operation}`);
  }
}

function toSlimRecord(
  row: AnalyticsEvaluationRow,
  retentionDays: number,
  appliedEventIds: readonly string[] = [],
): {
  TenantId: string;
  EvaluationId: string;
  Version: string;
  OccurredAt: Date;
  CreatedAt: Date;
  UpdatedAt: Date;
  EvaluatorType: string;
  EvaluatorName: string | null;
  Status: string;
  IsGuardrail: boolean;
  Passed: boolean | null;
  Score: number | null;
  Label: string | null;
  Model: string | null;
  TraceId: string | null;
  UserId: string | null;
  ConversationId: string | null;
  CustomerId: string | null;
  Origin: string | null;
  DurationMs: string;
  TotalCost: number | null;
  NonBilledCost: number | null;
  Attributes: Record<string, string>;
  StartedAt: string;
  CompletedAt: string;
  AppliedEventIds: string[];
  _retention_days: number;
} {
  return {
    TenantId: row.tenantId,
    EvaluationId: row.evaluationId,
    Version: row.version,
    OccurredAt: new Date(row.occurredAtMs),
    CreatedAt: new Date(row.createdAtMs),
    UpdatedAt: new Date(row.updatedAtMs),
    EvaluatorType: row.evaluatorType,
    EvaluatorName: row.evaluatorName,
    Status: row.status,
    IsGuardrail: row.isGuardrail,
    Passed: row.passed,
    Score: row.score,
    Label: row.label,
    Model: row.model,
    TraceId: row.traceId,
    UserId: row.userId,
    ConversationId: row.conversationId,
    CustomerId: row.customerId,
    Origin: row.origin,
    DurationMs: String(Math.round(row.durationMs)),
    TotalCost: row.totalCost,
    NonBilledCost: row.nonBilledCost,
    Attributes: row.attributes,
    StartedAt: row.startedAtMs && row.startedAtMs > 0 ? String(Math.round(row.startedAtMs)) : "0",
    CompletedAt:
      row.completedAtMs && row.completedAtMs > 0 ? String(Math.round(row.completedAtMs)) : "0",
    AppliedEventIds: [...appliedEventIds],
    _retention_days: retentionDays,
  };
}

function toRollupRecord(
  row: AnalyticsEvaluationRollupRow,
  retentionDays: number,
): {
  TenantId: string;
  BucketStart: Date;
  EvaluatorType: string;
  Status: string;
  EvalCount: string;
  PassCount: string;
  FailCount: string;
  ErrorCount: string;
  SkippedCount: string;
  ScoreCount: string;
  ScoreSum: number;
  CostSum: number;
  NonBilledCostSum: number;
  DurationSum: string;
  _retention_days: number;
} {
  return {
    TenantId: row.tenantId,
    BucketStart: row.bucketStart,
    EvaluatorType: row.evaluatorType,
    Status: row.status,
    EvalCount: String(row.evalCount),
    PassCount: String(row.passCount),
    FailCount: String(row.failCount),
    ErrorCount: String(row.errorCount),
    SkippedCount: String(row.skippedCount),
    ScoreCount: String(row.scoreCount),
    ScoreSum: row.scoreSum,
    CostSum: row.costSum,
    NonBilledCostSum: row.nonBilledCostSum,
    DurationSum: String(row.durationSum),
    _retention_days: retentionDays,
  };
}

const rawStringSchema = z.union([z.string(), z.number()]).transform(String);
const nullableRawStringSchema = rawStringSchema
  .nullable()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : null));
const rawNumberSchema = z
  .union([z.number(), z.string()])
  .transform(Number)
  .transform((value) => (Number.isFinite(value) ? value : 0));
const nullableRawNumberSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((value) => (value === null || value === void 0 ? null : Number(value)))
  .transform((value) => (value === null || Number.isFinite(value) ? value : null));
const nullableRawMillisecondsSchema = nullableRawNumberSchema.transform((value) =>
  value !== null && value > 0 ? value : null,
);
const rawDateMillisecondsSchema = z
  .union([z.date(), z.number(), z.string()])
  .transform((value) => {
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;

    const normalized = value.includes("T") ? value : value.replace(" ", "T");
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : `${normalized}Z`;
    return new Date(zoned).getTime();
  })
  .transform((value) => (Number.isFinite(value) ? value : 0));
const rawBooleanSchema = z
  .union([z.boolean(), z.literal(0), z.literal(1), z.literal("0"), z.literal("1")])
  .transform((value) => value === true || value === 1 || value === "1");
const nullableRawBooleanSchema = z
  .union([z.boolean(), z.literal(0), z.literal(1), z.literal("0"), z.literal("1")])
  .nullable()
  .optional()
  .transform((value) =>
    value === null || value === void 0 ? null : value === true || value === 1 || value === "1",
  );

const evaluationAnalyticsClickHouseRowSchema = z
  .object({
    TenantId: rawStringSchema.default(""),
    EvaluationId: rawStringSchema.default(""),
    Version: rawStringSchema.default(""),
    OccurredAt: rawDateMillisecondsSchema.default(0),
    CreatedAt: rawDateMillisecondsSchema.default(0),
    UpdatedAt: rawDateMillisecondsSchema.default(0),
    EvaluatorType: rawStringSchema.default(""),
    EvaluatorName: nullableRawStringSchema,
    Status: rawStringSchema.default(""),
    IsGuardrail: rawBooleanSchema.default(false),
    Passed: nullableRawBooleanSchema,
    Score: nullableRawNumberSchema,
    Label: nullableRawStringSchema,
    Model: nullableRawStringSchema,
    TraceId: nullableRawStringSchema,
    UserId: nullableRawStringSchema,
    ConversationId: nullableRawStringSchema,
    CustomerId: nullableRawStringSchema,
    Origin: nullableRawStringSchema,
    DurationMs: rawNumberSchema.default(0),
    TotalCost: nullableRawNumberSchema,
    NonBilledCost: nullableRawNumberSchema,
    Attributes: z.record(z.string(), z.string()).catch({}),
    StartedAt: nullableRawMillisecondsSchema,
    CompletedAt: nullableRawMillisecondsSchema,
    AppliedEventIds: z.array(z.string()).catch([]),
  })
  .transform((row) => ({
    row: analyticsEvaluationRowSchema.parse({
      tenantId: row.TenantId,
      evaluationId: row.EvaluationId,
      version: row.Version,
      occurredAtMs: row.OccurredAt,
      createdAtMs: row.CreatedAt,
      updatedAtMs: row.UpdatedAt,
      evaluatorType: row.EvaluatorType,
      evaluatorName: row.EvaluatorName,
      status: row.Status,
      isGuardrail: row.IsGuardrail,
      passed: row.Passed,
      score: row.Score,
      label: row.Label,
      model: row.Model,
      traceId: row.TraceId,
      userId: row.UserId,
      conversationId: row.ConversationId,
      customerId: row.CustomerId,
      origin: row.Origin,
      durationMs: row.DurationMs,
      totalCost: row.TotalCost,
      nonBilledCost: row.NonBilledCost,
      attributes: row.Attributes,
      startedAtMs: row.StartedAt,
      completedAtMs: row.CompletedAt,
    }),
    appliedEventIds: row.AppliedEventIds,
  }));

function fromSlimRecord(record: Record<string, unknown>): {
  row: AnalyticsEvaluationRow;
  appliedEventIds: string[];
} {
  return evaluationAnalyticsClickHouseRowSchema.parse(record);
}
