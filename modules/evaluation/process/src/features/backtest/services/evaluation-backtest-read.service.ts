import {
  ONLINE_EVALUATION_BACKTEST_RUN_LIST_ROWS,
  type OnlineEvaluationBacktestRun,
  type OnlineEvaluationBacktestRunFindInput,
  type OnlineEvaluationBacktestRunFound,
  OnlineEvaluationBacktestRunNotFoundError,
  type OnlineEvaluationBacktestRunRow,
  type OnlineEvaluationBacktestRunRows,
  type OnlineEvaluationBacktestRunRowsInput,
  onlineEvaluationBacktestRunRowsInputSchema,
  type OnlineEvaluationBacktestRunStopInput,
  type OnlineEvaluationBacktestRunStopRequested,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import { canReadEvaluationContent, type TraceApi } from "@langwatch/trace-contract";

import type {
  EvaluationBacktestRowRepository,
  EvaluationBacktestRunRepository,
  StoredBacktestRun,
} from "../../../repositories/evaluation-backtest-run.repository.ts";
import { isDraftSavedAs } from "../../../rules/evaluation-backtest-definition.rules.ts";
import {
  BACKTEST_FOUND_MS,
  backtestEndingOf,
  backtestRunTallyOf,
  type EvaluationBacktestRunRow,
  isBacktestOver,
} from "../../../rules/evaluation-backtest-run.rules.ts";
import type { EvaluationBacktestCommandsService } from "./evaluation-backtest-commands.service.ts";

type EvaluationBacktestReadDeps = Readonly<{
  runs: Pick<EvaluationBacktestRunRepository, "findById" | "findLatest">;
  rows: Pick<EvaluationBacktestRowRepository, "findJudged" | "countAnswers">;
  commands: Pick<EvaluationBacktestCommandsService, "requestStop">;
  /** Whether the member sees costs and captured content, as on the traces themselves. */
  traces: Pick<TraceApi, "resolveViewerProtections" | "findTraceStartTimes">;
  /** The saved evaluation, to know a run started before it was saved. */
  monitors: Pick<MonitorApi, "findById">;
  now?: () => number;
}>;

/**
 * What the editor asks of a background backtest: its progress, its judged rows, and to stop it.
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
export class EvaluationBacktestReadService {
  static create(deps: EvaluationBacktestReadDeps): EvaluationBacktestReadService {
    return new EvaluationBacktestReadService(deps);
  }

  private constructor(private readonly deps: EvaluationBacktestReadDeps) {}

  async getRun({
    input: { projectId, monitorId, backtestId },
    by,
  }: {
    input: OnlineEvaluationBacktestRunFindInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestRunFound> {
    const [run] =
      backtestId === undefined
        ? await this.findLatest({ projectId, monitorId, by })
        : await this.deps.runs.findById({ projectId, backtestId });
    if (!run) return { run: null };
    const { canSeeCosts } = await this.deps.traces.resolveViewerProtections({
      projectId,
      userId: by.id,
    });
    const counts =
      run.state.judged === 0
        ? []
        : await this.deps.rows.countAnswers({ projectId, backtestId: run.state.backtestId });
    return {
      run: {
        ...viewOf({ run, nowMs: this.nowMs(), canSeeCosts: canSeeCosts === true }),
        tally: backtestRunTallyOf(counts),
      },
    };
  }

  /**
   * The evaluation's latest run of the last day. A saved evaluation without one answers the run
   * its author started before saving it, with the same query and judge.
   */
  private async findLatest({
    projectId,
    monitorId,
    by,
  }: {
    projectId: string;
    monitorId: string | null;
    by: Readonly<{ id: string }>;
  }): Promise<StoredBacktestRun[]> {
    const nowMs = this.nowMs();
    const asked = { projectId, userId: by.id, sinceMs: nowMs - BACKTEST_FOUND_MS };
    const found = await this.deps.runs.findLatest({ ...asked, monitorId, untilMs: nowMs });
    if (monitorId === null || found.length > 0) return found;
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (!monitor || (monitor.createdById && monitor.createdById !== by.id)) return [];
    const unsaved = await this.deps.runs.findLatest({
      ...asked,
      monitorId: null,
      untilMs: monitor.createdAt.getTime(),
    });
    return unsaved.filter(
      ({ state: { definition } }) =>
        definition !== null && isDraftSavedAs({ draft: definition.draft, monitor }),
    );
  }

  async listRows({
    input,
    by,
  }: {
    input: OnlineEvaluationBacktestRunRowsInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestRunRows> {
    const { projectId, backtestId, only, page } =
      onlineEvaluationBacktestRunRowsInputSchema.parse(input);
    const protections = await this.deps.traces.resolveViewerProtections({
      projectId,
      userId: by.id,
    });
    const limit = ONLINE_EVALUATION_BACKTEST_RUN_LIST_ROWS;
    const rows = await this.deps.rows.findJudged({
      projectId,
      backtestId,
      onlyDisagreeing: only === "disagrees",
      offset: (page - 1) * limit,
      // One more than a page holds, which is how the next page is known to exist.
      limit: limit + 1,
    });
    const canSeeCosts = protections.canSeeCosts === true;
    const listed = rows.slice(0, limit);
    const tooOld = await this.tracesBeforeCutoff({
      projectId,
      rows: listed,
      cutoffMs: protections.visibilityCutoffMs ?? null,
    });
    const canSeeTexts = canReadEvaluationContent(protections);
    return {
      rows: listed.map((row) =>
        rowViewOf({
          row,
          canSeeCosts,
          canSeeTexts: canSeeTexts && !(row.traceId !== null && tooOld.has(row.traceId)),
        }),
      ),
      hasMore: rows.length > limit,
    };
  }

  /** The traces that started before the plan's cutoff, or can no longer be found. */
  private async tracesBeforeCutoff({
    projectId,
    rows,
    cutoffMs,
  }: {
    projectId: string;
    rows: readonly EvaluationBacktestRunRow[];
    cutoffMs: number | null;
  }): Promise<ReadonlySet<string>> {
    const traceIds = rows.flatMap(({ traceId }) => traceId ?? []);
    if (cutoffMs === null || traceIds.length === 0) return new Set();
    const found = await this.deps.traces.findTraceStartTimes({
      projectId,
      traceIds,
      occurredAt: { from: cutoffMs, to: this.nowMs() },
    });
    const visible = new Set(
      found.filter(({ startedAt }) => startedAt >= cutoffMs).map(({ traceId }) => traceId),
    );
    return new Set(traceIds.filter((traceId) => !visible.has(traceId)));
  }

  /** Asks a run to end before its next page; one that already ended stays as it is. */
  async stop({
    projectId,
    backtestId,
  }: OnlineEvaluationBacktestRunStopInput): Promise<OnlineEvaluationBacktestRunStopRequested> {
    const [run] = await this.deps.runs.findById({ projectId, backtestId });
    if (!run) throw new OnlineEvaluationBacktestRunNotFoundError();
    if (!isBacktestOver(run.state.status)) {
      await this.deps.commands.requestStop({ projectId, backtestId });
    }
    return { requested: true };
  }

  private nowMs(): number {
    return (this.deps.now ?? Date.now)();
  }
}

const isoOf = (epochMs: number): string =>
  Temporal.Instant.fromEpochMilliseconds(epochMs).toString();

function draftViewOf(definition: StoredBacktestRun["state"]["definition"]) {
  if (definition === null) return null;
  const { level, query, evaluatorType, settings, engine, code } = definition.draft;
  return { level, query, evaluatorType, settings, engine, ...(code ? { code } : {}) };
}

function viewOf({
  run: { state, updatedAt },
  nowMs,
  canSeeCosts,
}: {
  run: StoredBacktestRun;
  nowMs: number;
  canSeeCosts: boolean;
}): Omit<OnlineEvaluationBacktestRun, "tally"> {
  const source = state.definition?.source;
  const { status, errorCode, finishedAt } = backtestEndingOf({ state, updatedAt, nowMs });
  return {
    backtestId: state.backtestId,
    draft: draftViewOf(state.definition),
    source: source?.kind ?? "dataset",
    expectedColumn: source?.kind === "dataset" ? source.expectedColumn : null,
    status,
    spentBudget: state.spentBudget,
    errorCode,
    total: state.total,
    judged: state.judged,
    errors: state.errors,
    agreement: { matched: state.matched, compared: state.compared },
    costUsd: canSeeCosts ? state.costUsd : null,
    hasLateCosts: state.hasLateCosts,
    startedAt: isoOf(state.startedAt),
    finishedAt: finishedAt === null ? null : isoOf(finishedAt),
  };
}

function rowViewOf({
  row: { position: _position, traceId: _traceId, status, ...row },
  canSeeCosts,
  canSeeTexts,
}: {
  row: EvaluationBacktestRunRow;
  canSeeCosts: boolean;
  canSeeTexts: boolean;
}): OnlineEvaluationBacktestRunRow {
  return {
    ...row,
    status: status === "claimed" ? "error" : status,
    ...(canSeeCosts ? {} : { costUsd: null }),
    ...(canSeeTexts ? {} : { details: null, excerpt: null, expected: null }),
  };
}
