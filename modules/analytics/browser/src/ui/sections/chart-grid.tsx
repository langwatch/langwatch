/**
 * The chart grid both the analytics dashboard and the widget-authoring page
 * lay cards on. `onLayoutChange` is deliberately unused — it fires on mount
 * and every prop change — so a placement change commits once, on drop or resize-end.
 */

import "react-grid-layout/css/styles.css";
import { Box } from "@langwatch/design-system/primitives";
import { type ReactNode, useCallback } from "react";
import { GridLayout, type Layout, type LayoutItem, useContainerWidth } from "react-grid-layout";

import { ChartGridStackedContext } from "../../behavior/chart-grid-stacked.ts";
import {
  CHART_GRID_COLUMNS,
  CHART_GRID_MARGIN_PX,
  CHART_GRID_MAX_ROW_SPAN,
  CHART_GRID_ROW_HEIGHT_PX,
  chartGridStacks,
  reflowSingleColumnStack,
  stackChartGridPlacements,
  type ChartGridPlacement,
} from "../../model/chart-grid.ts";

/**
 * The class a card's header carries to be its drag handle. Only this element
 * starts a move, so a chart body — an iframe, a Recharts surface with its own
 * pointer handling — is never mistaken for one.
 */
export const CHART_GRID_DRAG_HANDLE_CLASS = "chart-grid-drag-handle";

/** A card's persisted placement, as the grid library reads it. */
export const toLayoutItem = (placement: ChartGridPlacement): LayoutItem => ({
  i: placement.graphId,
  x: placement.gridColumn,
  y: placement.gridRow,
  w: placement.colSpan,
  h: placement.rowSpan,
  // One cell is the floor in each dimension; a resize past it stops there.
  minW: 1,
  minH: 1,
  maxW: CHART_GRID_COLUMNS,
  maxH: CHART_GRID_MAX_ROW_SPAN,
});

/** The grid library's placement, back in the shape the routers persist. */
export const fromLayoutItem = (item: LayoutItem): ChartGridPlacement => ({
  graphId: item.i,
  gridColumn: item.x,
  gridRow: item.y,
  colSpan: item.w,
  rowSpan: item.h,
});

const samePlacement = ({ a, b }: { a: ChartGridPlacement; b: ChartGridPlacement }): boolean =>
  a.graphId === b.graphId &&
  a.gridColumn === b.gridColumn &&
  a.gridRow === b.gridRow &&
  a.colSpan === b.colSpan &&
  a.rowSpan === b.rowSpan;

/**
 * True when two placement lists describe the same grid — used to skip a
 * commit for a drag that ended where it started.
 */
export const samePlacements = ({
  a,
  b,
}: {
  a: readonly ChartGridPlacement[];
  b: readonly ChartGridPlacement[];
}): boolean => {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((placement) => [placement.graphId, placement]));
  return a.every((placement) => {
    const other = byId.get(placement.graphId);
    return other !== undefined && samePlacement({ a: placement, b: other });
  });
};

export interface ChartGridProps {
  /** Where every card currently sits. Keyed to `children` by `graphId`. */
  placements: readonly ChartGridPlacement[];
  /**
   * Called once per finished drag or resize with the whole grid's new
   * placement, and only when something actually moved or changed size.
   * Absent on a read-only grid, whose cards neither move nor resize.
   */
  onPlacementsCommit?: (placements: ChartGridPlacement[]) => void;
  /** The card for one placement. */
  renderCard: (placement: ChartGridPlacement) => ReactNode;
  /**
   * The grid's width, when the caller already knows it. Measured from the
   * container otherwise — tests render without layout and pass it.
   */
  width?: number;
  /** The height of one grid row, where a surface uses a finer grid than the default. */
  rowHeightPx?: number;
  /** The fewest rows a resize may leave a card, where its content needs more than one. */
  minRowSpan?: number;
}

export function ChartGrid({
  placements,
  onPlacementsCommit,
  renderCard,
  width: fixedWidth,
  rowHeightPx = CHART_GRID_ROW_HEIGHT_PX,
  minRowSpan = 1,
}: ChartGridProps) {
  const { width: measuredWidth, containerRef, mounted } = useContainerWidth();
  const width = fixedWidth ?? measuredWidth;
  const stacked = chartGridStacks(width);
  // A narrow screen moving a stacked card would rewrite the desktop layout.
  const isEditable = onPlacementsCommit !== void 0 && !stacked;

  const commit = useCallback(
    (layout: Layout) => {
      // A gesture begun wide can end after the grid stacks; stacking is display-only.
      if (stacked) return;
      const next = layout.map(fromLayoutItem);
      if (samePlacements({ a: next, b: placements })) return;
      onPlacementsCommit?.(next);
    },
    [onPlacementsCommit, placements, stacked],
  );

  const shown = reflowSingleColumnStack(placements);
  const layout = (stacked ? stackChartGridPlacements(shown) : shown).map((placement) => ({
    ...toLayoutItem(placement),
    minH: minRowSpan,
  }));

  return (
    <ChartGridStackedContext.Provider value={stacked}>
      <Box
        ref={containerRef}
        width="100%"
        className="chart-grid"
        css={stacked ? { [`& .${CHART_GRID_DRAG_HANDLE_CLASS}`]: { cursor: "auto" } } : undefined}
      >
        {(mounted || fixedWidth !== undefined) && (
          <GridLayout
            width={width}
            layout={layout}
            gridConfig={{
              cols: CHART_GRID_COLUMNS,
              rowHeight: rowHeightPx,
              margin: [CHART_GRID_MARGIN_PX, CHART_GRID_MARGIN_PX],
              containerPadding: [0, 0],
            }}
            dragConfig={{ enabled: isEditable, handle: `.${CHART_GRID_DRAG_HANDLE_CLASS}` }}
            resizeConfig={{ enabled: isEditable, handles: ["se"] }}
            onDragStop={commit}
            onResizeStop={commit}
          >
            {placements.map((placement) => (
              <div key={placement.graphId} className="chart-grid-item">
                {renderCard(placement)}
              </div>
            ))}
          </GridLayout>
        )}
      </Box>
    </ChartGridStackedContext.Provider>
  );
}
