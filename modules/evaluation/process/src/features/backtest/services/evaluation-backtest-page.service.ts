import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { OnlineEvaluationTestBudgetSpentError } from "@langwatch/evaluation-contract";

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
}>;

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
  keep: (rows: readonly EvaluationBacktestRunRow[]) => Promise<void>;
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
    const retentionDays = await this.deps.retention.getRetentionDays({
      projectId,
      category: "traces",
    });
    const keep = async (rows: readonly EvaluationBacktestRunRow[]) => {
      await this.deps.rows.upsertRows({ projectId, backtestId, rows, retentionDays });
      await this.eraseLate({ projectId, rows });
    };
    const stored = await this.deps.rows.findBetween({ projectId, backtestId, start, end });
    if (stored.length > 0) {
      const rows = stored.map(settled);
      await keep(rows);
      return this.record({ projectId, backtestId, page, rows });
    }
    // Read again: a stop recorded while the page was being prepared ends the run unpaid.
    const [now] = await this.deps.runs.findById({ projectId, backtestId });
    const statusNow = now?.state.status ?? status;
    if (isBacktestOver(statusNow)) return;
    if (statusNow === "stopping") {
      return this.deps.commands.finished({
        projectId,
        backtestId,
        outcome: "stopped",
        errorCode: null,
      });
    }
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
        keep,
      });
      await keep(rows);
      await this.record({ projectId, backtestId, page, rows });
    } catch (error) {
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

  /**
   * A trace erased while its page was judged goes the same way as the runs of one: the rows just
   * written are deleted, whichever of the write and the erasure came first (ADR-217).
   */
  private async eraseLate({
    projectId,
    rows,
  }: {
    projectId: string;
    rows: readonly EvaluationBacktestRunRow[];
  }): Promise<void> {
    const kept = new Set(
      await this.deps.erasedTraces.withoutErased(rows, ({ traceId }) => ({
        tenantId: projectId,
        traceId,
      })),
    );
    const traceIds = rows.filter((row) => !kept.has(row)).flatMap(({ traceId }) => traceId ?? []);
    if (traceIds.length === 0) return;
    await this.deps.rows.eraseTraces({ tenantId: projectId, traceIds });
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
          page.keep(rowIds.map((rowId, at) => claimed({ rowId, position: page.start + at }))),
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
          page.keep(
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
