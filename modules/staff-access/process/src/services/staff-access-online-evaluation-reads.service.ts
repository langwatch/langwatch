/**
 * The online evaluation proof reads (ADR-202): evaluator version coverage, the TriggerSent prune's
 * state and evaluation alert lag, through evaluation's, automation's and trace's `*Api` (§3).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { AutomationApi, AutomationEvaluationAlertFire } from "@langwatch/automation-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { pMapLimited } from "@langwatch/eventing";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  DAY_MS,
  getWindowEndByCursor,
  isoOfMs,
  pageInputOf,
  pageOf,
  plainEvaluatorType,
  PROJECT_READS_IN_FLIGHT,
  rangeOf,
} from "../rules/staff-access-function.rules.ts";
import {
  type FireLagFigures,
  foldFireLag,
  foldVersionCoverage,
} from "../rules/staff-access-online-evaluation.rules.ts";
import { mostFirstKey } from "../rules/staff-access-platform-function.rules.ts";

/** Alerts one `automation.alert_fire_lag` call reads at most, newest first. */
export const ALERT_FIRES_READ = 20_000;
/** Trace ids one start-time read asks for. */
const TRACE_IDS_PER_READ = 1_000;
/** How far before the range a fired trace may have started and still be found. */
const TRACE_START_LOOKBACK_MS = 30 * DAY_MS;

type OnlineEvaluationReadsDeps = Readonly<{
  evaluations: Pick<EvaluationApi, "countEvaluatorVersionCoverage">;
  automations: Pick<AutomationApi, "getTriggerSentRetention" | "findEvaluationAlertFires">;
  traces: Pick<TraceApi, "findTraceStartTimes">;
}>;

/** Reads that prove the online evaluation fixes in production: counts and times, no row content. */
export class StaffAccessOnlineEvaluationReadsService {
  private constructor(private readonly deps: OnlineEvaluationReadsDeps) {}

  static create(deps: OnlineEvaluationReadsDeps): StaffAccessOnlineEvaluationReadsService {
    return new StaffAccessOnlineEvaluationReadsService(deps);
  }

  /** Per evaluator type, runs with and without a version; types page busiest first. */
  async versionCoverage({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"evaluators.version_coverage">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"evaluators.version_coverage">> {
    const { range, windowEnd } = pinnedRangeOf({ input, at, name: VERSION_TYPES_PAGE });
    const coverage = await this.deps.evaluations.countEvaluatorVersionCoverage({
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    });
    const types = foldVersionCoverage({ types: coverage.types, plainTypeOf: plainEvaluatorType });
    const runs = types.reduce((sum, type) => sum + type.runs, 0);
    const versionedRuns = types.reduce((sum, type) => sum + type.versionedRuns, 0);
    return {
      serversUnread: coverage.unreadServers,
      runs,
      versionedRuns,
      unversionedRuns: runs - versionedRuns,
      versionedShare: runs === 0 ? null : versionedRuns / runs,
      types: pageOf({
        rows: types.map((type) => ({
          ...type,
          versionedShare: type.runs === 0 ? null : type.versionedRuns / type.runs,
        })),
        keyOf: (type) =>
          `${windowEnd}|${mostFirstKey({ count: type.runs, id: type.evaluatorType })}`,
        name: VERSION_TYPES_PAGE,
        ...pageInputOf(input),
      }),
    };
  }

  async triggerSentRetention(): Promise<
    StaffAccessFunctionOutput<"automation.trigger_sent_retention">
  > {
    const retention = await this.deps.automations.getTriggerSentRetention();
    return {
      retentionDays: retention.retentionDays,
      lastWakeAt: retention.lastWakeAt === null ? null : isoOfMs(retention.lastWakeAt),
      nextWakeAt: retention.nextWakeAt === null ? null : isoOfMs(retention.nextWakeAt),
      prunes: { ...retention.prunes },
      lastFinishedPruneAt:
        retention.lastFinishedPruneAt === null ? null : isoOfMs(retention.lastFinishedPruneAt),
      rows: retention.rows,
      expiredRows: retention.expiredRows,
      prunableRows: retention.prunableRows,
      oldestRowAt: retention.oldestRowAt === null ? null : isoOfMs(retention.oldestRowAt),
    };
  }

  /**
   * A fire's trace age is its TriggerSent time minus the trace's start (its latest summary's
   * `OccurredAt`), looked up from 30 days before the range to its end; projects page most over
   * an hour first.
   */
  async alertFireLag({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"automation.alert_fire_lag">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"automation.alert_fire_lag">> {
    const { range, windowEnd } = pinnedRangeOf({ input, at, name: FIRE_LAG_PROJECTS_PAGE });
    const since = range.since.epochMilliseconds;
    const until = range.until.epochMilliseconds;
    const read = await this.deps.automations.findEvaluationAlertFires({
      since,
      until,
      limit: ALERT_FIRES_READ + 1,
    });
    const fires = read.slice(0, ALERT_FIRES_READ);
    const starts = await this.traceStartsOf({
      fires,
      occurredAt: { from: since - TRACE_START_LOOKBACK_MS, to: until },
    });
    const fold = foldFireLag({
      fires,
      startOf: (fire) => starts.get(startKeyOf(fire)),
    });
    return {
      truncated: read.length > ALERT_FIRES_READ,
      ...figuresOf(fold.totals),
      days: pageOf({
        rows: fold.days.map((day) => ({ day: isoOfMs(day.day), ...figuresOf(day) })),
        keyOf: (day) => day.day,
        name: "automation.alert_fire_lag.days",
      }),
      projects: pageOf({
        rows: fold.projects.map((project) => ({
          projectId: project.projectId,
          triggers: project.triggers,
          ...figuresOf(project),
        })),
        keyOf: (project) =>
          `${windowEnd}|${mostFirstKey({ count: project.over1Hour, id: project.projectId })}`,
        name: FIRE_LAG_PROJECTS_PAGE,
        ...pageInputOf(input),
      }),
    };
  }

  /** Each fired trace's start by project, a thousand ids a read, a few projects at a time. */
  private async traceStartsOf({
    fires,
    occurredAt,
  }: {
    fires: readonly AutomationEvaluationAlertFire[];
    occurredAt: { from: number; to: number };
  }): Promise<Map<string, number>> {
    const traceIdsByProject = new Map<string, Set<string>>();
    for (const fire of fires) {
      const traceIds = traceIdsByProject.get(fire.projectId) ?? new Set<string>();
      traceIds.add(fire.traceId);
      traceIdsByProject.set(fire.projectId, traceIds);
    }
    const reads = [...traceIdsByProject].flatMap(([projectId, traceIds]) =>
      chunksOf([...traceIds]).map((chunk) => ({ projectId, traceIds: chunk })),
    );
    const starts = new Map<string, number>();
    await pMapLimited({
      items: reads,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async ({ projectId, traceIds }) => {
        const found = await this.deps.traces.findTraceStartTimes({
          projectId,
          traceIds,
          occurredAt,
        });
        for (const trace of found) {
          starts.set(startKeyOf({ projectId, traceId: trace.traceId }), trace.startedAt);
        }
      },
    });
    return starts;
  }
}

const VERSION_TYPES_PAGE = "evaluators.version_coverage.types";
const FIRE_LAG_PROJECTS_PAGE = "automation.alert_fire_lag.projects";

/** The asked range, its end pinned by a continuation cursor so later pages read the same one. */
function pinnedRangeOf({
  input,
  at,
  name,
}: {
  input: { since: string; until?: string | undefined; cursor?: string | undefined };
  at: Instant;
  name: string;
}): { range: ReturnType<typeof rangeOf>; windowEnd: string } {
  const until =
    input.cursor === undefined
      ? input.until
      : getWindowEndByCursor({ cursor: input.cursor, until: input.until, name });
  const range = rangeOf({ since: input.since, ...(until ? { until } : {}), at });
  return { range, windowEnd: range.until.toString({ smallestUnit: "millisecond" }) };
}

function startKeyOf({ projectId, traceId }: { projectId: string; traceId: string }): string {
  return `${projectId}\u0000${traceId}`;
}

function chunksOf(traceIds: string[]): string[][] {
  const chunks: string[][] = [];
  for (let start = 0; start < traceIds.length; start += TRACE_IDS_PER_READ) {
    chunks.push(traceIds.slice(start, start + TRACE_IDS_PER_READ));
  }
  return chunks;
}

function figuresOf(figures: FireLagFigures): FireLagFigures {
  return {
    fires: figures.fires,
    under5Minutes: figures.under5Minutes,
    from5To60Minutes: figures.from5To60Minutes,
    over1Hour: figures.over1Hour,
    from1To24Hours: figures.from1To24Hours,
    over24Hours: figures.over24Hours,
    traceNotFound: figures.traceNotFound,
  };
}
