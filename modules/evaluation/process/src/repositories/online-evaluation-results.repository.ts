/**
 * The online evaluation results read model over `evaluation_runs`: each run at its latest
 * revision, online and backfill runs only, bucketed by when it was scheduled (ADR-245).
 */
import type { ReviewBatchItem } from "@langwatch/evaluation-contract";

import type { BatchConversationSpan } from "../rules/evaluation-batch-item.rules.ts";
import type { BatchWindowRunCounts } from "../rules/evaluation-batch.rules.ts";
import { DETERMINISTIC_LABELS } from "../rules/evaluation-deterministic.rules.ts";

export type OnlineEvaluationResultGranularity = "hour" | "day" | "week";

/** One monitor's runs in one bucket, and with `byVersion`, of one evaluator version. */
export type OnlineEvaluationResultBucket = {
  monitorId: string;
  /** The bucket's start in the query's time zone, epoch milliseconds. */
  start: number;
  /** The evaluator version; null when not split by version or the runs named none. */
  version: number | null;
  runs: number;
  errors: number;
  skipped: number;
  passed: number;
  passCount: number;
  /** Processed runs labelled Matched, the query engine's match (ADR-247). */
  matched: number;
  scoreSum: number;
  scoreCount: number;
  /** Results per label; empty for evaluators that only score or pass. */
  labelCounts: Record<string, number>;
  costUsd: number;
  /** Runs that recorded a cost; zero means the cost is unknown, not free. */
  costCount: number;
  /** The input tokens the runs' LLM judges sent, cached ones included (ADR-249). */
  judgeInputTokens: number;
  /** How many of those input tokens the prompt cache served. */
  judgeCacheReadTokens: number;
  firstRunAt: number;
  lastRunAt: number;
  /** When the newest result was written; the other two times are of the runs' traces. */
  lastJudgedAt: number;
};

/**
 * Set when a read holds batch runs: of each item (a trace, or in these windows a conversation) only
 * the latest run in its window counts, and every run's cost does (ADR-261 §11).
 */
export type OnlineEvaluationBatchItems = Readonly<{
  conversationSpans: readonly BatchConversationSpan[];
}>;

export type OnlineEvaluationResultBucketQuery = {
  tenantId: string;
  monitorIds: readonly string[];
  startMs: number;
  endMs: number;
  granularity: OnlineEvaluationResultGranularity;
  timeZone: string;
  byVersion: boolean;
  /** Conversation-level evaluations: only the latest run of each conversation counts (ADR-260). */
  conversationMonitorIds?: readonly string[];
  /** See {@link OnlineEvaluationBatchItems}; left out when no batch window ended in the range. */
  batchItems?: OnlineEvaluationBatchItems;
};

/** The label a deterministic run that matched records (ADR-247); `matched` counts it. */
export const MATCHED_RESULT_LABEL = DETERMINISTIC_LABELS.matched;

export type OnlineEvaluationScoreQuery = {
  tenantId: string;
  monitorId: string;
  startMs: number;
  endMs: number;
  bins: number;
  /** Set when the evaluation is conversation level: only each conversation's latest run counts. */
  byConversation?: boolean;
  /** See {@link OnlineEvaluationBatchItems}; left out when no batch window ended in the range. */
  batchItems?: OnlineEvaluationBatchItems;
};

/** Equal-width bins between the lowest and highest score; all in the first when they match. */
export type OnlineEvaluationScoreSpread = { min: number; max: number; counts: number[] };

export abstract class OnlineEvaluationResultsRepository {
  /** Every bucket that has runs, in one statement for every monitor named. */
  abstract findBuckets(
    input: OnlineEvaluationResultBucketQuery,
  ): Promise<OnlineEvaluationResultBucket[]>;
  /** The processed runs' scores in `bins` bins; null when none scored. */
  abstract findScoreSpread(
    input: OnlineEvaluationScoreQuery,
  ): Promise<OnlineEvaluationScoreSpread | null>;
  /**
   * Each listed window's counts over the runs that recorded it, in their order: each trace once,
   * as its latest run's outcome; null where no run recorded the window (ADR-261 §7).
   */
  abstract findBatchCounts(
    input: OnlineEvaluationBatchCountsQuery,
  ): Promise<(BatchWindowRunCounts | null)[]>;
  /** Which of the listed traces have a run of the evaluation in the window that ends then. */
  abstract findBatchTraceIds(input: OnlineEvaluationBatchTracesQuery): Promise<string[]>;
  /** Which of the listed conversations have a run of the evaluation in that window. */
  abstract findBatchConversationIds(
    input: OnlineEvaluationBatchConversationsQuery,
  ): Promise<string[]>;
  /**
   * The latest trace of each listed item (`batchItemKeyOf`) whose latest run in the window was
   * skipped on a spent cap or budget.
   */
  abstract findBatchCappedTraceIds(input: OnlineEvaluationBatchCappedQuery): Promise<string[]>;
  /** How many of the topics' items each named evaluation has a verdict on; none-sharing omitted. */
  abstract findTopicOutcomeOverlap(
    input: OnlineEvaluationTopicOutcomeQuery,
  ): Promise<OnlineEvaluationTopicOverlap[]>;
  /** Each topic's items at their latest topic, and with an outcome, its verdicts on them. */
  abstract findTopicCounts(input: OnlineEvaluationTopicCountsQuery): Promise<TopicItemCounts[]>;
  /**
   * The counted results that errored, by their error text, and that were skipped, by their skip
   * details: up to `limit` texts of each kind, most frequent first, cut to the shown length.
   */
  abstract findFailureReasons(input: OnlineEvaluationFailureReasonQuery): Promise<FailureReason[]>;
  /**
   * Which of the named traces hold a good result, each run at its latest revision: processed, or
   * the evaluator's own skip. A skip by what kept it from running is none (ADR-277).
   */
  abstract findJudgedTraces(input: OnlineEvaluationJudgedTracesQuery): Promise<JudgedTrace[]>;
  /** Up to `limit` counted results, newest first, each with its stored text whole, unredacted. */
  abstract findLatestResults(
    input: OnlineEvaluationLatestResultQuery,
  ): Promise<StoredLatestResult[]>;
  /** Up to `limit` answered results of one evaluator version, picked by `seed`, with traces. */
  abstract findReviewSample(input: OnlineEvaluationReviewSampleQuery): Promise<ReviewBatchItem[]>;
}

export type OnlineEvaluationReviewSampleQuery = OnlineEvaluationLatestResultQuery & {
  /** The version that judged them; null samples the results that name none. */
  version: number | null;
  seed: string;
};

export type OnlineEvaluationJudgedTracesQuery = {
  tenantId: string;
  monitorId: string;
  traceIds: readonly string[];
  /** The version that would judge them now; null for an evaluation that names none. */
  evaluatorVersion: number | null;
  startMs: number;
  endMs: number;
};

/** A trace with a good result: at the version asked for, at another one, or both. */
export type JudgedTrace = { traceId: string; atVersion: boolean; atOtherVersion: boolean };

export type OnlineEvaluationLatestResultQuery = {
  tenantId: string;
  monitorId: string;
  startMs: number;
  endMs: number;
  limit: number;
  /** Only counted results that answered fail or ended with an error. */
  failedOnly?: boolean;
  /** Set when the evaluation is conversation level: only each conversation's latest run counts. */
  byConversation?: boolean;
  /** See {@link OnlineEvaluationBatchItems}; left out when no batch window ended in the range. */
  batchItems?: OnlineEvaluationBatchItems;
};

/** A processed, errored or skipped result; `text` is its details, or its error text on an error. */
export type StoredLatestResult = {
  evaluationId: string;
  traceId: string;
  conversationId: string | null;
  scheduledAt: number;
  status: "processed" | "error" | "skipped";
  passed: boolean | null;
  score: number | null;
  label: string | null;
  text: string | null;
  /** The code a skip was stored with, when it has one. */
  skipCode?: string;
  /** The cause an error was stored with, when it has one. */
  failureCause?: string;
};

export type OnlineEvaluationFailureReasonQuery = {
  tenantId: string;
  monitorId: string;
  startMs: number;
  endMs: number;
  /** How many texts of each kind to read. */
  limit: number;
  /** Set when the evaluation is conversation level: only each conversation's latest run counts. */
  byConversation?: boolean;
  /** See {@link OnlineEvaluationBatchItems}; left out when no batch window ended in the range. */
  batchItems?: OnlineEvaluationBatchItems;
};

export type FailureReason = {
  status: "error" | "skipped";
  message: string;
  count: number;
  /** The code a skip was stored with, when it has one. */
  skipCode?: string;
};

/**
 * The window of one topic clustering evaluation. Items are keyed by their conversation, or their
 * trace when they have none, and a skipped result never counts (ADR-262 §10).
 */
export type OnlineEvaluationTopicWindow = {
  tenantId: string;
  monitorId: string;
  startMs: number;
  endMs: number;
};

export type OnlineEvaluationTopicOutcomeQuery = OnlineEvaluationTopicWindow & {
  candidateMonitorIds: readonly string[];
};

export type OnlineEvaluationTopicOverlap = { monitorId: string; sharedItems: number };

export type OnlineEvaluationTopicCountsQuery = OnlineEvaluationTopicWindow & {
  outcomeMonitorId: string | null;
};

/** One topic's items, and of them, how many the outcome judged and how many it passed. */
export type TopicItemCounts = {
  topic: string;
  items: number;
  conversations: number;
  judged: number;
  passed: number;
};

export type OnlineEvaluationBatchTracesQuery = {
  tenantId: string;
  monitorId: string;
  periodEndMs: number;
  traceIds: readonly string[];
};

export type OnlineEvaluationBatchConversationsQuery = {
  tenantId: string;
  monitorId: string;
  periodEndMs: number;
  conversationIds: readonly string[];
};

export type OnlineEvaluationBatchCappedQuery = {
  tenantId: string;
  monitorId: string;
  periodEndMs: number;
  /** Whether the window counts a conversation once, else each trace once. */
  byConversation: boolean;
  items: readonly string[];
};

export type OnlineEvaluationBatchCountsQuery = {
  tenantId: string;
  monitorId: string;
  periodEndsMs: readonly number[];
  /** The listed windows that count a conversation once; the others count each trace once. */
  conversationEndsMs?: readonly number[];
};
