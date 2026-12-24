/**
 * The twins provisioned beside a LangWatchQL view: floored (analytics ADR-005), cut by trace
 * (ADR-006, amendment 2026-11-24) and unjoined (ADR-012). @see specs/lwql/dedup-floor.feature
 * @see specs/lwql/dedup-trace-ids.feature @see modules/analytics/specs/lwql-unused-join.feature
 */

import {
  hasFlooredTwin,
  isMonthFloorType,
  LWQL_FLOOR_PARAMETER,
} from "../../../rules/lwql-dedup-floor.rules.ts";
import {
  hasTraceIdsTwin,
  LWQL_TRACE_IDS_PARAMETER,
} from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { deriveUnjoinedView } from "../../../rules/lwql-unused-join.rules.ts";
import { type LangWatchQLDedupStrategy } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import { type LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import { type LangWatchQLViewDefinition } from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLViewDedupService } from "./langwatch-ql-view-dedup.service.ts";
import { LangWatchQLViewStatementsService } from "./langwatch-ql-view-statements.service.ts";

const viewDedup = LangWatchQLViewDedupService.create();
const viewStatements = LangWatchQLViewStatementsService.create();

/**
 * A twin's bound on a floor column of `type`. The rewrite always passes a `DateTime64(3)`, so the
 * parameter is typed that way and cast inside the twin to a coarser column's type, a YYYYMM
 * month included: each cast truncates towards the past, so the floor is never after the bound.
 */
function floorBound(type: string): string {
  const parameter = `{${LWQL_FLOOR_PARAMETER}:DateTime64(3)}`;
  if (isMonthFloorType(type)) return `toYYYYMM(${parameter})`;
  const coarser = type.startsWith("DateTime64") ? undefined : /^(Date32|DateTime|Date)/.exec(type);
  return coarser ? `to${coarser[1]}(${parameter})` : parameter;
}

/** What a twin is rendered from: the same inputs as the view it is cut from. */
interface TwinInput {
  names: LangWatchQLNames;
  sourceDatabase: string;
  view: LangWatchQLViewDefinition;
  dedup: LangWatchQLDedupStrategy;
  traceRemovalsGranted?: boolean;
  filledTables?: ReadonlySet<string>;
}

export class LangWatchQLViewTwinStatementsService {
  static create(): LangWatchQLViewTwinStatementsService {
    return new LangWatchQLViewTwinStatementsService();
  }

  private constructor() {}

  /**
   * `CREATE OR REPLACE VIEW` for a view's floored twin: a parameterised view the executor reads
   * in place of the view when the statement bounds the floor column below. None for a view
   * whose dedup and join read no floor.
   */
  flooredViewStatements({
    names,
    sourceDatabase,
    view,
    dedup,
    traceRemovalsGranted,
    filledTables,
  }: TwinInput): string[] {
    const { floorColumn } = view.dedup;
    const columns = view.columns.filter((column) => column.name === floorColumn);
    if (!hasFlooredTwin({ view, strategy: viewDedup.strategyFor({ view, dedup }) })) return [];
    return columns.map((column) =>
      viewStatements.viewStatement({
        names,
        sourceDatabase,
        view,
        dedup,
        floor: floorBound(column.type),
        ...(traceRemovalsGranted === undefined ? {} : { traceRemovalsGranted }),
        ...(filledTables === undefined ? {} : { filledTables }),
      }),
    );
  }

  /**
   * `CREATE OR REPLACE VIEW` for a view's trace-ids twin: a parameterised view a pass reads in
   * place of the view, cut by the traces it holds before `LIMIT 1 BY`. None for a view that is
   * not `latest-in-order` by trace.
   */
  traceIdsViewStatements({
    names,
    sourceDatabase,
    view,
    dedup,
    traceRemovalsGranted,
    filledTables,
  }: TwinInput): string[] {
    if (!hasTraceIdsTwin(view)) return [];
    const traceIds = `{${LWQL_TRACE_IDS_PARAMETER}:Array(String)}`;
    return [
      viewStatements.viewStatement({
        names,
        sourceDatabase,
        view,
        dedup,
        traceIds,
        ...(traceRemovalsGranted === undefined ? {} : { traceRemovalsGranted }),
        ...(filledTables === undefined ? {} : { filledTables }),
      }),
    ];
  }

  /**
   * `CREATE OR REPLACE VIEW` for a view's unjoined twin: the same rows with neither the join nor
   * the columns it gives. It needs no floor: FINAL keeps the caller's bound on a plain view. None
   * for a view whose join is not proven to match at most one row.
   */
  unjoinedViewStatements({ view, ...input }: TwinInput): string[] {
    const unjoined = deriveUnjoinedView(view);
    return unjoined ? [viewStatements.viewStatement({ ...input, view: unjoined })] : [];
  }
}
