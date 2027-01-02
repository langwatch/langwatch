/**
 * The online evaluations list (S1) and an evaluation's Results tab (S4): runs, result and cost
 * from the runs an online evaluation recorded, while the editor flag is on for the project.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
import {
  OnlineEvaluationsEditorNotEnabledError,
  type OnlineEvaluationLatestResults,
  type OnlineEvaluationLatestResultsInput,
  type OnlineEvaluationReader,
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
import { canReadEvaluationContent, type TraceApi } from "@langwatch/trace-contract";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import type {
  FailureReason,
  OnlineEvaluationResultBucket,
  OnlineEvaluationResultsRepository,
} from "../../../repositories/online-evaluation-results.repository.ts";
import { batchItemsFieldOf } from "../../../rules/evaluation-batch-item.rules.ts";
import { countsLatestPerConversation } from "../../../rules/evaluation-conversation.rules.ts";
import {
  activeDays,
  bucketStartsIn,
  FAILURE_REASONS_SHOWN,
  failureReasonTextOf,
  granularityFor,
  groupBuckets,
  hiddenFieldsOf,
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
  versionsOf,
  withoutCostResults,
  withoutCostSummaries,
} from "../../../rules/online-evaluation-results.rules.ts";
import {
  pickTopicOutcome,
  topicOutcomesOf,
  topicsOf,
} from "../../../rules/online-evaluation-topics.rules.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationRetiredEvaluatorService } from "../../execution/services/evaluation-retired-evaluator.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";
import { OnlineEvaluationLateTracesService } from "./online-evaluation-late-traces.service.ts";
import {
  type OpenStop,
  OnlineEvaluationOpenStopsService,
} from "./online-evaluation-open-stops.service.ts";
import {
  type BatchItemsField,
  OnlineEvaluationSkipReasonsService,
} from "./online-evaluation-skip-reasons.service.ts";

type OnlineEvaluationResultsDeps = Readonly<{
  repository: OnlineEvaluationResultsRepository;
  /** Which batch windows count conversations, so an item judged again there counts once. */
  windows: Pick<EvaluationBatchWindowRepository, "findUnits">;
  monitors: Pick<MonitorApi, "list" | "getById">;
  /** What the reader, a member or a key, may see of cost and content. */
  readers: Pick<OnlineEvaluationReaderService, "protectionsOf">;
  traces: Pick<TraceApi, "findTraceHeadlines" | "countLateTraces">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  /** Whether a stopped evaluation's budgets have room again. */
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
  retiredJudges: Pick<EvaluationRetiredEvaluatorService, "askedModelOf" | "judgesOf">;
  now?: () => Instant;
  skipReasonsTimeoutMs?: number;
  lateTracesTimeoutMs?: number;
  stopsTimeoutMs?: number;
}>;

const logger = createLogger("langwatch:evaluation:online-evaluation-results");

export class OnlineEvaluationResultsService {
  static create(deps: OnlineEvaluationResultsDeps): OnlineEvaluationResultsService {
    return new OnlineEvaluationResultsService(deps);
  }

  private readonly lateTraces: OnlineEvaluationLateTracesService;
  private readonly skipReasons: OnlineEvaluationSkipReasonsService;
  private readonly openStops: OnlineEvaluationOpenStopsService;

  private constructor(private readonly deps: OnlineEvaluationResultsDeps) {
    this.lateTraces = OnlineEvaluationLateTracesService.create({
      traces: deps.traces,
      timeoutMs: deps.lateTracesTimeoutMs,
    });
    this.openStops = OnlineEvaluationOpenStopsService.create({
      budgets: deps.budgets,
      settingsRecovery: deps.settingsRecovery,
      retiredJudges: deps.retiredJudges,
      timeoutMs: deps.stopsTimeoutMs,
    });
    this.skipReasons = OnlineEvaluationSkipReasonsService.create({
      repository: deps.repository,
      timeoutMs: deps.skipReasonsTimeoutMs,
    });
  }

  /** Every monitor's last seven days from one read, in the project's monitor order. */
  async listSummaries(
    input: OnlineEvaluationSummariesInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationSummaries> {
    const { projectId, timeZone: askedZone } = input;
    await this.assertEditorOn(projectId);
    const [summaries, protections] = await Promise.all([
      this.readSummaries({ projectId, askedZone }),
      this.deps.readers.protectionsOf({ projectId, by }),
    ]);
    const shown = canReadEvaluationContent(protections) ? summaries : withoutSkipReasons(summaries);
    const priced = protections.canSeeCosts === true ? shown : withoutCostSummaries(shown);
    return { ...priced, ...hiddenFieldsOf(protections) };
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
    const range = { startMs: window.start, endMs: window.end };
    const monitorIds = monitors.map(({ id }) => id);
    const askStops = this.openStops.findByMonitor({ projectId, monitors, nowMs });
    const batchItems = await this.batchItemsOf({ projectId, monitorIds, ...range });
    const buckets = await this.dailyBucketsOf({
      projectId,
      monitors,
      timeZone,
      ...range,
      batchItems,
    });
    const stops = await askStops;
    const days = bucketStartsIn({
      startMs: window.start,
      endMs: window.end,
      granularity: "day",
      timeZone,
    });
    const byMonitor = groupBuckets({ buckets, keyOf: (bucket) => bucket.monitorId });

    const evaluations = monitors.map((monitor) => {
      const monitorBuckets = byMonitor.get(monitor.id) ?? [];
      const counts = sumCounts(monitorBuckets);
      const totals = totalsOf({ counts, labelsShown: SUMMARY_LABELS_SHOWN });
      const over = activeDays({
        startMs: window.start,
        endMs: window.end,
        // A backfill judges days before the evaluation existed, so those days count too.
        createdAtMs: Math.min(monitor.createdAt.getTime(), counts.firstRunAt),
      });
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
        ...stopFieldsOf({ monitor, stops, nowMs }),
        lastRunAt: Number.isFinite(counts.lastJudgedAt) ? counts.lastJudgedAt : null,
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
      this.skipReasons.findTop({ projectId, window, batchItems, monitors: skippedAll }),
      this.lateTraces.countByMonitor({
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
        ...topSkipFieldsOf(reasons.get(summary.monitorId)),
        ...lateTracesFieldOf(lateTraces.get(summary.monitorId)),
      })),
    };
  }

  /** Every listed monitor's runs per day, from one read. */
  private async dailyBucketsOf({
    projectId,
    monitors,
    batchItems,
    ...range
  }: {
    projectId: string;
    monitors: Awaited<ReturnType<MonitorApi["list"]>>;
    batchItems: BatchItemsField;
    startMs: number;
    endMs: number;
    timeZone: string;
  }): Promise<OnlineEvaluationResultBucket[]> {
    if (monitors.length === 0) return [];
    return this.deps.repository.findBuckets({
      tenantId: projectId,
      ...range,
      ...batchItems,
      monitorIds: monitors.map(({ id }) => id),
      granularity: "day",
      byVersion: false,
      conversationMonitorIds: monitors.filter(countsLatestPerConversation).map(({ id }) => id),
    });
  }

  /**
   * One monitor over the window, its chart split by version and its score spread. The failure
   * reasons quote stored text, so only a caller who may read captured content and tool calls gets
   * them.
   */
  async getResults(
    input: OnlineEvaluationResultsInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationResults> {
    await this.assertEditorOn(input.projectId);
    const protections = await this.deps.readers.protectionsOf({ projectId: input.projectId, by });
    const results = await this.readResults({
      input,
      // Evaluator text can quote the conversation or a tool call.
      canReadReasons: canReadEvaluationContent(protections),
    });
    const priced = protections.canSeeCosts === true ? results : withoutCostResults(results);
    return { ...priced, ...hiddenFieldsOf(protections) };
  }

  private async readResults({
    input,
    canReadReasons,
  }: {
    input: OnlineEvaluationResultsInput;
    canReadReasons: boolean;
  }): Promise<OnlineEvaluationResults> {
    const monitor = await this.deps.monitors.getById({
      projectId: input.projectId,
      id: input.monitorId,
    });
    const timeZone = resultTimeZone(input.timeZone);
    const window = { startMs: input.start, endMs: input.end };
    const granularity = granularityFor(window);
    const batchItems = await this.batchItemsOf({
      projectId: input.projectId,
      monitorIds: [monitor.id],
      ...window,
    });
    const query = { tenantId: input.projectId, ...window, ...batchItems };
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
      canReadReasons
        ? this.deps.repository
            .findFailureReasons({
              ...query,
              monitorId: monitor.id,
              limit: FAILURE_REASONS_SHOWN,
              byConversation: countsLatestPerConversation(monitor),
            })
            .catch((error: unknown) => {
              logger.warn({ error, monitorId: monitor.id }, "could not read the failure reasons");
              return undefined;
            })
        : undefined,
      this.lateTraces.countByMonitor({
        projectId: input.projectId,
        monitors: [monitor],
        ...window,
      }),
    ]);
    const starts = bucketStartsIn({ ...window, granularity, timeZone });
    const totals = totalsOf({ counts: sumCounts(buckets), labelsShown: RESULTS_LABELS_SHOWN });
    return {
      monitorId: monitor.id,
      window: { start: input.start, end: input.end, timeZone, granularity },
      metric: metricOf(totals),
      totals,
      series: pointsOver({ starts, buckets, labelsShown: RESULTS_LABELS_SHOWN }),
      versions: versionsOf({ buckets, starts }),
      scoreHistogram: scoreHistogramOf(spread),
      ...(failureReasons ? { failureReasons } : {}),
      ...lateTracesFieldOf(lateTraces.get(monitor.id)),
    };
  }

  /**
   * One monitor's newest counted results. Details and error text quote what was judged, so only a
   * caller who may read captured content and tool calls gets them, redacted and cut as a failure
   * reason.
   */
  async listLatestResults(
    input: OnlineEvaluationLatestResultsInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationLatestResults> {
    await this.assertEditorOn(input.projectId);
    const monitor = await this.deps.monitors.getById({
      projectId: input.projectId,
      id: input.monitorId,
    });
    const window = { startMs: input.start, endMs: input.end };
    const batchItems = await this.batchItemsOf({
      projectId: input.projectId,
      monitorIds: [monitor.id],
      ...window,
    });
    const stored = await this.deps.repository.findLatestResults({
      tenantId: input.projectId,
      monitorId: monitor.id,
      ...window,
      ...batchItems,
      limit: input.limit,
      failedOnly: input.failedOnly,
      byConversation: countsLatestPerConversation(monitor),
    });
    const traceIds = [...new Set(stored.map((result) => result.traceId).filter(Boolean))];
    const [protections, found] = await Promise.all([
      this.deps.readers.protectionsOf({ projectId: input.projectId, by }),
      traceIds.length === 0
        ? []
        : this.deps.traces.findTraceHeadlines({ projectId: input.projectId, traceIds }),
    ]);
    const headlines = new Map(found.map((headline) => [headline.traceId, headline]));
    const showsText = canReadEvaluationContent(protections);
    return {
      results: stored.map(({ scheduledAt, text, skipCode, failureCause, ...result }) => ({
        ...result,
        traceName: headlines.get(result.traceId)?.name ?? null,
        durationMs: headlines.get(result.traceId)?.durationMs ?? null,
        occurredAt: scheduledAt,
        details: showsText && text !== null ? failureReasonTextOf(text) || null : null,
        ...(showsText && skipCode ? { skipCode } : {}),
        ...(showsText && failureCause ? { failureCause } : {}),
      })),
      ...(showsText ? {} : { contentHidden: true as const }),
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

  /**
   * How the range counts batch items; empty when no batch window ended in it. A batch run is dated
   * on its window's last millisecond, so a window that ends at the range's end is in it.
   */
  private async batchItemsOf({
    projectId,
    monitorIds,
    startMs,
    endMs,
  }: {
    projectId: string;
    monitorIds: readonly string[];
    startMs: number;
    endMs: number;
  }): Promise<BatchItemsField> {
    const units = await this.deps.windows.findUnits({
      projectId,
      monitorIds,
      afterMs: startMs,
      untilMs: endMs,
    });
    return batchItemsFieldOf(units);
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

/** The stop's end while it is still ahead, and what ends it where its budget said. */
function stopFieldsOf({
  monitor,
  stops,
  nowMs,
}: {
  monitor: MonitorWithEvaluator;
  stops: ReadonlyMap<string, OpenStop>;
  nowMs: number;
}) {
  const at = monitor.cappedUntil?.getTime() ?? 0;
  const stop = stops.get(monitor.id);
  if (at <= nowMs || stop?.kind === "ended") return { cappedUntil: null };
  if (stop === undefined) return { cappedUntil: at };
  if (stop.kind === "waits_for_raise") return { cappedUntil: at, stopWaitsForRaise: true };
  return { cappedUntil: stop.resumesAt, stopWaitsForRaise: false };
}

function lateTracesFieldOf(lateTraces: number | undefined): { lateTraces?: number } {
  return lateTraces === undefined ? {} : { lateTraces };
}

/** Why an evaluation skipped everything: the stored text with its code, each null when absent. */
function topSkipFieldsOf(reason?: FailureReason) {
  return { topSkipReason: reason?.message ?? null, topSkipCode: reason?.skipCode ?? null };
}

/** A skip reason is stored text that can quote a trace, as a failure reason can. */
function withoutSkipReasons(summaries: OnlineEvaluationSummaries): OnlineEvaluationSummaries {
  return {
    ...summaries,
    evaluations: summaries.evaluations.map((summary) => ({ ...summary, ...topSkipFieldsOf() })),
  };
}
