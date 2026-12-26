/**
 * Which widgets a saved Data from the reader can't use refuses: only those with a query that reads
 * it. One whose every query names its projects goes to the server's own check (ADR-004). In the
 * editor, the queries it holds back. Pure.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";

import type { DataFromReading } from "./board-data-from.ts";
import type { BoardWidget } from "./board-widgets.ts";

/** A reading that leaves a widget naming no project with nothing to read. */
export type RefusedReading = Exclude<
  DataFromReading,
  { kind: "reads" } | { kind: "waiting" } | { kind: "aggregate" }
>;

/** What a query naming no project would read, and why it can't: "It reads …". */
export const REFUSED_SOURCE: Readonly<Record<RefusedReading["kind"], string>> = {
  unreadable: "someone else's coding agents, which only they can read",
  failed: "this dashboard's data, which could not be checked",
  "no-coding-agents": "your coding agents, and you have none in this organization yet",
  "no-readable-data": "every project you can see, and you have no data you can read yet",
};

/** A combined project refuses its whole board, not widget by widget (ADR-004). */
export function isRefused(reading: DataFromReading | undefined): reading is RefusedReading {
  if (reading === void 0) return false;
  return !["reads", "waiting", "aggregate"].includes(reading.kind);
}

/** Whether any query names no project; a widget with no query yet reads what its board does. */
function readsSavedSource(queries: readonly Pick<DashboardWidgetQuery, "projects">[]): boolean {
  return queries.length === 0 || queries.some(({ projects }) => !projects);
}

/** Why a widget is refused as a whole, one unnamed query being enough; undefined, it runs. */
export function widgetRefusal({
  reading,
  widget,
}: {
  reading: DataFromReading | undefined;
  widget: { definition: { queries: readonly Pick<DashboardWidgetQuery, "projects">[] } };
}): RefusedReading | undefined {
  if (!isRefused(reading)) return void 0;
  return readsSavedSource(widget.definition.queries) ? reading : void 0;
}

/**
 * Why one query is not run: it names no project, and what it would read is not known yet or can't
 * be used. Run anyway, it would read the project in view instead. Undefined, it runs.
 */
export function heldQueryError({
  reading,
  query,
}: {
  reading: DataFromReading | undefined;
  query: Pick<DashboardWidgetQuery, "projects">;
}): ChartQueryError | undefined {
  if (query.projects) return void 0;
  if (reading?.kind === "waiting") {
    return {
      code: "dashboard_data_from_waiting",
      title: "Not run yet",
      message: "This dashboard's data is still loading. Run it again in a moment.",
    };
  }
  if (!isRefused(reading)) return void 0;
  return {
    code: "dashboard_data_from_refused",
    title: "Not run",
    message: `It reads ${REFUSED_SOURCE[reading.kind]}. Add a project to it to run it.`,
  };
}

/**
 * What a board shows for a reading: its widgets where any runs, and the reading to explain above
 * them, none where it refuses no widget. `isPartial`: only some widgets are refused.
 */
export function boardStage({
  reading,
  widgets,
}: {
  reading: DataFromReading | undefined;
  /** Undefined until loaded: which widgets are refused is not known before. */
  widgets: readonly Pick<BoardWidget, "definition">[] | undefined;
}): { showsWidgets: boolean; explains: DataFromReading | undefined; isPartial: boolean } {
  if (!isRefused(reading)) {
    const showsWidgets = reading === void 0 || reading.kind === "reads";
    return { showsWidgets, explains: reading, isPartial: false };
  }
  if (widgets === void 0) return { showsWidgets: false, explains: void 0, isPartial: false };
  const running = widgets.filter((widget) => !widgetRefusal({ reading, widget })).length;
  const refusesNone = widgets.length > 0 && running === widgets.length;
  return {
    showsWidgets: running > 0,
    explains: refusesNone ? void 0 : reading,
    isPartial: running > 0,
  };
}
