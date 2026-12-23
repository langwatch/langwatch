/**
 * The online evaluations list (S1) and an evaluation's Results tab (S4): runs, result and cost
 * from the runs an online evaluation recorded, while the editor flag is on for the project.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
import {
  OnlineEvaluationsEditorNotEnabledError,
  type OnlineEvaluationLatestResults,
  type OnlineEvaluationLatestResultsInput,
  type OnlineEvaluationResults,
  type OnlineEvaluationResultsInput,
  type OnlineEvaluationSummaries,
  type OnlineEvaluationSummariesInput,
  type OnlineEvaluationTopics,
  type OnlineEvaluationTopicsInput,
} from "@langwatch/evaluation-contract";
import {
  type MonitorApi,
  MonitorNotFoundError,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";
import { canReadCapturedContent, type TraceApi } from "@langwatch/trace-contract";

import type {
  FailureReason,
  OnlineEvaluationResultBucket,
  OnlineEvaluationResultsRepository,
} from "../../../repositories/online-evaluation-results.repository.ts";
import { countsLatestPerConversation } from "../../../rules/evaluation-conversation.rules.ts";
import {
  activeDays,
  bucketStartsIn,
  FAILURE_REASONS_SHOWN,
  failureReasonTextOf,
  granularityFor,
  judgesArrivingTraces,
  metricOf,
  pointsOver,
  RESULTS_LABELS_SHOWN,
  resultTimeZone,
  SCORE_HISTOGRAM_BINS,
  scoreHistogramOf,
  SUMMARY_LABELS_SHOWN,
  summaryWindow,
  promptCacheShareFieldOf,
  sumCounts,
  totalsOf,
  withoutCostResults,
  withoutCostSummaries,
} from "../../../rules/online-evaluation-results.rules.ts";
import {
  pickTopicOutcome,
  topicOutcomesOf,
  topicsOf,
} from "../../../rules/online-evaluation-topics.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

type OnlineEvaluationResultsDeps = Readonly<{
  repository: OnlineEvaluationResultsRepository;
  monitors: Pick<MonitorApi, "list" | "getById">;
  /** What the caller may see of cost and content, and the traces that arrived too late. */
  traces: Pick<TraceApi, "resolveViewerProtections" | "findTraceHeadlines" | "countLateTraces">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => Instant;
  skipReasonsTimeoutMs?: number;
  lateTracesTimeoutMs?: number;
}>;

type ListedMonitor = Awaited<ReturnType<MonitorApi["list"]>>[number];

/** The list waits this long in all for skip reasons, then answers with those it has. */
const SKIP_REASONS_TIMEOUT_MS = 1_500;
const SKIP_REASON_READS_AT_ONCE = 4;
/** A results page waits this long for the late traces, then answers without them. */
const LATE_TRACES_TIMEOUT_MS = 1_500;

const logger = createLogger("langwatch:evaluation:online-evaluation-results");

export class OnlineEvaluationResultsService {
  static create(deps: OnlineEvaluationResultsDeps): OnlineEvaluationResultsService {
    return new OnlineEvaluationResultsService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationResultsDeps) {}

  /** Every monitor's last seven days from one read, in the project's monitor order. */
  async listSummaries(
    input: OnlineEvaluationSummariesInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationSummaries> {
    const { projectId, timeZone: askedZone } = input;
    await this.assertEditorOn(projectId);
    const [summaries, protections] = await Promise.all([
      this.readSummaries({ projectId, askedZone }),
      this.protectionsOf({ projectId, by }),
    ]);
    const shown = canReadCapturedContent(protections) ? summaries : withoutSkipReasons(summaries);
    return protections.canSeeCosts === true ? shown : withoutCostSummaries(shown);
  }

  private async readSummaries({
    projectId,
    askedZone,
  }: {
    projectId: string;
    askedZone: string | undefined;
  }): Promise<OnlineEvaluationSummaries> {
    const timeZone = resultTimeZone(askedZone);
    const nowMs = this.nowMs();
    const window = summaryWindow({ nowMs, timeZone });
    const monitors = await this.deps.monitors.list({ projectId });
    const buckets =
      monitors.length === 0
        ? []
        : await this.deps.repository.findBuckets({
            tenantId: projectId,
            monitorIds: monitors.map((monitor) => monitor.id),
            startMs: window.start,
            endMs: window.end,
            granularity: "day",
            timeZone,
            byVersion: false,
            conversationMonitorIds: monitors
              .filter((monitor) => countsLatestPerConversation(monitor))
              .map((monitor) => monitor.id),
          });
    const days = bucketStartsIn({
      startMs: window.start,
      endMs: window.end,
      granularity: "day",
      timeZone,
    });
    const byMonitor = groupBy({ buckets, keyOf: (bucket) => bucket.monitorId });
    const evaluations = monitors.map((monitor) => {
      const monitorBuckets = byMonitor.get(monitor.id) ?? [];
      const counts = sumCounts(monitorBuckets);
      const totals = totalsOf({ counts, labelsShown: SUMMARY_LABELS_SHOWN });
      const over = activeDays({
        startMs: window.start,
        endMs: window.end,
        createdAtMs: monitor.createdAt.getTime(),
      });
      const cappedUntil = monitor.cappedUntil?.getTime() ?? null;
      return {
        monitorId: monitor.id,
        metric: metricOf(totals),
        totals,
        days: pointsOver({
          starts: days,
          buckets: monitorBuckets,
          labelsShown: SUMMARY_LABELS_SHOWN,
        }),
        runsPerDay: totals.runs / over,
        costPerDayUsd: totals.costUsd === null ? null : totals.costUsd / over,
        ...promptCacheShareFieldOf(counts),
        cappedUntil: cappedUntil !== null && cappedUntil > nowMs ? cappedUntil : null,
        lastRunAt: Number.isFinite(counts.lastRunAt) ? counts.lastRunAt : null,
      };
    });
    const skippedAll = monitors.filter((_monitor, index) => {
      const totals = evaluations[index]?.totals;
      return totals && totals.runs === 0 && totals.errors === 0 && totals.skipped > 0;
    });
    const judgedNothing = monitors.filter((_monitor, index) => {
      const totals = evaluations[index]?.totals;
      return totals && totals.runs + totals.errors === 0;
    });
    const [reasons, lateTraces] = await Promise.all([
      this.topSkipReasonsOf({ projectId, window, monitors: skippedAll }),
      this.countLateTraces({
        projectId,
        monitors: judgedNothing,
        startMs: window.start,
        endMs: nowMs,
      }),
    ]);
    return {
      window: { ...window, timeZone },
      evaluations: evaluations.map((summary) => ({
        ...summary,
        topSkipReason: reasons.get(summary.monitorId)?.message ?? null,
        topSkipCode: reasons.get(summary.monitorId)?.skipCode ?? null,
        ...lateTracesFieldOf(lateTraces.get(summary.monitorId)),
      })),
    };
  }

  /**
   * Why each evaluation that judged nothing skipped its runs, by monitor id. A few reads at a
   * time under one deadline, so a slow read costs its reason and never the list.
   */
  private async topSkipReasonsOf({
    projectId,
    window,
    monitors,
  }: {
    projectId: string;
    window: { start: number; end: number };
    monitors: readonly ListedMonitor[];
  }): Promise<ReadonlyMap<string, FailureReason>> {
    const reasons = new Map<string, FailureReason>();
    if (monitors.length === 0) return reasons;
    const waiting = [...monitors];
    let isOver = false;
    const readWaiting = async (): Promise<void> => {
      const monitor = isOver ? undefined : waiting.shift();
      if (!monitor) return;
      const reason = await this.topSkipReasonOf({ projectId, window, monitor });
      if (reason !== null) reasons.set(monitor.id, reason);
      await readWaiting();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        isOver = true;
        logger.warn({ projectId }, "the skip reasons were not all read in time");
        resolve();
      }, this.deps.skipReasonsTimeoutMs ?? SKIP_REASONS_TIMEOUT_MS);
    });
    const reads = Promise.all(Array.from({ length: SKIP_REASON_READS_AT_ONCE }, readWaiting));
    await Promise.race([reads, deadline]);
    clearTimeout(timer);
    return reasons;
  }

  private async topSkipReasonOf({
    projectId,
    window,
    monitor,
  }: {
    projectId: string;
    window: { start: number; end: number };
    monitor: ListedMonitor;
  }): Promise<FailureReason | null> {
    const reasons = await this.deps.repository
      .findFailureReasons({
        tenantId: projectId,
        startMs: window.start,
        endMs: window.end,
        monitorId: monitor.id,
        limit: 1,
        byConversation: countsLatestPerConversation(monitor),
      })
      .catch((error: unknown) => {
        logger.warn({ error, monitorId: monitor.id }, "could not read the skip reason");
        return [];
      });
    return reasons.find((reason) => reason.status === "skipped") ?? null;
  }

  /**
   * One monitor over the window, its chart split by version and its score spread. The failure
   * reasons quote stored text, so only a caller who may read captured content gets them.
   */
  async getResults(
    input: OnlineEvaluationResultsInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationResults> {
    await this.assertEditorOn(input.projectId);
    const [{ failureReasons, ...results }, protections] = await Promise.all([
      this.readResults(input),
      this.protectionsOf({ projectId: input.projectId, by }),
    ]);
    return {
      ...(protections.canSeeCosts === true ? results : withoutCostResults(results)),
      ...(failureReasons && canReadCapturedContent(protections) ? { failureReasons } : {}),
    };
  }

  private async readResults(input: OnlineEvaluationResultsInput): Promise<OnlineEvaluationResults> {
    const monitor = await this.deps.monitors.getById({
      projectId: input.projectId,
      id: input.monitorId,
    });
    const timeZone = resultTimeZone(input.timeZone);
    const window = { startMs: input.start, endMs: input.end };
    const granularity = granularityFor(window);
    const query = { tenantId: input.projectId, ...window };
    const [buckets, spread, failureReasons, lateTraces] = await Promise.all([
      this.deps.repository.findBuckets({
        ...query,
        monitorIds: [monitor.id],
        granularity,
        timeZone,
        byVersion: true,
        ...(countsLatestPerConversation(monitor) ? { conversationMonitorIds: [monitor.id] } : {}),
      }),
      this.deps.repository.findScoreSpread({
        ...query,
        monitorId: monitor.id,
        bins: SCORE_HISTOGRAM_BINS,
        byConversation: countsLatestPerConversation(monitor),
      }),
      // The reasons are optional on the wire: a failed read leaves them out, not the whole tab.
      this.deps.repository
        .findFailureReasons({
          ...query,
          monitorId: monitor.id,
          limit: FAILURE_REASONS_SHOWN,
          byConversation: countsLatestPerConversation(monitor),
        })
        .catch((error: unknown) => {
          logger.warn({ error, monitorId: monitor.id }, "could not read the failure reasons");
          return undefined;
        }),
      this.countLateTraces({ projectId: input.projectId, monitors: [monitor], ...window }),
    ]);
    const starts = bucketStartsIn({ ...window, granularity, timeZone });
    const totals = totalsOf({ counts: sumCounts(buckets), labelsShown: RESULTS_LABELS_SHOWN });
    const versions = [...groupBy({ buckets, keyOf: (bucket) => bucket.version }).entries()]
      .map(([version, versionBuckets]) => {
        const counts = sumCounts(versionBuckets);
        return {
          version,
          firstRunAt: counts.firstRunAt,
          lastRunAt: counts.lastRunAt,
          totals: totalsOf({ counts, labelsShown: RESULTS_LABELS_SHOWN }),
          series: pointsOver({
            starts: starts.filter((start) =>
              versionBuckets.some((bucket) => bucket.start === start),
            ),
            buckets: versionBuckets,
            labelsShown: RESULTS_LABELS_SHOWN,
          }),
        };
      })
      .toSorted((left, right) => left.firstRunAt - right.firstRunAt);

    return {
      monitorId: monitor.id,
      window: { start: input.start, end: input.end, timeZone, granularity },
      metric: metricOf(totals),
      totals,
      series: pointsOver({ starts, buckets, labelsShown: RESULTS_LABELS_SHOWN }),
      versions,
      scoreHistogram: scoreHistogramOf(spread),
      ...(failureReasons ? { failureReasons } : {}),
      ...lateTracesFieldOf(lateTraces.get(monitor.id)),
    };
  }

  /**
   * Per evaluation that judges arriving traces, how many arrived too late since it was created.
   * The count is optional on the wire: a failed or slow read leaves it out, not the whole page.
   */
  private async countLateTraces({
    projectId,
    monitors,
    startMs,
    endMs,
  }: {
    projectId: string;
    monitors: readonly MonitorWithEvaluator[];
    startMs: number;
    endMs: number;
  }): Promise<Map<string, number>> {
    const asked = monitors
      .filter((monitor) => judgesArrivingTraces(monitor))
      .map((monitor) => ({
        monitorId: monitor.id,
        since: Math.max(startMs, monitor.createdAt.getTime()),
      }))
      .filter(({ since }) => since < endMs);
    if (asked.length === 0) return new Map();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("the late traces were not counted in time")),
        this.deps.lateTracesTimeoutMs ?? LATE_TRACES_TIMEOUT_MS,
      );
    });
    try {
      const counts = await Promise.race([
        this.deps.traces.countLateTraces({
          projectId,
          since: asked.map(({ since }) => since),
          until: endMs,
        }),
        deadline,
      ]);
      return new Map(asked.map(({ monitorId }, index) => [monitorId, counts[index] ?? 0]));
    } catch (error) {
      logger.warn({ error, projectId }, "could not count the traces that arrived too late");
      return new Map();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One monitor's newest counted results. Details and error text quote what was judged, so only a
   * caller who may read captured content gets them, redacted and cut as a failure reason.
   */
  async listLatestResults(
    input: OnlineEvaluationLatestResultsInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationLatestResults> {
    await this.assertEditorOn(input.projectId);
    const monitor = await this.deps.monitors.getById({
      projectId: input.projectId,
      id: input.monitorId,
    });
    const stored = await this.deps.repository.findLatestResults({
      tenantId: input.projectId,
      monitorId: monitor.id,
      startMs: input.start,
      endMs: input.end,
      limit: input.limit,
      byConversation: countsLatestPerConversation(monitor),
    });
    const traceIds = [...new Set(stored.map((result) => result.traceId).filter(Boolean))];
    const [protections, found] = await Promise.all([
      this.protectionsOf({ projectId: input.projectId, by }),
      traceIds.length === 0
        ? []
        : this.deps.traces.findTraceHeadlines({ projectId: input.projectId, traceIds }),
    ]);
    const headlines = new Map(found.map((headline) => [headline.traceId, headline]));
    const showsText = canReadCapturedContent(protections);
    return {
      results: stored.map(({ scheduledAt, text, skipCode, ...result }) => ({
        ...result,
        traceName: headlines.get(result.traceId)?.name ?? null,
        durationMs: headlines.get(result.traceId)?.durationMs ?? null,
        occurredAt: scheduledAt,
        details: showsText && text !== null ? failureReasonTextOf(text) || null : null,
        ...(showsText && skipCode ? { skipCode } : {}),
      })),
    };
  }

  /**
   * A topic clustering evaluation's topics over the window, each item once at its latest topic,
   * with the share the outcome evaluation passed (ADR-262 §10).
   */
  async listTopics(input: OnlineEvaluationTopicsInput): Promise<OnlineEvaluationTopics> {
    await this.assertEditorOn(input.projectId);
    const monitors = await this.deps.monitors.list({ projectId: input.projectId });
    if (!monitors.some((monitor) => monitor.id === input.monitorId)) {
      throw new MonitorNotFoundError(input.monitorId);
    }
    const others = monitors.filter((monitor) => monitor.id !== input.monitorId);
    const window = {
      tenantId: input.projectId,
      monitorId: input.monitorId,
      startMs: input.start,
      endMs: input.end,
    };
    const overlaps = await this.deps.repository.findTopicOutcomeOverlap({
      ...window,
      candidateMonitorIds: others.map((monitor) => monitor.id),
    });
    const outcomes = topicOutcomesOf({
      overlaps,
      names: new Map(others.map((monitor) => [monitor.id, monitor.name])),
    });
    const outcome = pickTopicOutcome({ outcomes, picked: input.outcomeMonitorId });
    const counts = await this.deps.repository.findTopicCounts({
      ...window,
      outcomeMonitorId: outcome?.monitorId ?? null,
    });
    return { monitorId: input.monitorId, ...topicsOf(counts), outcome, outcomes };
  }

  private protectionsOf({ projectId, by }: { projectId: string; by: Readonly<{ id: string }> }) {
    return this.deps.traces.resolveViewerProtections({ projectId, userId: by.id });
  }

  private async canSeeCosts(caller: {
    projectId: string;
    by: Readonly<{ id: string }>;
  }): Promise<boolean> {
    return (await this.protectionsOf(caller)).canSeeCosts === true;
  }

  private async assertEditorOn(projectId: string): Promise<void> {
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
  }

  private nowMs(): number {
    return (this.deps.now?.() ?? nowInstant()).epochMilliseconds;
  }
}

function lateTracesFieldOf(lateTraces: number | undefined): { lateTraces?: number } {
  return lateTraces === undefined ? {} : { lateTraces };
}

/** A skip reason is stored text that can quote a trace, as a failure reason can. */
function withoutSkipReasons(summaries: OnlineEvaluationSummaries): OnlineEvaluationSummaries {
  return {
    ...summaries,
    evaluations: summaries.evaluations.map((summary) => ({
      ...summary,
      topSkipReason: null,
      topSkipCode: null,
    })),
  };
}

function groupBy<Key>({
  buckets,
  keyOf,
}: {
  buckets: readonly OnlineEvaluationResultBucket[];
  keyOf: (bucket: OnlineEvaluationResultBucket) => Key;
}): Map<Key, OnlineEvaluationResultBucket[]> {
  const groups = new Map<Key, OnlineEvaluationResultBucket[]>();
  for (const bucket of buckets) {
    const key = keyOf(bucket);
    groups.set(key, [...(groups.get(key) ?? []), bucket]);
  }
  return groups;
}
