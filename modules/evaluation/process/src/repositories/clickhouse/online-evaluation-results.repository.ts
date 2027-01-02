import { type ClickHouseClientResolver, withoutRemovedTraces } from "@langwatch/clickhouse-client";
import {
  EVALUATION_SPEND_SKIP_REASONS,
  OTHER_TOPIC_LABEL,
  type ReviewBatchItem,
} from "@langwatch/evaluation-contract";
import { EventUtils } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { Temporal, toDate } from "@langwatch/time";

import { UNJUDGED_SKIP_REASONS } from "../../rules/evaluation-backfill.rules.ts";
import {
  BATCH_RESENT_SKIP_REASONS,
  type BatchWindowRunCounts,
} from "../../rules/evaluation-batch.rules.ts";
import { ONLINE_ORIGINS, ORIGIN_LATE_COLUMN } from "../../rules/evaluation-online-origin.rules.ts";
import {
  LOG_REFERENCE_RE2,
  rawFailureReasonsLimitOf,
  shownFailureReasons,
  failureCauseFieldOf,
  skipCodeFieldOf,
} from "../../rules/online-evaluation-results.rules.ts";
import {
  type FailureReason,
  type JudgedTrace,
  MATCHED_RESULT_LABEL,
  type OnlineEvaluationFailureReasonQuery,
  type OnlineEvaluationBatchCappedQuery,
  type OnlineEvaluationBatchConversationsQuery,
  type OnlineEvaluationBatchCountsQuery,
  type OnlineEvaluationBatchTracesQuery,
  type OnlineEvaluationJudgedTracesQuery,
  type OnlineEvaluationLatestResultQuery,
  OnlineEvaluationResultsRepository,
  type OnlineEvaluationResultBucket,
  type OnlineEvaluationResultBucketQuery,
  type OnlineEvaluationResultGranularity,
  type OnlineEvaluationReviewSampleQuery,
  type OnlineEvaluationScoreQuery,
  type OnlineEvaluationScoreSpread,
  type OnlineEvaluationTopicCountsQuery,
  type OnlineEvaluationTopicOutcomeQuery,
  type OnlineEvaluationTopicOverlap,
  type OnlineEvaluationTopicWindow,
  type StoredLatestResult,
  type TopicItemCounts,
} from "../online-evaluation-results.repository.ts";
import {
  type EvaluationClickHouseResolver,
  lateColumnsOf,
} from "./clickhouse.evaluation-session.store.ts";

const logger = createLogger("langwatch:evaluation:clickhouse.online-evaluation-results");

const TABLE_NAME = "evaluation_runs" as const;
const RUNS = "runs" as const;

const RESULTS_CLICKHOUSE_SETTINGS = {
  max_bytes_before_external_group_by: "500000000",
  max_execution_time: 15,
} as const;

/** Goose 00137, 00141 and 00144 columns, read as NULL while the target lacks them (NO-HOLDS). */
const LATE_COLUMNS = {
  EvaluatorVersion: "CAST(NULL AS Nullable(UInt32))",
  ...ORIGIN_LATE_COLUMN,
  CostUsd: "CAST(NULL AS Nullable(Float64))",
  JudgeInputTokens: "CAST(NULL AS Nullable(UInt64))",
  JudgeCacheReadTokens: "CAST(NULL AS Nullable(UInt64))",
  ConversationId: "CAST(NULL AS Nullable(String))",
} as const;

/** Goose 00147's column, NULL while the target lacks it: then no run is told as a batch's. */
const BATCH_WINDOW_LATE_COLUMN = {
  BatchPeriodEnd: "CAST(NULL AS Nullable(DateTime64(3)))",
} as const;

/** The counted runs' late columns with goose 00141's `Reason`, where a skip keeps its code. */
const REASON_LATE_COLUMNS = {
  ...LATE_COLUMNS,
  Reason: "CAST(NULL AS Nullable(String))",
} as const;

/** The run's second, and its zone's offset then; an hour is the run's own wall-clock hour. */
const RUN_SECOND = "toUnixTimestamp(toDateTime(ScheduledAt))";
const RUN_OFFSET = "timeZoneOffset(toDateTime(ScheduledAt, {timeZone:String}))";

/**
 * Each matches `bucketStartOf` in the rules. The hour skips `toStartOfHour`, which floors to
 * the UTC hour across a half-hour zone's clock change.
 */
const BUCKET_START: Record<OnlineEvaluationResultGranularity, string> = {
  hour: `toDateTime(${RUN_SECOND} - ((${RUN_SECOND} + ${RUN_OFFSET}) % 3600))`,
  day: "toStartOfDay(toDateTime(ScheduledAt), {timeZone:String})",
  week: "toDateTime(toMonday(ScheduledAt, {timeZone:String}), {timeZone:String})",
};

const clickHouseMomentOf = (epochMilliseconds: number): ReturnType<typeof toDate> =>
  toDate(Temporal.Instant.fromEpochMilliseconds(epochMilliseconds));

/**
 * Each run of the named monitors scheduled in the window at its latest revision. The tenant
 * predicate and the removed-trace anti-join read the raw table; `late` names the late columns.
 */
const latestRunsSql = ({ late, extras }: { late: string; extras: readonly RunExtra[] }): string => `
  SELECT
    tupleElement(Latest, 1) AS EvaluatorId,
    tupleElement(Latest, 2) AS Status,
    tupleElement(Latest, 3) AS Score,
    tupleElement(Latest, 4) AS Passed,
    tupleElement(Latest, 5) AS Label,
    tupleElement(Latest, 6) AS ScheduledAt,
    tupleElement(Latest, 7) AS EvaluatorVersion,
    tupleElement(Latest, 8) AS Origin,
    tupleElement(Latest, 9) AS CostUsd,
    tupleElement(Latest, 10) AS IsGuardrail,
    tupleElement(Latest, 11) AS JudgeInputTokens,
    tupleElement(Latest, 12) AS JudgeCacheReadTokens,
    tupleElement(Latest, 13) AS ConversationId,
    ${extras.map((extra, index) => `tupleElement(Latest, ${14 + index}) AS ${extra.name},`).join("\n    ")}
    JudgedAt,
    EvaluationId
  FROM (
    SELECT
      EvaluationId,
      max(UpdatedAt) AS JudgedAt,
      argMax(
        tuple(
          EvaluatorId, Status, Score, Passed, Label, ScheduledAt,
          EvaluatorVersion, Origin, CostUsd, IsGuardrail,
          JudgeInputTokens, JudgeCacheReadTokens, ConversationId${extras.map((extra) => `, ${extra.name}`).join("")}
        ),
        UpdatedAt
      ) AS Latest
    FROM (
      SELECT
        ${RUNS}.EvaluationId AS EvaluationId, ${RUNS}.UpdatedAt AS UpdatedAt,
        ${RUNS}.EvaluatorId AS EvaluatorId, ${RUNS}.Status AS Status,
        ${RUNS}.Score AS Score, ${RUNS}.Passed AS Passed, ${RUNS}.Label AS Label,
        ${RUNS}.ScheduledAt AS ScheduledAt, ${RUNS}.IsGuardrail AS IsGuardrail, ${late}${extras.map(({ column }) => (column ? `,\n        ${column}` : "")).join("")}
      FROM ${TABLE_NAME} AS ${RUNS}
      WHERE TenantId = {tenantId:String}
        AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
        AND EvaluatorId IN {monitorIds:Array(String)}
        AND ScheduledAt >= {start:DateTime64(3)}
        AND ScheduledAt < {end:DateTime64(3)}
    )
    GROUP BY EvaluationId
  )
`;

/** A batch run's window end in epoch milliseconds; zero, which no window ends at, for another. */
const BATCH_END_MS = "toUnixTimestamp64Milli(ifNull(BatchPeriodEnd, toDateTime64(0, 3)))";

/** What a batch run counts as in its window, as {@link batchCountsSql} names it. */
const BATCH_ITEM = `if(
          ifNull(ConversationId, '') != '' AND arrayExists(
            (spanMonitor, spanFirst, spanLast) -> spanMonitor = EvaluatorId AND ${BATCH_END_MS} >= spanFirst AND ${BATCH_END_MS} <= spanLast,
            {spanMonitorIds:Array(String)}, {spanFirstEndsMs:Array(Int64)}, {spanLastEndsMs:Array(Int64)}
          ),
          concat('conversation:', ifNull(ConversationId, '')),
          concat('trace:', if(ifNull(TraceId, '') = '', EvaluationId, ifNull(TraceId, '')))
        )`;

/**
 * The latest written run of each batch item in its window. It reads only the runs of a batch, by
 * an aggregation that can spill, so the project's other runs are never ranked for it.
 */
const latestBatchRunsSql = (late: string): string => `
  SELECT argMax(EvaluationId, tuple(JudgedAt, EvaluationId))
  FROM (
    SELECT
      EvaluationId,
      JudgedAt,
      tupleElement(Latest, 1) AS EvaluatorId,
      tupleElement(Latest, 2) AS BatchPeriodEnd,
      tupleElement(Latest, 3) AS TraceId,
      tupleElement(Latest, 4) AS ConversationId,
      tupleElement(Latest, 5) AS Origin,
      tupleElement(Latest, 6) AS IsGuardrail
    FROM (
      SELECT
        EvaluationId,
        max(UpdatedAt) AS JudgedAt,
        argMax(
          tuple(EvaluatorId, BatchPeriodEnd, TraceId, ConversationId, Origin, IsGuardrail),
          UpdatedAt
        ) AS Latest
      FROM (
        SELECT
          ${RUNS}.EvaluationId AS EvaluationId, ${RUNS}.UpdatedAt AS UpdatedAt,
          ${RUNS}.EvaluatorId AS EvaluatorId, ${RUNS}.TraceId AS TraceId,
          ${RUNS}.IsGuardrail AS IsGuardrail, ${late}
        FROM ${TABLE_NAME} AS ${RUNS}
        WHERE TenantId = {tenantId:String}
          AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
          AND EvaluatorId IN {monitorIds:Array(String)}
          AND ScheduledAt >= {start:DateTime64(3)}
          AND ScheduledAt < {end:DateTime64(3)}
      )
      WHERE BatchPeriodEnd IS NOT NULL
      GROUP BY EvaluationId
    )
  )
  WHERE ${ONLINE_ORIGINS}
  GROUP BY EvaluatorId, BatchPeriodEnd, ${BATCH_ITEM}
`;

/**
 * The online runs, each marked whether its result counts: of a conversation-level evaluation only
 * the latest run of each conversation does (ADR-260), and of a batch item only its latest run in
 * its window (ADR-261); runs of one time rank by when they were written in both.
 */
const countedRunsSql = ({ late, extras = "none", countsBatches }: CountedRuns): string => `
  SELECT
    *,
    (ConversationId IS NULL
      OR NOT has({conversationMonitorIds:Array(String)}, EvaluatorId)
      OR ConversationRank = 1)${countsBatches ? ` AND (BatchPeriodEnd IS NULL OR EvaluationId IN (${latestBatchRunsSql(late)}))` : ""} AS Counted
  FROM (
    SELECT
      *,
      row_number() OVER (
        PARTITION BY EvaluatorId, ConversationId
        ORDER BY ScheduledAt DESC, JudgedAt DESC, EvaluationId DESC
      ) AS ConversationRank
    FROM (${latestRunsSql({ late, extras: [...RUN_EXTRAS[extras], ...(countsBatches ? [BATCH_EXTRA] : [])] })})
    WHERE ${ONLINE_ORIGINS}
  )
`;

/** Why a run did not judge: its error text when it errored, its skip details when skipped. */
const MESSAGE_COLUMN = `multiIf(
          ${RUNS}.Status = 'error', ${RUNS}.Error,
          ${RUNS}.Status = 'skipped', ${RUNS}.Details,
          CAST(NULL AS Nullable(String))
        ) AS Message`;

/**
 * The columns a read adds past the counted ones: none, a run's stored code, or that and its text.
 * `Reason` has no column here, as {@link REASON_LATE_COLUMNS} already names it.
 */
type RunExtras = "none" | "reason" | "message";
type RunExtra = Readonly<{ name: string; column?: string }>;
const RUN_EXTRAS: Record<RunExtras, readonly RunExtra[]> = {
  none: [],
  reason: [{ name: "Reason" }],
  message: [{ name: "Reason" }, { name: "Message", column: MESSAGE_COLUMN }],
};

/** The window end that tells a batch's run, which is among the late columns. */
const BATCH_EXTRA: RunExtra = { name: "BatchPeriodEnd" };

/** What {@link countedRunsSql} reads; it looks for resent items only when the range has windows. */
type CountedRuns = Readonly<{ late: string; extras?: RunExtras; countsBatches: boolean }>;

/**
 * The counted errored and skipped runs grouped by their whole text less its log reference, and
 * the `limit` most frequent texts of each kind, read whole so redaction sees every key.
 */
const failureReasonsSql = (runs: Omit<CountedRuns, "extras">): string => `
  SELECT
    Status,
    Text AS ReadText,
    max(Reason) AS StoredCode,
    count() AS Count
  FROM (
    SELECT Status, Reason, trimBoth(replaceRegexpAll(ifNull(Message, ''), '${LOG_REFERENCE_RE2}', '')) AS Text
    FROM (${countedRunsSql({ ...runs, extras: "message" })})
    WHERE Counted AND Status IN ('error', 'skipped')
  )
  WHERE Text != ''
  GROUP BY Status, Text
  ORDER BY Status, Count DESC, Text
  LIMIT {limit:UInt32} BY Status
`;

/** The counted results, newest first, up to the limit, without the text each one carries. */
const latestResultsSql = (runs: Omit<CountedRuns, "extras">): string => `
  SELECT
    EvaluationId,
    ConversationId,
    toUnixTimestamp64Milli(ScheduledAt) AS ScheduledAtMs,
    Status,
    Passed,
    Score,
    Label,
    Reason AS StoredCode
  FROM (${countedRunsSql({ ...runs, extras: "reason" })})
  WHERE Counted AND Status IN ('processed', 'error', 'skipped')
    AND ({failedOnly:UInt8} = 0 OR Status = 'error' OR Passed = 0)
  ORDER BY ScheduledAt DESC, EvaluationId DESC
  LIMIT {limit:UInt32}
`;

/** One version's answered results in the order the seed hashes them; versions count from 1. */
const reviewSampleSql = (runs: Omit<CountedRuns, "extras">): string => `
  SELECT EvaluationId, Passed, Score, Label
  FROM (${countedRunsSql(runs)})
  WHERE Counted AND Status = 'processed'
    AND ifNull(EvaluatorVersion, 0) = {version:UInt32}
    AND (Passed IS NOT NULL OR Score IS NOT NULL OR Label IS NOT NULL)
  ORDER BY cityHash64(EvaluationId, {seed:String}), EvaluationId
  LIMIT {limit:UInt32}
`;

/**
 * The trace and text of the listed results alone, each at its latest revision: error text for
 * an error, details otherwise. Heavy columns never pass through the window's own dedup.
 */
// ID_BOUND_SKIP: at most 50 ids on the sorting key, inside the caller's own ScheduledAt window.
const LATEST_RESULT_TEXTS_SQL = `
  SELECT
    EvaluationId,
    TraceId,
    if(Status = 'error', Error, Details) AS Message
  FROM ${TABLE_NAME}
  WHERE TenantId = {tenantId:String}
    AND EvaluatorId = {monitorId:String}
    AND EvaluationId IN {evaluationIds:Array(String)}
    AND ScheduledAt >= {start:DateTime64(3)}
    AND ScheduledAt < {end:DateTime64(3)}
    AND (EvaluationId, UpdatedAt) IN (
      SELECT EvaluationId, max(UpdatedAt)
      FROM ${TABLE_NAME}
      WHERE TenantId = {tenantId:String}
        AND EvaluatorId = {monitorId:String}
        AND EvaluationId IN {evaluationIds:Array(String)}
        AND ScheduledAt >= {start:DateTime64(3)}
        AND ScheduledAt < {end:DateTime64(3)}
      GROUP BY EvaluationId
    )
`;

const bucketsSql = ({
  runs,
  granularity,
  byVersion,
}: {
  runs: CountedRuns;
  granularity: OnlineEvaluationResultGranularity;
  byVersion: boolean;
}): string => `
  SELECT
    EvaluatorId,
    toInt64(toUnixTimestamp(${BUCKET_START[granularity]})) * 1000 AS BucketStart,
    ${byVersion ? "EvaluatorVersion" : "CAST(NULL AS Nullable(UInt32))"} AS Version,
    countIf(Counted AND Status = 'processed') AS Runs,
    countIf(Counted AND Status = 'error') AS Errors,
    countIf(Counted AND Status = 'skipped') AS Skipped,
    countIf(Counted AND Status = 'processed' AND Passed = 1) AS PassedRuns,
    countIf(Counted AND Status = 'processed' AND Passed IS NOT NULL) AS PassCount,
    countIf(Counted AND Status = 'processed' AND Label = {matchedLabel:String}) AS MatchedRuns,
    sumIf(ifNull(Score, 0), Counted AND Status = 'processed') AS ScoreSum,
    countIf(Counted AND Status = 'processed' AND Score IS NOT NULL) AS ScoreCount,
    sumMapIf([ifNull(Label, '')], [toUInt64(1)], Counted AND Status = 'processed') AS LabelCounts,
    sum(ifNull(CostUsd, 0)) AS CostSum,
    count(CostUsd) AS CostCount,
    sum(ifNull(JudgeInputTokens, 0)) AS JudgeInputTokens,
    sum(ifNull(JudgeCacheReadTokens, 0)) AS JudgeCacheReadTokens,
    toUnixTimestamp64Milli(min(ScheduledAt)) AS FirstRunAt,
    toUnixTimestamp64Milli(max(ScheduledAt)) AS LastRunAt,
    toUnixTimestamp64Milli(max(JudgedAt)) AS LastJudgedAt
  FROM (${countedRunsSql(runs)})
  GROUP BY EvaluatorId, BucketStart, Version
  ORDER BY EvaluatorId, BucketStart, Version
`;

const scoreBoundsSql = (runs: CountedRuns): string => `
  SELECT min(Score) AS Low, max(Score) AS High, count() AS Scored
  FROM (${countedRunsSql(runs)})
  WHERE Counted AND Status = 'processed' AND Score IS NOT NULL
`;

const scoreBinsSql = (runs: CountedRuns): string => `
  SELECT
    if(
      {high:Float64} = {low:Float64},
      0,
      least(toUInt32(floor((Score - {low:Float64}) / ({high:Float64} - {low:Float64}) * {bins:UInt32})), {bins:UInt32} - 1)
    ) AS Bin,
    count() AS Count
  FROM (${countedRunsSql(runs)})
  WHERE Counted AND Status = 'processed' AND Score IS NOT NULL
    AND Score >= {low:Float64} AND Score <= {high:Float64}
  GROUP BY Bin
  ORDER BY Bin
`;

/** Goose 00141, 00144 and 00147 columns of a window's counts, NULL while the target lacks them. */
const BATCH_LATE_COLUMNS = {
  Reason: "CAST(NULL AS Nullable(String))",
  ConversationId: "CAST(NULL AS Nullable(String))",
  ...BATCH_WINDOW_LATE_COLUMN,
} as const;

/**
 * Each window's runs, one per item (a trace, or a conversation when asked) at its latest revision
 * across every evaluation id, so a replay or a resend counts once. A batch run is scheduled on its
 * window's last millisecond, or after it by an older release, which bounds the partitions read.
 */
const batchCountsSql = (late: string): string => `
  SELECT
    PeriodEndMs,
    countIf(Status = 'processed') AS Judged,
    countIf(Status = 'skipped' AND has({capReasons:Array(String)}, ifNull(Reason, ''))) AS Capped,
    countIf(Status = 'skipped' AND NOT has({capReasons:Array(String)}, ifNull(Reason, ''))) AS Skipped,
    countIf(Status = 'error') AS Failed,
    countIf(Status = 'processed' AND Passed = 1) AS PassedCount,
    countIf(Status = 'processed' AND Passed IS NOT NULL) AS WithVerdict,
    countIf(Status = 'processed' AND Score IS NOT NULL) AS Scored,
    sumIf(ifNull(Score, 0), Status = 'processed' AND Score IS NOT NULL) AS ScoreTotal
  FROM (
    SELECT
      PeriodEndMs,
      tupleElement(Latest, 1) AS Status,
      tupleElement(Latest, 2) AS Reason,
      tupleElement(Latest, 3) AS Passed,
      tupleElement(Latest, 4) AS Score
    FROM (
      SELECT
        toUnixTimestamp64Milli(BatchPeriodEnd) AS PeriodEndMs,
        if(PeriodEndMs IN {conversationEndsMs:Array(Int64)} AND ifNull(ConversationId, '') != '',
          concat('conversation:', ConversationId), concat('trace:', TraceId)) AS Item,
        argMax(tuple(Status, Reason, Passed, Score), UpdatedAt) AS Latest
      FROM (
        SELECT
          ${RUNS}.TraceId AS TraceId, ${RUNS}.Status AS Status,
          ${RUNS}.Passed AS Passed, ${RUNS}.Score AS Score,
          ${RUNS}.UpdatedAt AS UpdatedAt, ${late}
        FROM ${TABLE_NAME} AS ${RUNS}
        WHERE TenantId = {tenantId:String}
          AND EvaluatorId = {monitorId:String}
          AND ScheduledAt >= {earliestRun:DateTime64(3)}
      )
      WHERE BatchPeriodEnd IS NOT NULL
        AND toUnixTimestamp64Milli(BatchPeriodEnd) IN {periodEndsMs:Array(Int64)}
      GROUP BY PeriodEndMs, Item
    )
  )
  GROUP BY PeriodEndMs
`;

/** Goose 00141 and 00144 columns the topics read, NULL while the target lacks them. */
const TOPIC_LATE_COLUMNS = {
  Origin: "CAST(NULL AS Nullable(String))",
  ConversationId: "CAST(NULL AS Nullable(String))",
} as const;

/** An item is its conversation, or its trace when it has none, the kind kept apart (ADR-262). */
const ITEM_KEY = `if(ifNull(ConversationId, '') = '',
    if(ifNull(TraceId, '') = '', '', concat('trace:', TraceId)),
    concat('conversation:', ConversationId))`;

/** Each processed online result of the named evaluations in the window, latest revision, keyed. */
const keyedResultsSql = (late: string): string => `
  SELECT
    tupleElement(Latest, 1) AS EvaluatorId,
    tupleElement(Latest, 2) AS Status,
    tupleElement(Latest, 3) AS Passed,
    tupleElement(Latest, 4) AS Label,
    tupleElement(Latest, 5) AS ScheduledAt,
    tupleElement(Latest, 6) AS ItemKey,
    tupleElement(Latest, 7) AS Origin,
    tupleElement(Latest, 8) AS IsGuardrail,
    EvaluationId
  FROM (
    SELECT
      EvaluationId,
      argMax(
        tuple(EvaluatorId, Status, Passed, Label, ScheduledAt, ${ITEM_KEY}, Origin, IsGuardrail),
        UpdatedAt
      ) AS Latest
    FROM (
      SELECT
        ${RUNS}.EvaluationId AS EvaluationId, ${RUNS}.UpdatedAt AS UpdatedAt,
        ${RUNS}.EvaluatorId AS EvaluatorId, ${RUNS}.Status AS Status,
        ${RUNS}.Passed AS Passed, ${RUNS}.Label AS Label, ${RUNS}.TraceId AS TraceId,
        ${RUNS}.ScheduledAt AS ScheduledAt, ${RUNS}.IsGuardrail AS IsGuardrail, ${late}
      FROM ${TABLE_NAME} AS ${RUNS}
      WHERE TenantId = {tenantId:String}
        AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}
        AND EvaluatorId IN {evaluatorIds:Array(String)}
        AND ScheduledAt >= {start:DateTime64(3)}
        AND ScheduledAt < {end:DateTime64(3)}
    )
    GROUP BY EvaluationId
  )
  WHERE Status = 'processed' AND ItemKey != '' AND ${ONLINE_ORIGINS}
`;

/** Each item of the topic evaluation once, at the topic of its latest result. */
const topicItemsSql = (late: string): string => `
  SELECT
    ItemKey,
    tupleElement(argMax(tuple(ifNull(Label, {otherTopic:String})), (ScheduledAt, EvaluationId)), 1)
      AS Topic
  FROM (${keyedResultsSql(late)})
  WHERE EvaluatorId = {monitorId:String}
  GROUP BY ItemKey
`;

/** Each item's latest verdict under each named outcome evaluation. */
const outcomeItemsSql = (late: string): string => `
  SELECT
    EvaluatorId,
    ItemKey,
    tupleElement(argMax(tuple(Passed), (ScheduledAt, EvaluationId)), 1) AS ItemPassed
  FROM (${keyedResultsSql(late)})
  WHERE EvaluatorId IN {outcomeIds:Array(String)} AND Passed IS NOT NULL
  GROUP BY EvaluatorId, ItemKey
`;

const topicOutcomeOverlapSql = (late: string): string => `
  SELECT EvaluatorId, count() AS Shared
  FROM (${outcomeItemsSql(late)})
  WHERE ItemKey IN (SELECT ItemKey FROM (${topicItemsSql(late)}))
  GROUP BY EvaluatorId
`;

const topicCountsSql = ({ late, withOutcome }: { late: string; withOutcome: boolean }): string =>
  withOutcome
    ? `
  SELECT
    topics.Topic AS Topic,
    count() AS Items,
    countIf(startsWith(topics.ItemKey, 'conversation:')) AS ConversationItems,
    countIf(outcomes.Judged = 1) AS Judged,
    countIf(outcomes.Judged = 1 AND outcomes.ItemPassed = 1) AS PassedItems
  FROM (${topicItemsSql(late)}) AS topics
  LEFT JOIN (
    SELECT ItemKey, ItemPassed, toUInt8(1) AS Judged FROM (${outcomeItemsSql(late)})
  ) AS outcomes ON topics.ItemKey = outcomes.ItemKey
  GROUP BY Topic
`
    : `
  SELECT
    Topic,
    count() AS Items,
    countIf(startsWith(ItemKey, 'conversation:')) AS ConversationItems,
    toUInt64(0) AS Judged,
    toUInt64(0) AS PassedItems
  FROM (${topicItemsSql(late)})
  GROUP BY Topic
`;

/** Goose 00137 and 00141 columns a trace's results are told apart by, NULL while missing. */
const JUDGED_LATE_COLUMNS = {
  EvaluatorVersion: "CAST(NULL AS Nullable(UInt32))",
  ...ORIGIN_LATE_COLUMN,
  Reason: "CAST(NULL AS Nullable(String))",
} as const;

/** Each named trace with a good result, and whether it is of the version asked for. */
const judgedTracesSql = (late: string): string => `
  SELECT
    TraceId,
    countIf(EvaluatorVersion IS NOT DISTINCT FROM {version:Nullable(UInt32)}) > 0 AS AtVersion,
    countIf(EvaluatorVersion IS DISTINCT FROM {version:Nullable(UInt32)}) > 0 AS AtOtherVersion
  FROM (
    SELECT
      tupleElement(Latest, 1) AS TraceId,
      tupleElement(Latest, 2) AS Status,
      tupleElement(Latest, 3) AS Reason,
      tupleElement(Latest, 4) AS EvaluatorVersion,
      tupleElement(Latest, 5) AS Origin,
      tupleElement(Latest, 6) AS IsGuardrail
    FROM (
      SELECT
        EvaluationId,
        argMax(tuple(TraceId, Status, Reason, EvaluatorVersion, Origin, IsGuardrail), UpdatedAt)
          AS Latest
      FROM (
        SELECT
          ${RUNS}.EvaluationId AS EvaluationId, ${RUNS}.UpdatedAt AS UpdatedAt,
          ${RUNS}.TraceId AS TraceId, ${RUNS}.Status AS Status,
          ${RUNS}.IsGuardrail AS IsGuardrail, ${late}
        FROM ${TABLE_NAME} AS ${RUNS}
        WHERE TenantId = {tenantId:String}
          AND EvaluatorId = {monitorId:String}
          AND TraceId IN {traceIds:Array(String)}
          AND ScheduledAt >= {start:DateTime64(3)}
          AND ScheduledAt < {end:DateTime64(3)}
      )
      GROUP BY EvaluationId
    )
  )
  WHERE ${ONLINE_ORIGINS}
    AND (Status = 'processed'
      OR (Status = 'skipped' AND NOT has({unjudgedReasons:Array(String)}, ifNull(Reason, ''))))
  GROUP BY TraceId
`;

type ClickHouseJudgedTraceRow = {
  TraceId: string;
  AtVersion: number | boolean;
  AtOtherVersion: number | boolean;
};

type ClickHouseLatestResultRow = {
  EvaluationId: string;
  ConversationId: string | null;
  ScheduledAtMs: number | string;
  Status: StoredLatestResult["status"];
  Passed: number | boolean | null;
  Score: number | null;
  Label: string | null;
  StoredCode: string | null;
};

type ClickHouseReviewSampleRow = Pick<
  ClickHouseLatestResultRow,
  "EvaluationId" | "Passed" | "Score" | "Label"
>;

type ClickHouseLatestResultText = {
  EvaluationId: string;
  TraceId: string | null;
  Message: string | null;
};

type ClickHouseFailureReasonRow = {
  Status: string;
  ReadText: string;
  StoredCode: string | null;
  Count: number | string;
};

type ClickHouseTopicOverlapRow = { EvaluatorId: string; Shared: number | string };
type ClickHouseTopicCountsRow = {
  Topic: string;
  Items: number | string;
  ConversationItems: number | string;
  Judged: number | string;
  PassedItems: number | string;
};

/** The latest trace of each listed item whose latest run in one window a spent limit skipped. */
const batchCappedTracesSql = (late: string): string => `
  SELECT tupleElement(Latest, 1) AS TraceId
  FROM (
    SELECT
      if({byConversation:Bool} AND ifNull(ConversationId, '') != '',
        concat('conversation:', ConversationId), concat('trace:', TraceId)) AS Item,
      argMax(tuple(TraceId, Status, ifNull(Reason, '')), UpdatedAt) AS Latest
    FROM (
      SELECT
        ${RUNS}.TraceId AS TraceId, ${RUNS}.Status AS Status,
        ${RUNS}.UpdatedAt AS UpdatedAt, ${late}
      FROM ${TABLE_NAME} AS ${RUNS}
      WHERE TenantId = {tenantId:String}
        AND EvaluatorId = {monitorId:String}
        AND ScheduledAt >= {earliestRun:DateTime64(3)}
    )
    WHERE toUnixTimestamp64Milli(BatchPeriodEnd) = {periodEndMs:Int64}
      AND Item IN {items:Array(String)}
    GROUP BY Item
  )
  WHERE tupleElement(Latest, 2) = 'skipped'
    AND has({capReasons:Array(String)}, tupleElement(Latest, 3))
`;

/** The listed traces with a run in one window, whichever its outcome. */
const batchTracesSql = (late: string): string => `
  SELECT DISTINCT TraceId
  FROM (
    SELECT ${RUNS}.TraceId AS TraceId, ${late}
    FROM ${TABLE_NAME} AS ${RUNS}
    WHERE TenantId = {tenantId:String}
      AND EvaluatorId = {monitorId:String}
      AND TraceId IN {traceIds:Array(String)}
      AND ScheduledAt >= {earliestRun:DateTime64(3)}
  )
  WHERE toUnixTimestamp64Milli(BatchPeriodEnd) = {periodEndMs:Int64}
`;

/** The listed conversations with a run in one window, whichever its outcome. */
const batchConversationsSql = (late: string): string => `
  SELECT DISTINCT ifNull(ConversationId, '') AS Conversation
  FROM (
    SELECT ${late}
    FROM ${TABLE_NAME} AS ${RUNS}
    WHERE TenantId = {tenantId:String}
      AND EvaluatorId = {monitorId:String}
      AND ScheduledAt >= {earliestRun:DateTime64(3)}
  )
  WHERE toUnixTimestamp64Milli(BatchPeriodEnd) = {periodEndMs:Int64}
    AND Conversation IN {conversationIds:Array(String)}
`;

type ClickHouseBatchCountsRow = {
  PeriodEndMs: number | string;
  Judged: number | string;
  Capped: number | string;
  Skipped: number | string;
  Failed: number | string;
  PassedCount: number | string;
  WithVerdict: number | string;
  Scored: number | string;
  ScoreTotal: number | string;
};

type ClickHouseBucketRow = {
  EvaluatorId: string;
  BucketStart: number | string;
  Version: number | null;
  Runs: number | string;
  Errors: number | string;
  Skipped: number | string;
  PassedRuns: number | string;
  PassCount: number | string;
  MatchedRuns: number | string;
  ScoreSum: number;
  ScoreCount: number | string;
  /** sumMap's answer: the labels seen and, in step, how often each was seen. */
  LabelCounts: [string[], (number | string)[]];
  CostSum: number;
  CostCount: number | string;
  JudgeInputTokens: number | string;
  JudgeCacheReadTokens: number | string;
  FirstRunAt: number | string;
  LastRunAt: number | string;
  LastJudgedAt: number | string;
};

type ClickHouseScoreBoundsRow = {
  Low: number | null;
  High: number | null;
  Scored: number | string;
};
type ClickHouseScoreBinRow = { Bin: number | string; Count: number | string };

/** Unlabelled results land under the empty key; that key is not a label. */
const toLabelCounts = (counts: ClickHouseBucketRow["LabelCounts"]): Record<string, number> => {
  const [labels, occurrences] = counts;
  return Object.fromEntries(
    labels.flatMap((label, index) =>
      label === "" ? [] : [[label, Number(occurrences[index] ?? 0)] as const],
    ),
  );
};

type CountedQuery = Pick<OnlineEvaluationResultBucketQuery, "tenantId" | "batchItems">;

/** The windows that count conversations, as {@link BATCH_ITEM} reads them; none without windows. */
function batchSpanParams({ batchItems }: CountedQuery): Record<string, unknown> {
  if (!batchItems) return {};
  const { conversationSpans } = batchItems;
  return {
    spanMonitorIds: conversationSpans.map(({ monitorId }) => monitorId),
    spanFirstEndsMs: conversationSpans.map(({ firstEndMs }) => firstEndMs),
    spanLastEndsMs: conversationSpans.map(({ lastEndMs }) => lastEndMs),
  };
}

type OnlineEvaluationResultsClickHouseOptions = {
  resolveClient: EvaluationClickHouseResolver;
  /** The client whose column list says which late columns the tenant's target has. */
  resolveQueryClient?: ClickHouseClientResolver;
};

/** The S1 list and S4 Results reads over `evaluation_runs` (ADR-245). */
export class ClickHouseOnlineEvaluationResultsRepository extends OnlineEvaluationResultsRepository {
  static create(
    options: OnlineEvaluationResultsClickHouseOptions,
  ): ClickHouseOnlineEvaluationResultsRepository {
    return new ClickHouseOnlineEvaluationResultsRepository(options);
  }

  private constructor(private readonly options: OnlineEvaluationResultsClickHouseOptions) {
    super();
  }

  async findBuckets(
    input: OnlineEvaluationResultBucketQuery,
  ): Promise<OnlineEvaluationResultBucket[]> {
    if (input.monitorIds.length === 0 || input.endMs <= input.startMs) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findBuckets",
    );
    const rows = await this.read<ClickHouseBucketRow>({
      tenantId: input.tenantId,
      monitorCount: input.monitorIds.length,
      query: bucketsSql({
        runs: await this.countedRuns({ query: input }),
        granularity: input.granularity,
        byVersion: input.byVersion,
      }),
      params: {
        monitorIds: [...input.monitorIds],
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
        timeZone: input.timeZone,
        matchedLabel: MATCHED_RESULT_LABEL,
        conversationMonitorIds: [...(input.conversationMonitorIds ?? [])],
        ...batchSpanParams(input),
      },
    });
    return rows.map((row): OnlineEvaluationResultBucket => ({
      monitorId: row.EvaluatorId,
      start: Number(row.BucketStart),
      version: row.Version === null ? null : Number(row.Version),
      runs: Number(row.Runs),
      errors: Number(row.Errors),
      skipped: Number(row.Skipped),
      passed: Number(row.PassedRuns),
      passCount: Number(row.PassCount),
      matched: Number(row.MatchedRuns),
      scoreSum: Number(row.ScoreSum),
      scoreCount: Number(row.ScoreCount),
      labelCounts: toLabelCounts(row.LabelCounts),
      costUsd: Number(row.CostSum),
      costCount: Number(row.CostCount),
      judgeInputTokens: Number(row.JudgeInputTokens),
      judgeCacheReadTokens: Number(row.JudgeCacheReadTokens),
      firstRunAt: Number(row.FirstRunAt),
      lastRunAt: Number(row.LastRunAt),
      lastJudgedAt: Number(row.LastJudgedAt),
    }));
  }

  async findScoreSpread(
    input: OnlineEvaluationScoreQuery,
  ): Promise<OnlineEvaluationScoreSpread | null> {
    if (input.endMs <= input.startMs || input.bins < 1) return null;
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findScoreSpread",
    );
    const runs = await this.countedRuns({ query: input });
    const window = {
      monitorIds: [input.monitorId],
      conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
      ...batchSpanParams(input),
      start: clickHouseMomentOf(input.startMs),
      end: clickHouseMomentOf(input.endMs),
    };
    const [bounds] = await this.read<ClickHouseScoreBoundsRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: scoreBoundsSql(runs),
      params: window,
    });
    if (!bounds || Number(bounds.Scored) === 0 || bounds.Low === null || bounds.High === null) {
      return null;
    }
    const low = Number(bounds.Low);
    const high = Number(bounds.High);
    const bins = await this.read<ClickHouseScoreBinRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: scoreBinsSql(runs),
      params: { ...window, low, high, bins: input.bins },
    });
    const counts = Array.from({ length: input.bins }, () => 0);
    for (const bin of bins) {
      const index = Number(bin.Bin);
      if (index >= 0 && index < counts.length) counts[index] = Number(bin.Count);
    }
    return { min: low, max: high, counts };
  }

  async findBatchCounts(
    input: OnlineEvaluationBatchCountsQuery,
  ): Promise<(BatchWindowRunCounts | null)[]> {
    if (input.periodEndsMs.length === 0) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findBatchCounts",
    );
    const rows = await this.read<ClickHouseBatchCountsRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: batchCountsSql(
        await this.lateColumns({ tenantId: input.tenantId, columns: BATCH_LATE_COLUMNS }),
      ),
      params: {
        monitorId: input.monitorId,
        periodEndsMs: [...input.periodEndsMs],
        earliestRun: clickHouseMomentOf(Math.min(...input.periodEndsMs) - 1),
        capReasons: [...EVALUATION_SPEND_SKIP_REASONS],
        conversationEndsMs: [...(input.conversationEndsMs ?? [])],
      },
    });
    const byEnd = new Map(rows.map((row) => [Number(row.PeriodEndMs), row]));
    return input.periodEndsMs.map((periodEndMs) => {
      const row = byEnd.get(periodEndMs);
      if (!row) return null;
      return {
        judged: Number(row.Judged),
        capped: Number(row.Capped),
        skipped: Number(row.Skipped),
        failed: Number(row.Failed),
        passed: Number(row.PassedCount),
        withVerdict: Number(row.WithVerdict),
        scored: Number(row.Scored),
        scoreSum: Number(row.ScoreTotal),
      };
    });
  }

  async findBatchTraceIds(input: OnlineEvaluationBatchTracesQuery): Promise<string[]> {
    if (input.traceIds.length === 0) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findBatchTraceIds",
    );
    const rows = await this.read<{ TraceId: string }>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: batchTracesSql(
        await this.lateColumns({
          tenantId: input.tenantId,
          columns: BATCH_WINDOW_LATE_COLUMN,
        }),
      ),
      params: {
        monitorId: input.monitorId,
        traceIds: [...input.traceIds],
        periodEndMs: input.periodEndMs,
        earliestRun: clickHouseMomentOf(input.periodEndMs - 1),
      },
    });
    return rows.map((row) => row.TraceId);
  }

  async findBatchConversationIds(
    input: OnlineEvaluationBatchConversationsQuery,
  ): Promise<string[]> {
    if (input.conversationIds.length === 0) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findBatchConversationIds",
    );
    const { ConversationId, BatchPeriodEnd } = BATCH_LATE_COLUMNS;
    const rows = await this.read<{ Conversation: string }>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: batchConversationsSql(
        await this.lateColumns({
          tenantId: input.tenantId,
          columns: { ConversationId, BatchPeriodEnd },
        }),
      ),
      params: {
        monitorId: input.monitorId,
        conversationIds: [...input.conversationIds],
        periodEndMs: input.periodEndMs,
        earliestRun: clickHouseMomentOf(input.periodEndMs - 1),
      },
    });
    return rows.map((row) => row.Conversation);
  }

  async findBatchCappedTraceIds(input: OnlineEvaluationBatchCappedQuery): Promise<string[]> {
    if (input.items.length === 0) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findBatchCappedTraceIds",
    );
    const rows = await this.read<{ TraceId: string | null }>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: batchCappedTracesSql(
        await this.lateColumns({ tenantId: input.tenantId, columns: BATCH_LATE_COLUMNS }),
      ),
      params: {
        monitorId: input.monitorId,
        items: [...input.items],
        byConversation: input.byConversation,
        periodEndMs: input.periodEndMs,
        earliestRun: clickHouseMomentOf(input.periodEndMs - 1),
        capReasons: [...BATCH_RESENT_SKIP_REASONS],
      },
    });
    return rows.flatMap(({ TraceId }) => (TraceId ? [TraceId] : []));
  }

  async findTopicOutcomeOverlap(
    input: OnlineEvaluationTopicOutcomeQuery,
  ): Promise<OnlineEvaluationTopicOverlap[]> {
    const outcomeIds = input.candidateMonitorIds.filter((id) => id !== input.monitorId);
    if (outcomeIds.length === 0 || input.endMs <= input.startMs) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findTopicOutcomeOverlap",
    );
    const rows = await this.read<ClickHouseTopicOverlapRow>({
      tenantId: input.tenantId,
      monitorCount: outcomeIds.length + 1,
      query: topicOutcomeOverlapSql(
        await this.lateColumns({ tenantId: input.tenantId, columns: TOPIC_LATE_COLUMNS }),
      ),
      params: {
        ...this.topicWindowParams(input),
        evaluatorIds: [input.monitorId, ...outcomeIds],
        outcomeIds,
      },
    });
    return rows.map((row) => ({ monitorId: row.EvaluatorId, sharedItems: Number(row.Shared) }));
  }

  async findTopicCounts(input: OnlineEvaluationTopicCountsQuery): Promise<TopicItemCounts[]> {
    if (input.endMs <= input.startMs) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findTopicCounts",
    );
    const outcomeIds =
      input.outcomeMonitorId && input.outcomeMonitorId !== input.monitorId
        ? [input.outcomeMonitorId]
        : [];
    const rows = await this.read<ClickHouseTopicCountsRow>({
      tenantId: input.tenantId,
      monitorCount: outcomeIds.length + 1,
      query: topicCountsSql({
        late: await this.lateColumns({ tenantId: input.tenantId, columns: TOPIC_LATE_COLUMNS }),
        withOutcome: outcomeIds.length > 0,
      }),
      params: {
        ...this.topicWindowParams(input),
        evaluatorIds: [input.monitorId, ...outcomeIds],
        outcomeIds,
      },
    });
    return rows.map((row) => ({
      topic: row.Topic,
      items: Number(row.Items),
      conversations: Number(row.ConversationItems),
      judged: Number(row.Judged),
      passed: Number(row.PassedItems),
    }));
  }

  async findFailureReasons(input: OnlineEvaluationFailureReasonQuery): Promise<FailureReason[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findFailureReasons",
    );
    const rows = await this.read<ClickHouseFailureReasonRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: failureReasonsSql(
        await this.countedRuns({ query: input, columns: REASON_LATE_COLUMNS }),
      ),
      params: {
        monitorIds: [input.monitorId],
        conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
        ...batchSpanParams(input),
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
        limit: rawFailureReasonsLimitOf({ shown: input.limit }),
      },
    });
    return shownFailureReasons({
      stored: rows.map((row) => ({
        status: row.Status as FailureReason["status"],
        message: row.ReadText,
        count: Number(row.Count),
        ...skipCodeFieldOf({ status: row.Status, reason: row.StoredCode }),
      })),
      limit: input.limit,
    });
  }

  async findJudgedTraces(input: OnlineEvaluationJudgedTracesQuery): Promise<JudgedTrace[]> {
    if (input.traceIds.length === 0 || input.endMs <= input.startMs) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findJudgedTraces",
    );
    const rows = await this.read<ClickHouseJudgedTraceRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: judgedTracesSql(
        await this.lateColumns({ tenantId: input.tenantId, columns: JUDGED_LATE_COLUMNS }),
      ),
      params: {
        monitorId: input.monitorId,
        traceIds: [...input.traceIds],
        version: input.evaluatorVersion,
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
        unjudgedReasons: [...UNJUDGED_SKIP_REASONS],
      },
    });
    return rows.map((row) => ({
      traceId: row.TraceId,
      atVersion: Boolean(row.AtVersion),
      atOtherVersion: Boolean(row.AtOtherVersion),
    }));
  }

  async findLatestResults(input: OnlineEvaluationLatestResultQuery): Promise<StoredLatestResult[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findLatestResults",
    );
    const rows = await this.read<ClickHouseLatestResultRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: latestResultsSql(
        await this.countedRuns({ query: input, columns: REASON_LATE_COLUMNS }),
      ),
      params: {
        monitorIds: [input.monitorId],
        conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
        ...batchSpanParams(input),
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
        limit: input.limit,
        failedOnly: input.failedOnly ? 1 : 0,
      },
    });
    const texts = await this.latestResultTexts({
      input,
      evaluationIds: rows.map((row) => row.EvaluationId),
    });
    return rows.map((row) => ({
      evaluationId: row.EvaluationId,
      traceId: texts.get(row.EvaluationId)?.TraceId ?? "",
      conversationId: row.ConversationId || null,
      scheduledAt: Number(row.ScheduledAtMs),
      status: row.Status,
      passed: row.Passed === null ? null : Boolean(Number(row.Passed)),
      score: row.Score === null ? null : Number(row.Score),
      label: row.Label,
      text: texts.get(row.EvaluationId)?.Message ?? null,
      ...skipCodeFieldOf({ status: row.Status, reason: row.StoredCode }),
      ...failureCauseFieldOf({ status: row.Status, reason: row.StoredCode }),
    }));
  }

  async findReviewSample(input: OnlineEvaluationReviewSampleQuery): Promise<ReviewBatchItem[]> {
    if (input.endMs <= input.startMs || input.limit < 1) return [];
    EventUtils.validateTenantId(
      { tenantId: input.tenantId },
      "ClickHouseOnlineEvaluationResultsRepository.findReviewSample",
    );
    const rows = await this.read<ClickHouseReviewSampleRow>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: reviewSampleSql(await this.countedRuns({ query: input })),
      params: {
        monitorIds: [input.monitorId],
        conversationMonitorIds: input.byConversation ? [input.monitorId] : [],
        ...batchSpanParams(input),
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
        version: input.version ?? 0,
        seed: input.seed,
        limit: input.limit,
      },
    });
    const texts = await this.latestResultTexts({
      input,
      evaluationIds: rows.map((row) => row.EvaluationId),
    });
    return rows.flatMap((row) => {
      const traceId = texts.get(row.EvaluationId)?.TraceId;
      if (!traceId) return [];
      return [
        {
          evaluationId: row.EvaluationId,
          traceId,
          passed: row.Passed === null ? null : Boolean(Number(row.Passed)),
          score: row.Score === null ? null : Number(row.Score),
          label: row.Label,
        },
      ];
    });
  }

  private async latestResultTexts({
    input,
    evaluationIds,
  }: {
    input: OnlineEvaluationLatestResultQuery;
    evaluationIds: string[];
  }): Promise<Map<string, ClickHouseLatestResultText>> {
    if (evaluationIds.length === 0) return new Map();
    const rows = await this.read<ClickHouseLatestResultText>({
      tenantId: input.tenantId,
      monitorCount: 1,
      query: LATEST_RESULT_TEXTS_SQL,
      params: {
        monitorId: input.monitorId,
        evaluationIds,
        start: clickHouseMomentOf(input.startMs),
        end: clickHouseMomentOf(input.endMs),
      },
    });
    return new Map(rows.map((row) => [row.EvaluationId, row]));
  }

  private topicWindowParams(input: OnlineEvaluationTopicWindow): Record<string, unknown> {
    return {
      monitorId: input.monitorId,
      start: clickHouseMomentOf(input.startMs),
      end: clickHouseMomentOf(input.endMs),
      otherTopic: OTHER_TOPIC_LABEL,
    };
  }

  private async read<Row>({
    tenantId,
    monitorCount,
    query,
    params,
  }: {
    tenantId: string;
    monitorCount: number;
    query: string;
    params: Record<string, unknown>;
  }): Promise<Row[]> {
    const client = await this.options.resolveClient(tenantId);
    try {
      const result = await client.query({
        query,
        query_params: { tenantId, ...params },
        format: "JSONEachRow",
        clickhouse_settings: RESULTS_CLICKHOUSE_SETTINGS,
      });
      return await result.json<Row>();
    } catch (error) {
      logger.warn(
        {
          tenantId,
          monitorCount,
          error,
        },
        "Failed to load online evaluation results",
      );
      throw error;
    }
  }

  /** The runs a counted read is over, with the columns the tenant's target has. */
  private async countedRuns({
    query: { tenantId, batchItems },
    columns = LATE_COLUMNS,
  }: {
    query: CountedQuery;
    columns?: Readonly<Record<string, string>>;
  }): Promise<CountedRuns> {
    const countsBatches = batchItems !== undefined;
    const late = await this.lateColumns({
      tenantId,
      columns: { ...columns, ...(countsBatches ? BATCH_WINDOW_LATE_COLUMN : {}) },
    });
    return { late, countsBatches };
  }

  /** The late columns the tenant's own target answers, the missing ones as NULL. */
  private lateColumns({
    tenantId,
    columns = LATE_COLUMNS,
  }: {
    tenantId: string;
    columns?: Readonly<Record<string, string>>;
  }): Promise<string> {
    const { resolveQueryClient } = this.options;
    return lateColumnsOf({ resolveQueryClient, tenantId, table: TABLE_NAME, alias: RUNS, columns });
  }
}
