import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { OnlineEvaluationTestBudgetSpentError } from "@langwatch/evaluation-contract";
import { nowInstant, Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  EvaluationBacktestRowRepository,
  EvaluationBacktestRunRepository,
} from "../../../repositories/evaluation-backtest-run.repository.ts";
import type { EvaluationBacktestDefinition } from "../../../rules/evaluation-backtest-definition.rules.ts";
import {
  BACKTEST_INTERRUPTED,
  BACKTEST_PAGE_ROWS,
  BACKTEST_TRACE_GONE,
  backtestExcerptOf,
  backtestPageOf,
  backtestPageRowsOf,
  backtestRowRetentionDaysOf,
  type EvaluationBacktestRunRow,
  isBacktestOver,
} from "../../../rules/evaluation-backtest-run.rules.ts";
import type { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import type { EvaluationDraftBacktestService } from "../../execution/services/evaluation-draft-backtest.service.ts";
import type { EvaluationTraceBacktestService } from "../../execution/services/evaluation-trace-backtest.service.ts";
import type { EvaluationBacktestCommandsService } from "./evaluation-backtest-commands.service.ts";

type EvaluationBacktestPageDeps = Readonly<{
  runs: Pick<EvaluationBacktestRunRepository, "findById">;
  rows: Pick<EvaluationBacktestRowRepository, "findBetween" | "upsertRows" | "eraseTraces">;
  datasetBacktests: Pick<EvaluationDraftBacktestService, "backtest">;
  traceBacktests: Pick<EvaluationTraceBacktestService, "backtest">;
  commands: Pick<EvaluationBacktestCommandsService, "pageJudged" | "finished">;
  retention: Pick<DataRetentionApi, "getRetentionDays">;
  erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
  traces: Pick<TraceApi, "findTraceStartTimes">;
}>;

/** An anchor and a start of one trace can sit on two sides of the window's edge. */
const WINDOW_MARGIN_MS = 24 * 60 * 60 * 1000;

/** Leaves the page before its first call once the run is over; never seen outside it. */
const ENDED_BEFORE_CALLS = new Error("The backtest ended while its page was prepared");

/** One page under way: where it starts and how a row it is about to judge is claimed. */
type Page = Readonly<{
  projectId: string;
  backtestId: string;
  definition: EvaluationBacktestDefinition;
  monitorId: string | null;
  by: Readonly<{ id: string }>;
  page: number;
  start: number;
  end: number;
  /** Stores the rows as claimed, unless the run ended while the page was prepared. */
  claim: (rows: readonly EvaluationBacktestRunRow[]) => Promise<void>;
}>;

/**
 * Judges one page of a background backtest through the same services a short backtest uses. Its
 * rows are stored as claimed before the first call, so a page delivered twice never calls, and
 * never pays, a second time (ADR-284).
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
export class EvaluationBacktestPageService {
  static create(deps: EvaluationBacktestPageDeps): EvaluationBacktestPageService {
    return new EvaluationBacktestPageService(deps);
  }

  private constructor(private readonly deps: EvaluationBacktestPageDeps) {}

  async judgePage({
    projectId,
    backtestId,
    page,
  }: {
    projectId: string;
    backtestId: string;
    page: number;
  }): Promise<void> {
    const [run] = await this.deps.runs.findById({ projectId, backtestId });
    if (!run?.state.definition) {
      throw new Error("The backtest's run row is not written yet; the page is retried");
    }
    const { status, definition, total, monitorId, userId } = run.state;
    if (isBacktestOver(status)) return;
    const { start, end } = backtestPageOf({ page, total });
    const retentionDaysOf = await this.rowRetentionOf({ projectId, definition, start, end });
    const keep = (rows: readonly EvaluationBacktestRunRow[]) =>
      this.keep({ projectId, backtestId, rows, retentionDaysOf });
    const stored = await this.deps.rows.findBetween({ projectId, backtestId, start, end });
    if (stored.length > 0) {
      const rows = stored.map(settled);
      await keep(rows);
      return this.record({ projectId, backtestId, page, rows });
    }
    if (await this.endsNow({ projectId, backtestId })) return;
    try {
      const rows = await this.judge({
        projectId,
        backtestId,
        definition,
        monitorId,
        by: { id: userId },
        page,
        start,
        end,
        claim: async (claims) => {
          if (await this.endsNow({ projectId, backtestId })) throw ENDED_BEFORE_CALLS;
          await keep(claims);
        },
      });
      await keep(rows);
      await this.record({ projectId, backtestId, page, rows });
    } catch (error) {
      if (error === ENDED_BEFORE_CALLS) return;
      if (!(error instanceof OnlineEvaluationTestBudgetSpentError)) throw error;
      const { budget, resumesAt } = error.meta;
      await this.deps.commands.finished({
        projectId,
        backtestId,
        outcome: "stopped",
        spentBudget: { name: budget, resumesAt },
        errorCode: null,
      });
    }
  }

  /** Whether the run judges nothing more; one a member asked to stop ends here, unpaid. */
  private async endsNow(run: { projectId: string; backtestId: string }): Promise<boolean> {
    const [now] = await this.deps.runs.findById(run);
    if (now === undefined || now.state.status === "running") return false;
    if (now.state.status === "stopping") {
      await this.deps.commands.finished({ ...run, outcome: "stopped", errorCode: null });
    }
    return true;
  }

  /**
   * The days each row of the page is kept: a dataset row the project's, a trace's row what is
   * left of the trace's own. A trace not found counts from the start of the run's window.
   */
  private async rowRetentionOf({
    projectId,
    definition: { source },
    start,
    end,
  }: Pick<Page, "projectId" | "definition" | "start" | "end">): Promise<
    (row: EvaluationBacktestRunRow) => number
  > {
    const retentionDays = await this.deps.retention.getRetentionDays({
      projectId,
      category: "traces",
    });
    if (source.kind === "dataset" || retentionDays === 0) return () => retentionDays;
    const nowMs = nowInstant().epochMilliseconds;
    const fromMs = Temporal.Instant.from(source.window.from).epochMilliseconds;
    const found = await this.deps.traces.findTraceStartTimes({
      projectId,
      traceIds: source.picks.slice(start, end).map(({ traceId }) => traceId),
      occurredAt: { from: fromMs - WINDOW_MARGIN_MS, to: nowMs },
    });
    const starts = new Map(found.map(({ traceId, startedAt }) => [traceId, startedAt]));
    return ({ traceId }) =>
      backtestRowRetentionDaysOf({
        retentionDays,
        startedAt: starts.get(traceId ?? "") ?? fromMs,
        nowMs,
      });
  }

  /**
   * Stores the rows, except those of traces erased meanwhile: looked up before the write, so
   * their text is not stored, and again after it, whichever came first (ADR-217). A first lookup
   * that fails stores them all: a paid verdict is not lost, and reads leave erased traces out.
   */
  private async keep({
    rows,
    ...run
  }: Parameters<EvaluationBacktestRowRepository["upsertRows"]>[0]): Promise<void> {
    const { projectId } = run;
    const kept = await this.withoutErased({ projectId, rows }).catch(() => rows);
    await this.deps.rows.upsertRows({ ...run, rows: kept });
    const left = new Set(await this.withoutErased({ projectId, rows }));
    const traceIds = rows.filter((row) => !left.has(row)).flatMap(({ traceId }) => traceId ?? []);
    if (traceIds.length > 0) await this.deps.rows.eraseTraces({ tenantId: projectId, traceIds });
  }

  /** The rows whose trace was not erased. */
  private withoutErased({
    projectId,
    rows,
  }: {
    projectId: string;
    rows: readonly EvaluationBacktestRunRow[];
  }): Promise<EvaluationBacktestRunRow[]> {
    return this.deps.erasedTraces.withoutErased(rows, ({ traceId }) => ({
      tenantId: projectId,
      traceId,
    }));
  }

  private record({
    rows,
    ...page
  }: {
    projectId: string;
    backtestId: string;
    page: number;
    rows: readonly EvaluationBacktestRunRow[];
  }): Promise<void> {
    return this.deps.commands.pageJudged({ ...page, ...backtestPageRowsOf(rows) });
  }

  private judge(page: Page): Promise<EvaluationBacktestRunRow[]> {
    const { source } = page.definition;
    return source.kind === "dataset"
      ? this.judgeRows({ ...page, source })
      : this.judgeTraces({ ...page, source });
  }

  private async judgeRows({
    source: { datasetId, columns, expectedColumn },
    ...page
  }: Page & {
    source: Extract<EvaluationBacktestDefinition["source"], { kind: "dataset" }>;
  }): Promise<EvaluationBacktestRunRow[]> {
    const judged = await this.deps.datasetBacktests.backtest({
      input: {
        projectId: page.projectId,
        draft: page.definition.draft,
        datasetId,
        columns,
        expectedColumn,
        limit: BACKTEST_PAGE_ROWS,
        page: page.page,
      },
      by: page.by,
      run: {
        rows: page.end - page.start,
        beforeCalls: (rowIds) =>
          page.claim(rowIds.map((rowId, at) => claimed({ rowId, position: page.start + at }))),
        costIdOf: (rowId) => costIdOf({ backtestId: page.backtestId, rowId }),
      },
    });
    return judged.rows.map(({ variables, ...row }, at) => ({
      ...row,
      position: page.start + at,
      traceId: null,
      conversationId: null,
      excerpt: backtestExcerptOf(variables) || null,
      previous: null,
    }));
  }

  /** Each pick keeps its place; one the query no longer finds answers as skipped. */
  private async judgeTraces({
    source: { window, picks: allPicks },
    ...page
  }: Page & {
    source: Extract<EvaluationBacktestDefinition["source"], { kind: "traces" }>;
  }): Promise<EvaluationBacktestRunRow[]> {
    const picks = allPicks.slice(page.start, page.end);
    const positions = new Map(picks.map(({ traceId }, at) => [traceId, page.start + at]));
    const conversationIds = [...new Set(picks.flatMap((pick) => pick.conversationId ?? []))];
    const judged = await this.deps.traceBacktests.backtest({
      input: {
        projectId: page.projectId,
        draft: page.definition.draft,
        window,
        limit: picks.length,
        traceIds: picks.map((pick) => pick.traceId),
        ...(conversationIds.length === 0 ? {} : { conversationIds }),
        monitorId: page.monitorId,
      },
      by: page.by,
      run: {
        beforeCalls: (traceIds) =>
          page.claim(
            traceIds.flatMap((traceId) => {
              const position = positions.get(traceId);
              return position === undefined ? [] : [claimed({ rowId: traceId, traceId, position })];
            }),
          ),
        costIdOf: (rowId) => costIdOf({ backtestId: page.backtestId, rowId }),
      },
    });
    const verdicts = new Map(judged.rows.map((row) => [row.traceId, row]));
    return picks.map(({ traceId, conversationId = null }, at) => {
      const row = { rowId: traceId, traceId, conversationId, position: page.start + at };
      const found = verdicts.get(traceId);
      if (!found) {
        return { ...claimed(row), conversationId, status: "skipped", details: BACKTEST_TRACE_GONE };
      }
      const { variables, ...verdict } = found;
      const excerpt = backtestExcerptOf(variables) || null;
      return { ...verdict, ...row, excerpt, expected: null };
    });
  }
}

/** The one cost row of a run's row: written again, the ledger refuses it. */
function costIdOf({ backtestId, rowId }: { backtestId: string; rowId: string }): string {
  return `evaluation-backtest:${backtestId}:${rowId}`;
}

function claimed({
  rowId,
  position,
  traceId = null,
}: {
  rowId: string;
  position: number;
  traceId?: string | null;
}): EvaluationBacktestRunRow {
  return {
    position,
    rowId,
    traceId,
    conversationId: null,
    status: "claimed",
    passed: null,
    score: null,
    label: null,
    details: null,
    excerpt: null,
    expected: null,
    previous: null,
    agrees: null,
    costUsd: null,
  };
}

/** A row still claimed when its page comes back was cut short: it ends as an error, unpaid. */
function settled(row: EvaluationBacktestRunRow): EvaluationBacktestRunRow {
  return row.status === "claimed"
    ? { ...row, status: "error", details: BACKTEST_INTERRUPTED }
    : row;
}
