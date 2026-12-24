import { createLogger } from "@langwatch/observability";
import { Temporal, toDate } from "@langwatch/time";
import { z } from "zod";

import {
  compareStuckRuns,
  STUCK_RUN_SCHEDULE_LAG_MS,
  UNFINISHED_RUN_STATUSES,
} from "../../rules/evaluation-stuck-run.rules.ts";
import type {
  EvaluationStuckRunRepository,
  StuckEvaluationRun,
  StuckRunCursor,
  StuckRunPage,
} from "../evaluation-stuck-run.repository.ts";
import type { EvaluationClickHouseResolver } from "./clickhouse.evaluation-session.store.ts";

const logger = createLogger("langwatch:evaluation:clickhouse.evaluation-stuck-run");

/** The sweep is background work: it gives up rather than hold a server. */
const STUCK_RUN_ABORT_MS = 60_000;

const stuckRowsSchema = z.array(
  z.object({
    TenantId: z.string(),
    EvaluationId: z.string(),
    TraceId: z.string().nullable(),
    Status: z.string(),
    UpdatedAtMs: z.union([z.number(), z.string()]),
  }),
);

const momentOf = (epochMilliseconds: number) =>
  toDate(Temporal.Instant.fromEpochMilliseconds(epochMilliseconds));

/**
 * Reads unfinished runs on the shared server and on each private placement; a placement that
 * cannot be read is logged and skipped, so one server down never stops the others' sweep.
 */
export class ClickHouseEvaluationStuckRunRepository implements EvaluationStuckRunRepository {
  static create(options: {
    resolveClient: EvaluationClickHouseResolver;
    privateOrganizations?: () => readonly string[];
  }): ClickHouseEvaluationStuckRunRepository {
    return new ClickHouseEvaluationStuckRunRepository(options);
  }

  private constructor(
    private readonly options: {
      resolveClient: EvaluationClickHouseResolver;
      privateOrganizations?: () => readonly string[];
    },
  ) {}

  async findStuck(input: {
    updatedAfterMs: number;
    updatedBeforeMs: number;
    after?: StuckRunCursor;
    limit: number;
  }): Promise<StuckRunPage> {
    const placements = [undefined, ...(this.options.privateOrganizations?.() ?? [])];
    const results = await Promise.allSettled(
      placements.map((organizationId) => this.findStuckOn({ input, organizationId })),
    );
    const runs: StuckEvaluationRun[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        runs.push(...result.value);
        return;
      }
      logger.warn(
        {
          privatePlacement: placements[index] !== undefined,
          errorName: result.reason instanceof Error ? result.reason.name : typeof result.reason,
        },
        "The stuck evaluation sweep could not read one ClickHouse server",
      );
    });
    return {
      runs: runs.toSorted(compareStuckRuns).slice(0, input.limit),
      everyPlacementRead: results.every((result) => result.status === "fulfilled"),
    };
  }

  private async findStuckOn({
    input,
    organizationId,
  }: {
    input: {
      updatedAfterMs: number;
      updatedBeforeMs: number;
      after?: StuckRunCursor;
      limit: number;
    };
    organizationId: string | undefined;
  }): Promise<StuckEvaluationRun[]> {
    const client = await this.options.resolveClient("");
    const fromMs = Math.max(input.updatedAfterMs, input.after?.updatedAtMs ?? input.updatedAfterMs);
    const result = await client.query({
      ...(organizationId === undefined ? {} : { organizationId }),
      // Each run at its latest revision; only those still unfinished and quiet since the cut.
      query: `
  SELECT
    TenantId,
    EvaluationId,
    LatestTraceId AS TraceId,
    LatestStatus AS Status,
    toUnixTimestamp64Milli(LatestUpdatedAt) AS UpdatedAtMs
  FROM (
    SELECT
      TenantId,
      EvaluationId,
      argMax(TraceId, UpdatedAt) AS LatestTraceId,
      argMax(Status, UpdatedAt) AS LatestStatus,
      max(UpdatedAt) AS LatestUpdatedAt
    FROM evaluation_runs
    WHERE ScheduledAt >= {scheduledAfter:DateTime64(3)}
      AND UpdatedAt >= {updatedAfter:DateTime64(3)}
    GROUP BY TenantId, EvaluationId
  )
  WHERE LatestStatus IN {statuses:Array(String)}
    AND LatestUpdatedAt < {updatedBefore:DateTime64(3)}
    AND (LatestUpdatedAt, TenantId, EvaluationId)
      > ({afterUpdatedAt:DateTime64(3)}, {afterTenantId:String}, {afterEvaluationId:String})
  ORDER BY LatestUpdatedAt, TenantId, EvaluationId
  LIMIT {limit:UInt32}
`,
      query_params: {
        // A run is scheduled before it changes; the margin covers an attempt that started late.
        scheduledAfter: momentOf(input.updatedAfterMs - STUCK_RUN_SCHEDULE_LAG_MS),
        updatedAfter: momentOf(fromMs),
        // Without a cursor, every run at the window's start sorts after the empty ids.
        afterUpdatedAt: momentOf(input.after?.updatedAtMs ?? input.updatedAfterMs),
        afterTenantId: input.after?.tenantId ?? "",
        afterEvaluationId: input.after?.evaluationId ?? "",
        updatedBefore: momentOf(input.updatedBeforeMs),
        statuses: [...UNFINISHED_RUN_STATUSES],
        limit: input.limit,
      },
      format: "JSONEachRow",
      retryOnTimeout: false,
      signal: AbortSignal.timeout(STUCK_RUN_ABORT_MS),
      // The stuck-run sweep (evaluation-stuck-run-sweep.feature): one bounded read of all tenants.
      SKIP_TENANT_CHECK: true,
    });
    return stuckRowsSchema.parse(await result.json()).map((row) => ({
      tenantId: row.TenantId,
      evaluationId: row.EvaluationId,
      traceId: row.TraceId,
      status: row.Status,
      updatedAtMs: Number(row.UpdatedAtMs),
    }));
  }
}
