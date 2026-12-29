/**
 * What a board's widgets read for this reader where they name no project, whether they run at all,
 * and the warning before a board reading my own coding agents is shared (ADR-004).
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { DashboardScope } from "@langwatch/dashboard-contract";

import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import type { DataFromReading } from "../model/board-data-from.ts";
import type { BoardWidget } from "../model/board-widgets.ts";
import { boardStage, widgetRefusal } from "../model/widget-refusal.ts";
import { type useBoardDataFrom, useShareDataWarning } from "./use-board-data-from.ts";
import { useBoardFromTemplate } from "./use-board-from-template.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/**
 * The readings an empty board still shows its empty view beside; any other says why in its place.
 * An allowlist, so a reading added later hides the empty view until it is named here.
 */
const SHOWS_EMPTY: readonly DataFromReading["kind"][] = ["reads", "waiting", "failed"];

/**
 * What the board's widgets read for this reader where they name no project, its share warning, and
 * the copy on my own coding agents offered where they read nothing of mine.
 */
export function useBoardReads({
  board,
  dataFrom,
  boardWidgets,
  canEdit,
  pickScope,
  existingNames,
}: {
  board: SavedBoard;
  dataFrom: ReturnType<typeof useBoardDataFrom>;
  boardWidgets: { status: "pending" | "error" | "success"; widgets: readonly BoardWidget[] };
  canEdit: boolean;
  pickScope: (to: DashboardScope) => void;
  existingNames: readonly string[];
}) {
  const host = useAnalyticsHost();
  const shareWarning = useShareDataWarning({ dataFrom: dataFrom.current, pickScope });
  const copies = useBoardFromTemplate();
  const { reading } = dataFrom;
  const mine = { kind: "coding-agents", userId: host.userId() ?? "" } as const;
  const { showsWidgets, explains, isPartial } = boardStage({
    reading,
    widgets: boardWidgets.status === "success" ? boardWidgets.widgets : void 0,
  });
  return {
    shareWarning,
    /** Handed to every card and the editor, so none runs what the widget would not read. */
    source: { reading, isSaved: !!board.dataFrom, needsProject: board.homeProduct === null },
    showsWidgets,
    /** Why widgets are missing: all of them, or with `isPartial` those the source refuses. */
    explained: { reading: explains, isPartial },
    refusalOf: (widget: BoardWidget) => widgetRefusal({ reading, widget }),
    // On a combined project a widget added or edited would never be drawn.
    mayEditWidgets: canEdit && reading?.kind !== "aggregate",
    // An empty board runs nothing, so it never waits on Data from, nor hides when that fails.
    showsEmpty: reading === void 0 || SHOWS_EMPTY.includes(reading.kind),
    isDuplicating: copies.creatingId !== void 0,
    duplicateMine: () =>
      void copies.duplicateBoard({ board, existingNames, asMine: { dataFrom: mine } }),
  };
}
