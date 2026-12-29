/**
 * A board's stored widgets on the shared chart grid, each moved by its drag
 * handle and resized from its corner, never below the board's minimum height; a
 * finished move or resize is saved. Its rows are the board's finer 44px rows.
 */

import type { ChartGridPlacement } from "../../../../model/chart-grid.ts";
import { ChartGrid } from "../../../../ui/sections/chart-grid.tsx";
import { BOARD_GRID_ROW_HEIGHT_PX, BOARD_MIN_ROW_SPAN } from "../../model/board-grid.ts";
import type { BoardPeriod } from "../../model/board-period.ts";
import type { BoardWidget } from "../../model/board-widgets.ts";
import type { RefusedReading } from "../../model/widget-refusal.ts";
import { BoardWidgetCard, type WidgetCardLangy } from "./board-widget-card.tsx";
import { RefusedWidgetCard } from "./refused-widget-card.tsx";

export function BoardWidgetsGrid({
  projectId,
  projectSlug,
  dashboardId,
  boardName,
  widgets,
  period,
  periodKey,
  isWriting,
  refusalOf,
  langyFor,
  onEdit,
  onDuplicate,
  onDelete,
  onPlacementsCommit,
  onEmptyChange,
  onLimitFailureChange,
}: {
  projectId: string;
  projectSlug: string;
  dashboardId: string;
  boardName: string;
  widgets: readonly BoardWidget[];
  period: BoardPeriod;
  /** The reader's chosen period, such as "1h:auto"; only a new choice restarts the widget. */
  periodKey: string;
  isWriting: boolean;
  /** Why a widget can't be shown to this reader; undefined for one that runs. */
  refusalOf: (widget: BoardWidget) => RefusedReading | undefined;
  /** What each card may ask Langy; absent when Langy is not available. */
  langyFor?: (widget: BoardWidget) => WidgetCardLangy;
  /** These four are absent on a board the reader cannot edit: the grid is then view-only. */
  onEdit?: (input: { widget: BoardWidget; withLangy: boolean }) => void;
  onDuplicate?: (widget: BoardWidget) => void;
  onDelete?: (widget: BoardWidget) => void;
  onPlacementsCommit?: (placements: ChartGridPlacement[]) => void;
  /** Told whether each widget shows none of its data. */
  onEmptyChange?: (input: { widget: BoardWidget; empty: boolean }) => void;
  /** Told whether each widget's final failure is a resource limit. */
  onLimitFailureChange?: (input: { widget: BoardWidget; limited: boolean }) => void;
}) {
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));

  return (
    <ChartGrid
      placements={widgets.map(({ placement }) => placement)}
      onPlacementsCommit={onPlacementsCommit}
      rowHeightPx={BOARD_GRID_ROW_HEIGHT_PX}
      minRowSpan={BOARD_MIN_ROW_SPAN}
      renderCard={({ graphId }) => {
        const widget = byId.get(graphId);
        if (!widget) return null;
        const refusal = refusalOf(widget);
        if (refusal) {
          return (
            <RefusedWidgetCard
              widget={widget}
              kind={refusal.kind}
              dashboardId={dashboardId}
              isWriting={isWriting}
              isMovable={onPlacementsCommit !== void 0}
              onDuplicate={onDuplicate && (() => onDuplicate(widget))}
              onDelete={onDelete && (() => onDelete(widget))}
            />
          );
        }
        return (
          <BoardWidgetCard
            widget={widget}
            projectId={projectId}
            projectSlug={projectSlug}
            dashboardId={dashboardId}
            boardName={boardName}
            period={period}
            periodKey={periodKey}
            isWriting={isWriting}
            {...(langyFor ? { langy: langyFor(widget) } : {})}
            onEdit={onEdit && (({ withLangy }) => onEdit({ widget, withLangy }))}
            onDuplicate={onDuplicate && (() => onDuplicate(widget))}
            onDelete={onDelete && (() => onDelete(widget))}
            onEmptyChange={onEmptyChange && ((empty) => onEmptyChange({ widget, empty }))}
            onLimitFailureChange={
              onLimitFailureChange && ((limited) => onLimitFailureChange({ widget, limited }))
            }
          />
        );
      }}
    />
  );
}
