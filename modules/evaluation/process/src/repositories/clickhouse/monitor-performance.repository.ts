import {
  ClickHouseColumns,
  type ClickHouseClientResolver,
  withoutRemovedTraces,
} from "@langwatch/clickhouse-client";
import { EventUtils } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { Temporal, toDate } from "@langwatch/time";

import { ONLINE_ORIGINS, ORIGIN_LATE_COLUMN } from "../../rules/evaluation-online-origin.rules.ts";
import { evaluatorErrorCodeSql } from "../../rules/evaluator-error-code.rules.ts";
import { compareProjectEvaluators } from "../../rules/evaluator-project-usage.rules.ts";
import {
  EvaluatorOutcomeReadOverLimitError,
  MonitorPerformanceRepository,
  type EvaluatorOutcomeRow,
  type EvaluatorOutcomeRowQuery,
  type ProjectLastRunRow,
  type EvaluatorProjectUsageRow,
  type EvaluatorProjectUsageRowQuery,
  type EvaluatorTypeUsageRow,
  type EvaluatorTypeUsageRowQuery,
  type EvaluatorTypeVersionRowQuery,
  type EvaluatorTypeVersionRead,
  type EvaluatorTypeVersionRow,
  type MonitorPerformanceBucket,
  type MonitorPerformanceBucketQuery,
  type OnlineRunTallyQuery,
  type OnlineRunTallyRow,
} from "../monitor-performance.repository.ts";
import {
  type EvaluationClickHouseResolver,
  lateColumnsOf,
} from "./clickhouse.evaluation-session.store.ts";

/** A moment as a ClickHouse statement carries it. The client serialises this into
 *  `DateTime64(3)`; an instant serialises to `{}`, so the conversion is here. */
type ClickHouseMoment = ReturnType<typeof toDate>;

/** The moment `epochMilliseconds` names, as ClickHouse wants it. */
const clickHouseMomentOf = (epochMilliseconds: number): ClickHouseMoment =>
  toDate(Temporal.Instant.fromEpochMilliseconds(epochMilliseconds));

const logger = createLogger("langwatch:evaluation:clickhouse.monitor-performance.repository");

const ANALYTICS_CLICKHOUSE_SETTINGS = {
  max_bytes_before_external_group_by: "500000000",
  max_execution_time: 15,
} as const;

/**
 * A staff report over every tenant: the per-run dedup groups by the sort key, so it streams in
 * order instead of spilling to disk. One attempt, capped under the client's 30 s request deadline.
 */
const STAFF_REPORT_CLICKHOUSE_SETTINGS = {
  max_bytes_before_external_group_by: "500000000",
  optimize_aggregation_in_order: 1,
  max_execution_time: 25,
} as const;
/** The whole staff read, dropped-connection retries included, ends inside Cloudflare's 120 s. */
const STAFF_REPORT_ABORT_MS = 90_000;

/**
 * An unreadable column list names the late columns; each one the target refuses reads its
 * default on the next attempt, the others stay.
 */
async function readWithoutMissing<T>({
  columns,
  late,
  read,
  missing = new Set(),
}: {
  columns: Readonly<Record<string, string>>;
  late: string;
  read: (late: string) => Promise<T>;
  missing?: ReadonlySet<string>;
}): Promise<T> {
  try {
    return await read(late);
  } catch (error) {
    const refused = Object.keys(columns).find(
      (column) => !missing.has(column) && ClickHouseColumns.isMissing({ error, column }),
    );
    if (refused === undefined) throw error;
    const without = new Set([...missing, refused]);
    const next = ClickHouseColumns.named({ columns, has: (name) => !without.has(name) });
    return readWithoutMissing({ columns, late: next, read, missing: without });
  }
}

function validateTimeZone(value: string): string {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
}

/** Goose 00141 and 00144 columns, read as NULL while the target lacks them (NO-HOLDS). */
const PERFORMANCE_LATE_COLUMNS = {
  ...ORIGIN_LATE_COLUMN,
  ConversationId: "CAST(NULL AS Nullable(String))",
} as const;

/**
 * Each monitor's processed online results per day; a conversation-level one counts only each
 * conversation's latest online run, as its results list does (ADR-260).
 */
const queryForTimeZone = ({ timeZone, late }: { timeZone: string; late: string }): string => `
  SELECT
    EvaluatorId,
    if(TraceOccurredAt >= {currentStart:DateTime64(3)}, 'current', 'previous') AS Period,
    toString(toStartOfDay(TraceOccurredAt, '${validateTimeZone(timeZone)}')) AS Day,
    sum(ifNull(Score, 0)) AS ScoreSum,
    count(Score) AS ScoreCount,
    sum(ifNull(Passed, 0)) AS PassSum,
    count(Passed) AS PassCount,
    sumMap([ifNull(Label, '')], [toUInt64(1)]) AS LabelCounts
  FROM (
    SELECT
      evaluations.EvaluatorId AS EvaluatorId,
      evaluations.Status AS Status,
      evaluations.Score AS Score,
      evaluations.Passed AS Passed,
      evaluations.Label AS Label,
      evaluations.IsGuardrail AS IsGuardrail,
      evaluations.ConversationId AS ConversationId,
      evaluations.ConversationRank AS ConversationRank,
      traces.TraceOccurredAt AS TraceOccurredAt
    FROM (
      SELECT
        TenantId,
        TraceId,
        argMax(OccurredAt, UpdatedAt) AS TraceOccurredAt
      FROM trace_summaries
      WHERE TenantId = {tenantId:String}
        AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
        AND OccurredAt >= {previousStart:DateTime64(3)}
        AND OccurredAt < {end:DateTime64(3)}
      GROUP BY TenantId, TraceId
    ) AS traces
    INNER JOIN (
      SELECT
        *,
        row_number() OVER (
          PARTITION BY TenantId, EvaluatorId, ConversationId
          ORDER BY ScheduledAt DESC, JudgedAt DESC, EvaluationId DESC
        ) AS ConversationRank
      FROM (
        SELECT
          TenantId,
          EvaluationId,
          tupleElement(Latest, 1) AS TraceId,
          tupleElement(Latest, 2) AS EvaluatorId,
          tupleElement(Latest, 3) AS Status,
          tupleElement(Latest, 4) AS Score,
          tupleElement(Latest, 5) AS Passed,
          tupleElement(Latest, 6) AS Label,
          tupleElement(Latest, 7) AS IsGuardrail,
          tupleElement(Latest, 8) AS Origin,
          tupleElement(Latest, 9) AS ConversationId,
          tupleElement(Latest, 10) AS ScheduledAt,
          JudgedAt
        FROM (
          SELECT
            TenantId,
            EvaluationId,
            max(UpdatedAt) AS JudgedAt,
            argMax(
              tuple(
                TraceId, EvaluatorId, Status, Score, Passed, Label, IsGuardrail, Origin,
                ConversationId, ScheduledAt
              ),
              UpdatedAt
            ) AS Latest
          FROM (
            SELECT
              TenantId, EvaluationId, TraceId, EvaluatorId, Status, Score, Passed, Label,
              IsGuardrail, UpdatedAt, ScheduledAt, ${late}
            FROM evaluation_runs
            WHERE TenantId = {tenantId:String}
              AND EvaluatorId IN {evaluatorIds:Array(String)}
              AND ScheduledAt >= {previousStart:DateTime64(3)} - INTERVAL 2 DAY
              AND ScheduledAt < {end:DateTime64(3)} + INTERVAL 2 DAY
              AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          ) AS evaluation_runs
          GROUP BY TenantId, EvaluationId
        )
        WHERE ${ONLINE_ORIGINS}
      )
    ) AS evaluations
      ON traces.TenantId = evaluations.TenantId
      AND traces.TraceId = evaluations.TraceId
  )
  WHERE Status = 'processed'
    AND (
      ifNull(ConversationId, '') = ''
      OR NOT has({conversationEvaluatorIds:Array(String)}, EvaluatorId)
      OR ConversationRank = 1
    )
  GROUP BY EvaluatorId, Period, Day
  ORDER BY EvaluatorId, Period, Day
`;

/** Goose 00141 columns, read as NULL while the target lacks them (NO-HOLDS). */
const TALLY_LATE_COLUMNS = {
  ...ORIGIN_LATE_COLUMN,
  Engine: "CAST(NULL AS Nullable(String))",
} as const;

/**
 * One project's settled online runs at their latest revision, by engine and evaluator type. A run
 * that recorded its origin counts whatever became of its evaluation; without one only the id of
 * an evaluation that still exists tells it from a result a caller reported.
 */
const onlineRunTallyQueryOf = (late: string): string => `
  SELECT
    Engine,
    EvaluatorType,
    countIf(Status != 'skipped') AS Runs,
    countIf(Status = 'error') AS Errors,
    countIf(Status = 'skipped') AS Skipped
  FROM (
    SELECT
      tupleElement(Latest, 1) AS EvaluatorType,
      tupleElement(Latest, 2) AS Status,
      tupleElement(Latest, 3) AS IsGuardrail,
      tupleElement(Latest, 4) AS Origin,
      tupleElement(Latest, 5) AS Engine,
      tupleElement(Latest, 6) AS EvaluatorId
    FROM (
      SELECT
        TenantId,
        EvaluationId,
        argMax(
          tuple(EvaluatorType, Status, IsGuardrail, Origin, Engine, EvaluatorId),
          UpdatedAt
        ) AS Latest
      FROM (
        SELECT
          TenantId, EvaluationId, EvaluatorId, EvaluatorType, Status, IsGuardrail, UpdatedAt,
          ${late}
        FROM evaluation_runs
        WHERE TenantId = {tenantId:String}
          AND ScheduledAt >= {since:DateTime64(3)}
          AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
      )
      GROUP BY TenantId, EvaluationId
    )
  )
  WHERE Status IN ('processed', 'error', 'skipped')
    AND ${ONLINE_ORIGINS}
    AND (Origin IS NOT NULL OR has({evaluatorIds:Array(String)}, EvaluatorId))
  GROUP BY Engine, EvaluatorType
  ORDER BY Runs DESC, EvaluatorType
`;

type ClickHouseOnlineRunTallyRow = {
  Engine: string | null;
  EvaluatorType: string;
  Runs: string | number;
  Errors: string | number;
  Skipped: string | number;
};

/** The error's code by its stored cause, which a target mid-upgrade may lack a column for. */
const errorCodeWithReason = evaluatorErrorCodeSql({ column: "Error", reasonColumn: "Reason" });
const errorCodeByTextAlone = evaluatorErrorCodeSql({
  column: "Error",
  reasonColumn: "CAST(NULL AS Nullable(String))",
});

/** Runs a read by the stored cause, and again by the text alone where `Reason` is not there. */
async function readWithErrorCode<Row>(
  read: (errorCode: ReturnType<typeof evaluatorErrorCodeSql>) => Promise<Row[]>,
): Promise<Row[]> {
  try {
    return await read(errorCodeWithReason);
  } catch (error) {
    if (!ClickHouseColumns.isMissing({ error, column: "Reason" })) throw error;
    return read(errorCodeByTextAlone);
  }
}

/** Each run at its latest revision; the error text becomes its code inside ClickHouse. */
const outcomeQueryOf = (errorCodeSql: string): string => `
  SELECT
    TenantId,
    EvaluatorId,
    any(EvaluatorType) AS EvaluatorType,
    ErrorCode,
    count() AS Runs,
    countIf(Status = 'error') AS Errors,
    countIf(Status = 'skipped') AS Skipped,
    maxIf(toUnixTimestamp64Milli(SettledAt), Status = 'error') AS LastErrorAt
  FROM (
    SELECT
      TenantId,
      tupleElement(Latest, 1) AS EvaluatorId,
      tupleElement(Latest, 2) AS EvaluatorType,
      tupleElement(Latest, 3) AS Status,
      tupleElement(Latest, 4) AS ErrorCode,
      tupleElement(Latest, 5) AS SettledAt
    FROM (
      SELECT
        TenantId,
        EvaluationId,
        argMax(
          tuple(
            EvaluatorId,
            EvaluatorType,
            Status,
            if(Status = 'error', ${errorCodeSql}, ''),
            coalesce(CompletedAt, UpdatedAt)
          ),
          UpdatedAt
        ) AS Latest
      FROM evaluation_runs
      WHERE TenantId IN ({tenantIds:Array(String)})
        AND ${withoutRemovedTraces("TenantId IN ({tenantIds:Array(String)})")}
        AND ScheduledAt >= {since:DateTime64(3)}
        AND ScheduledAt < {until:DateTime64(3)}
      GROUP BY TenantId, EvaluationId
    )
  )
  GROUP BY TenantId, EvaluatorId, ErrorCode
  ORDER BY TenantId, EvaluatorId, ErrorCode
  LIMIT {limit:UInt32} BY TenantId
`;

/** A statement stopped at its time (159, 160 when estimated) or memory (241) limit. */
const OVER_LIMIT_CODES = new Set(["159", "160", "241"]);
const OVER_LIMIT_TYPES = /TIMEOUT_EXCEEDED|TOO_SLOW|MEMORY_LIMIT_EXCEEDED/;

function isOverLimit(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  const type = "type" in error ? String(error.type) : "";
  return (
    OVER_LIMIT_CODES.has(code) ||
    OVER_LIMIT_TYPES.test(type) ||
    OVER_LIMIT_TYPES.test(error.message)
  );
}

type ClickHouseTypeVersionRow = {
  EvaluatorType: string;
  Runs: string | number;
  VersionedRuns: string | number;
  Evaluators: string | number;
  VersionedEvaluators: string | number;
  MixedEvaluators: string | number;
};

type ClickHouseTypeUsageRow = {
  EvaluatorType: string;
  Projects: string;
  Runs: string;
  Errors: string;
  Skipped: string;
  ErrorCodes: [string[], (number | string)[]];
};

type ClickHouseOutcomeRow = {
  TenantId: string;
  EvaluatorId: string;
  EvaluatorType: string;
  ErrorCode: string;
  Runs: string;
  Errors: string;
  Skipped: string;
  LastErrorAt: string;
};

type ClickHouseMonitorPerformanceRow = {
  EvaluatorId: string;
  Period: "current" | "previous";
  Day: string;
  ScoreSum: number;
  ScoreCount: string;
  PassSum: string;
  PassCount: string;
  /** sumMap's answer: the labels seen and, in step, how often each was seen. */
  LabelCounts: [string[], (number | string)[]];
};

/** Unlabelled results land under the empty key; that key is not a label. */
const toLabelCounts = (
  counts: ClickHouseMonitorPerformanceRow["LabelCounts"] | undefined,
): Record<string, number> => {
  const [labels, occurrences] = counts ?? [[], []];
  return Object.fromEntries(
    labels.flatMap((label, index) =>
      label === "" ? [] : [[label, Number(occurrences[index] ?? 0)] as const],
    ),
  );
};

type MonitorPerformanceClickHouseOptions = {
  resolveClient: EvaluationClickHouseResolver;
  /** The client whose column list says whether the tenant's target has Origin yet. */
  resolveQueryClient?: ClickHouseClientResolver;
  /** The organizations with a private ClickHouse; the shared one is always read too. */
  privateOrganizations?: () => readonly string[];
};

/** Private parity query for the online-evaluation performance chart. */
export class ClickHouseMonitorPerformanceRepository extends MonitorPerformanceRepository {
  static create(
    options: MonitorPerformanceClickHouseOptions,
  ): ClickHouseMonitorPerformanceRepository {
    return new ClickHouseMonitorPerformanceRepository(options);
  }

  private constructor(private readonly options: MonitorPerformanceClickHouseOptions) {
    super();
  }

  /** Origin and ConversationId, each its NULL default while the tenant's target lacks it. */
  private lateColumns({ tenantId }: { tenantId: string }): Promise<string> {
    const { resolveQueryClient } = this.options;
    return lateColumnsOf({
      resolveQueryClient,
      tenantId,
      table: "evaluation_runs",
      columns: PERFORMANCE_LATE_COLUMNS,
    });
  }

  async findBuckets(input: MonitorPerformanceBucketQuery): Promise<MonitorPerformanceBucket[]> {
    if (input.evaluatorIds.length === 0) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseMonitorPerformanceRepository.findBuckets",
    );
    const client = await this.options.resolveClient(input.tenantId);
    const read = async (late: string) => {
      const result = await client.query({
        query: queryForTimeZone({ timeZone: input.timeZone, late }),
        query_params: {
          tenantId: input.tenantId,
          evaluatorIds: input.evaluatorIds,
          conversationEvaluatorIds: input.conversationEvaluatorIds ?? [],
          previousStart: clickHouseMomentOf(input.previousStartMs),
          currentStart: clickHouseMomentOf(input.currentStartMs),
          end: clickHouseMomentOf(input.endMs),
        },
        format: "JSONEachRow",
        clickhouse_settings: ANALYTICS_CLICKHOUSE_SETTINGS,
      });
      // The session runs the statement when its rows are asked for, so json() is the read.
      return result.json<ClickHouseMonitorPerformanceRow>();
    };
    try {
      const rows = await readWithoutMissing({
        columns: PERFORMANCE_LATE_COLUMNS,
        late: await this.lateColumns({ tenantId: input.tenantId }),
        read,
      });
      return rows.map((row): MonitorPerformanceBucket => ({
        evaluatorId: row.EvaluatorId,
        period: row.Period,
        day: row.Day,
        scoreSum: Number(row.ScoreSum),
        scoreCount: Number(row.ScoreCount),
        passSum: Number(row.PassSum),
        passCount: Number(row.PassCount),
        labelCounts: toLabelCounts(row.LabelCounts),
      }));
    } catch (error) {
      logger.warn(
        {
          tenantId: input.tenantId,
          evaluatorCount: input.evaluatorIds.length,
          error,
        },
        "Failed to load online evaluation performance",
      );
      throw error;
    }
  }

  async findOnlineRunTallies(input: OnlineRunTallyQuery): Promise<OnlineRunTallyRow[]> {
    const { tenantId, evaluatorIds, since } = input;
    EventUtils.validateTenantId(
      { tenantId },
      "ClickHouseMonitorPerformanceRepository.findOnlineRunTallies",
    );
    const client = await this.options.resolveClient(tenantId);
    const late = await lateColumnsOf({
      resolveQueryClient: this.options.resolveQueryClient,
      tenantId,
      table: "evaluation_runs",
      columns: TALLY_LATE_COLUMNS,
    });
    const rows = await readWithoutMissing({
      columns: TALLY_LATE_COLUMNS,
      late,
      read: async (named) => {
        const result = await client.query({
          query: onlineRunTallyQueryOf(named),
          query_params: { tenantId, evaluatorIds, since: clickHouseMomentOf(since) },
          format: "JSONEachRow",
          clickhouse_settings: ANALYTICS_CLICKHOUSE_SETTINGS,
        });
        return result.json<ClickHouseOnlineRunTallyRow>();
      },
    });
    return rows.map((row): OnlineRunTallyRow => ({
      engine: row.Engine,
      evaluatorType: row.EvaluatorType,
      runs: Number(row.Runs),
      errors: Number(row.Errors),
      skipped: Number(row.Skipped),
    }));
  }

  /** One statement over the set, a declared tenant set as `findProjectsHoldingTrace` reads one. */
  async findOutcomeRows(input: EvaluatorOutcomeRowQuery): Promise<EvaluatorOutcomeRow[]> {
    const tenantIds = [...new Set(input.tenantIds)];
    const [firstTenantId] = tenantIds;
    if (firstTenantId === undefined || input.until <= input.since) return [];
    for (const tenantId of tenantIds) {
      EventUtils.validateTenantId(
        { tenantId },
        "ClickHouseMonitorPerformanceRepository.findOutcomeRows",
      );
    }
    const client = await this.options.resolveClient(firstTenantId);
    let rows: ClickHouseOutcomeRow[];
    try {
      rows = await readWithErrorCode(async ({ sql, params }) => {
        const result = await client.query({
          query: outcomeQueryOf(sql),
          query_params: {
            ...params,
            tenantIds,
            since: clickHouseMomentOf(input.since),
            until: clickHouseMomentOf(input.until),
            limit: input.limitPerTenant,
          },
          format: "JSONEachRow",
          clickhouse_settings: ANALYTICS_CLICKHOUSE_SETTINGS,
          tenantIds,
          // A set that times out is read again in halves, so retrying it whole only waits longer.
          ...(tenantIds.length > 1 ? { retryOnTimeout: false as const } : {}),
        });
        return result.json<ClickHouseOutcomeRow>();
      });
    } catch (error) {
      if (tenantIds.length < 2 || !isOverLimit(error)) throw error;
      throw new EvaluatorOutcomeReadOverLimitError({ tenantCount: tenantIds.length, cause: error });
    }
    return rows.map((row): EvaluatorOutcomeRow => {
      const lastErrorAt = Number(row.LastErrorAt);
      return {
        tenantId: row.TenantId,
        evaluatorId: row.EvaluatorId,
        evaluatorType: row.EvaluatorType,
        errorCode: row.ErrorCode,
        runs: Number(row.Runs),
        errors: Number(row.Errors),
        skipped: Number(row.Skipped),
        lastErrorAt: lastErrorAt > 0 ? lastErrorAt : null,
      };
    });
  }

  /** Reads two columns over the range and keeps no run, so revisions need no folding. */
  async findLastRunRows(
    input: Omit<EvaluatorOutcomeRowQuery, "limitPerTenant">,
  ): Promise<ProjectLastRunRow[]> {
    const tenantIds = [...new Set(input.tenantIds)];
    const [firstTenantId] = tenantIds;
    if (firstTenantId === undefined || input.until <= input.since) return [];
    for (const tenantId of tenantIds) {
      EventUtils.validateTenantId(
        { tenantId },
        "ClickHouseMonitorPerformanceRepository.findLastRunRows",
      );
    }
    const client = await this.options.resolveClient(firstTenantId);
    const result = await client.query({
      query: `
  SELECT TenantId, toUnixTimestamp64Milli(max(ScheduledAt)) AS LastRunAt
  FROM evaluation_runs
  WHERE TenantId IN ({tenantIds:Array(String)})
    AND ScheduledAt >= {since:DateTime64(3)}
    AND ScheduledAt < {until:DateTime64(3)}
  GROUP BY TenantId
`,
      query_params: {
        tenantIds,
        since: clickHouseMomentOf(input.since),
        until: clickHouseMomentOf(input.until),
      },
      format: "JSONEachRow",
      clickhouse_settings: ANALYTICS_CLICKHOUSE_SETTINGS,
      tenantIds,
    });
    const rows = await result.json<{ TenantId: string; LastRunAt: string | number }>();
    return rows.map((row) => ({ tenantId: row.TenantId, lastRunAt: Number(row.LastRunAt) }));
  }

  /** Every placement holding `evaluation_runs` read once; a tenant's rows live on one of them. */
  async findTypeUsageRows(input: EvaluatorTypeUsageRowQuery): Promise<EvaluatorTypeUsageRow[]> {
    if (input.until <= input.since) return [];
    const placements = [undefined, ...(this.options.privateOrganizations?.() ?? [])];
    const perPlacement = await Promise.all(
      placements.map((organizationId) => this.findTypeUsageRowsOn({ input, organizationId })),
    );
    return mergeTypeUsageRows({ rows: perPlacement.flat(), limit: input.limit });
  }

  private async findTypeUsageRowsOn({
    input,
    organizationId,
  }: {
    input: EvaluatorTypeUsageRowQuery;
    organizationId: string | undefined;
  }): Promise<EvaluatorTypeUsageRow[]> {
    const client = await this.options.resolveClient("");
    const rows = await readWithErrorCode(async ({ sql, params }) => {
      const result = await client.query({
        ...(organizationId === undefined ? {} : { organizationId }),
        // Every tenant's runs at their latest revision, per evaluator type.
        query: `
  SELECT
    EvaluatorType,
    uniqExact(TenantId) AS Projects,
    count() AS Runs,
    countIf(Status = 'error') AS Errors,
    countIf(Status = 'skipped') AS Skipped,
    sumMapIf([ErrorCode], [toUInt64(1)], Status = 'error') AS ErrorCodes
  FROM (
    SELECT
      TenantId,
      tupleElement(Latest, 1) AS EvaluatorType,
      tupleElement(Latest, 2) AS Status,
      tupleElement(Latest, 3) AS ErrorCode
    FROM (
      SELECT
        TenantId,
        EvaluationId,
        argMax(
          tuple(EvaluatorType, Status, if(Status = 'error', ${sql}, '')),
          UpdatedAt
        ) AS Latest
      FROM evaluation_runs
      WHERE ScheduledAt >= {since:DateTime64(3)}
        AND ScheduledAt < {until:DateTime64(3)}
      GROUP BY TenantId, EvaluationId
    )
  )
  GROUP BY EvaluatorType
  ORDER BY Runs DESC, EvaluatorType
  LIMIT {limit:UInt32}
`,
        query_params: {
          ...params,
          since: clickHouseMomentOf(input.since),
          until: clickHouseMomentOf(input.until),
          limit: input.limit,
        },
        format: "JSONEachRow",
        clickhouse_settings: STAFF_REPORT_CLICKHOUSE_SETTINGS,
        retryOnTimeout: false,
        signal: AbortSignal.timeout(STAFF_REPORT_ABORT_MS),
        // A staff platform report (ADR-202): counts per evaluator type over every tenant at once.
        SKIP_TENANT_CHECK: true,
      });
      return result.json<ClickHouseTypeUsageRow>();
    });
    return rows.map((row): EvaluatorTypeUsageRow => ({
      evaluatorType: row.EvaluatorType,
      projects: Number(row.Projects),
      runs: Number(row.Runs),
      errors: Number(row.Errors),
      skipped: Number(row.Skipped),
      errorsByCode: toLabelCounts(row.ErrorCodes),
    }));
  }

  /** Every placement read on its own: one that cannot be read is counted, never fails the read. */
  async findTypeVersionRows(
    input: EvaluatorTypeVersionRowQuery,
  ): Promise<EvaluatorTypeVersionRead> {
    if (input.until <= input.since) return { rows: [], unreadServers: 0 };
    const placements = [undefined, ...(this.options.privateOrganizations?.() ?? [])];
    const results = await Promise.allSettled(
      placements.map((organizationId) => this.findTypeVersionRowsOn({ input, organizationId })),
    );
    const rows: EvaluatorTypeVersionRow[] = [];
    let unreadServers = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        rows.push(...result.value);
        return;
      }
      unreadServers += 1;
      logger.warn(
        {
          privatePlacement: placements[index] !== undefined,
          errorName: result.reason instanceof Error ? result.reason.name : typeof result.reason,
        },
        "Evaluator version coverage could not read one ClickHouse server",
      );
    });
    return { rows: mergeTypeVersionRows({ rows }), unreadServers };
  }

  private async findTypeVersionRowsOn({
    input,
    organizationId,
  }: {
    input: EvaluatorTypeVersionRowQuery;
    organizationId: string | undefined;
  }): Promise<EvaluatorTypeVersionRow[]> {
    const client = await this.options.resolveClient("");
    const result = await client.query({
      ...(organizationId === undefined ? {} : { organizationId }),
      // Every tenant's runs at their latest revision, per evaluator, then per evaluator type.
      query: `
  SELECT
    EvaluatorType,
    sum(EvaluatorRuns) AS Runs,
    sum(EvaluatorVersionedRuns) AS VersionedRuns,
    count() AS Evaluators,
    countIf(EvaluatorVersionedRuns > 0) AS VersionedEvaluators,
    countIf(EvaluatorVersionedRuns > 0 AND EvaluatorVersionedRuns < EvaluatorRuns) AS MixedEvaluators
  FROM (
    SELECT
      TenantId,
      tupleElement(Latest, 1) AS EvaluatorId,
      tupleElement(Latest, 2) AS EvaluatorType,
      count() AS EvaluatorRuns,
      countIf(tupleElement(Latest, 3)) AS EvaluatorVersionedRuns
    FROM (
      SELECT
        TenantId,
        EvaluationId,
        argMax(tuple(EvaluatorId, EvaluatorType, EvaluatorVersion IS NOT NULL), UpdatedAt) AS Latest
      FROM evaluation_runs
      WHERE ScheduledAt >= {since:DateTime64(3)}
        AND ScheduledAt < {until:DateTime64(3)}
      GROUP BY TenantId, EvaluationId
    )
    GROUP BY TenantId, EvaluatorId, EvaluatorType
  )
  GROUP BY EvaluatorType
  ORDER BY Runs DESC, EvaluatorType
`,
      query_params: {
        since: clickHouseMomentOf(input.since),
        until: clickHouseMomentOf(input.until),
      },
      format: "JSONEachRow",
      clickhouse_settings: STAFF_REPORT_CLICKHOUSE_SETTINGS,
      retryOnTimeout: false,
      signal: AbortSignal.timeout(STAFF_REPORT_ABORT_MS),
      // A staff platform report (ADR-202): run counts per evaluator type over every tenant at once.
      SKIP_TENANT_CHECK: true,
    });
    return (await result.json<ClickHouseTypeVersionRow>()).map((row): EvaluatorTypeVersionRow => ({
      evaluatorType: row.EvaluatorType,
      runs: Number(row.Runs),
      versionedRuns: Number(row.VersionedRuns),
      evaluators: Number(row.Evaluators),
      versionedEvaluators: Number(row.VersionedEvaluators),
      mixedEvaluators: Number(row.MixedEvaluators),
    }));
  }

  async findTypeProjectRows(
    input: EvaluatorProjectUsageRowQuery,
  ): Promise<EvaluatorProjectUsageRow[]> {
    if (input.until <= input.since) return [];
    const placements = [undefined, ...(this.options.privateOrganizations?.() ?? [])];
    const perPlacement = await Promise.all(
      placements.map((organizationId) => this.findTypeProjectRowsOn({ input, organizationId })),
    );
    return perPlacement
      .flat()
      .toSorted((a, b) => b.runs - a.runs || (a.tenantId < b.tenantId ? -1 : 1))
      .slice(0, input.limit);
  }

  private async findTypeProjectRowsOn({
    input,
    organizationId,
  }: {
    input: EvaluatorProjectUsageRowQuery;
    organizationId: string | undefined;
  }): Promise<EvaluatorProjectUsageRow[]> {
    const client = await this.options.resolveClient("");
    const result = await client.query({
      ...(organizationId === undefined ? {} : { organizationId }),
      // Every tenant's runs whose latest revision is of the evaluator type, per tenant.
      query: `
  SELECT
    TenantId,
    count() AS Runs,
    countIf(Status = 'error') AS Errors,
    toUnixTimestamp64Milli(max(ScheduledAt)) AS LastRunAt,
    groupUniqArray({evaluatorsPerRow:UInt32})(tuple(EvaluatorId, IsGuardrail)) AS Evaluators
  FROM (
    SELECT
      TenantId,
      tupleElement(Latest, 1) AS Status,
      tupleElement(Latest, 2) AS IsGuardrail,
      tupleElement(Latest, 3) AS EvaluatorId,
      tupleElement(Latest, 4) AS ScheduledAt
    FROM (
      SELECT
        TenantId,
        EvaluationId,
        argMax(tuple(Status, IsGuardrail, EvaluatorId, ScheduledAt, EvaluatorType), UpdatedAt) AS Latest
      FROM evaluation_runs
      WHERE ScheduledAt >= {since:DateTime64(3)}
        AND ScheduledAt < {until:DateTime64(3)}
      GROUP BY TenantId, EvaluationId
      HAVING tupleElement(Latest, 5) = {evaluatorType:String}
    )
  )
  GROUP BY TenantId
  ORDER BY Runs DESC, TenantId
  LIMIT {limit:UInt32}
`,
      query_params: {
        evaluatorType: input.evaluatorType,
        evaluatorsPerRow: input.evaluatorsPerRow,
        since: clickHouseMomentOf(input.since),
        until: clickHouseMomentOf(input.until),
        limit: input.limit,
      },
      format: "JSONEachRow",
      clickhouse_settings: STAFF_REPORT_CLICKHOUSE_SETTINGS,
      retryOnTimeout: false,
      signal: AbortSignal.timeout(STAFF_REPORT_ABORT_MS),
      // A staff platform report (ADR-202): one evaluator type's runs over every tenant at once.
      SKIP_TENANT_CHECK: true,
    });
    return (await result.json<ClickHouseTypeProjectRow>()).map((row): EvaluatorProjectUsageRow => ({
      tenantId: row.TenantId,
      runs: Number(row.Runs),
      errors: Number(row.Errors),
      lastRunAt: Number(row.LastRunAt),
      evaluators: evaluatorsOf(row.Evaluators),
    }));
  }
}

type ClickHouseTypeProjectRow = {
  TenantId: string;
  Runs: string | number;
  Errors: string | number;
  LastRunAt: string | number;
  Evaluators: [string, number | string][];
};

/** Stored (id, guardrail) pairs, by id and then non-guardrail first. */
function evaluatorsOf(
  pairs: readonly [string, number | string][],
): EvaluatorProjectUsageRow["evaluators"] {
  return pairs
    .map(([evaluatorId, guardrail]) => ({ evaluatorId, guardrail: Number(guardrail) === 1 }))
    .toSorted(compareProjectEvaluators);
}
/** Per-placement rows summed per evaluator type: no tenant sits on two placements. */
function mergeTypeUsageRows({
  rows,
  limit,
}: {
  rows: readonly EvaluatorTypeUsageRow[];
  limit: number;
}): EvaluatorTypeUsageRow[] {
  const byType = new Map<string, EvaluatorTypeUsageRow>();
  for (const row of rows) {
    const known = byType.get(row.evaluatorType);
    if (known === undefined) {
      byType.set(row.evaluatorType, row);
      continue;
    }
    const codes = new Map(Object.entries(known.errorsByCode));
    for (const [code, count] of Object.entries(row.errorsByCode)) {
      codes.set(code, (codes.get(code) ?? 0) + count);
    }
    byType.set(row.evaluatorType, {
      evaluatorType: row.evaluatorType,
      projects: known.projects + row.projects,
      runs: known.runs + row.runs,
      errors: known.errors + row.errors,
      skipped: known.skipped + row.skipped,
      errorsByCode: Object.fromEntries(codes),
    });
  }
  return [...byType.values()]
    .toSorted((a, b) => b.runs - a.runs || (a.evaluatorType < b.evaluatorType ? -1 : 1))
    .slice(0, limit);
}

/** Per-placement version rows summed per evaluator type: no tenant sits on two placements. */
function mergeTypeVersionRows({
  rows,
}: {
  rows: readonly EvaluatorTypeVersionRow[];
}): EvaluatorTypeVersionRow[] {
  const byType = new Map<string, EvaluatorTypeVersionRow>();
  for (const row of rows) {
    const known = byType.get(row.evaluatorType);
    byType.set(
      row.evaluatorType,
      known === undefined
        ? row
        : {
            evaluatorType: row.evaluatorType,
            runs: known.runs + row.runs,
            versionedRuns: known.versionedRuns + row.versionedRuns,
            evaluators: known.evaluators + row.evaluators,
            versionedEvaluators: known.versionedEvaluators + row.versionedEvaluators,
            mixedEvaluators: known.mixedEvaluators + row.mixedEvaluators,
          },
    );
  }
  return [...byType.values()].toSorted(
    (a, b) => b.runs - a.runs || (a.evaluatorType < b.evaluatorType ? -1 : 1),
  );
}
