import { useDrawnDrawerWidth } from "@langwatch/design-system/drawer";
import { useCallback, useEffect, useRef, useState } from "react";

import type { CellPosition } from "../../../model/dataset-table-context.tsx";
import type { EditorRecord } from "../../use-dataset-editor-store.ts";

type Crossing = { edge: "first" | "last"; from: readonly EditorRecord[]; fromPage: number };
type Direction = "previous" | "next";
type Step = { kind: "row"; id: string } | { kind: "page"; page: number; edge: "first" | "last" };

/** Where previous or next leads from the open row: a neighbour, a neighbouring page, or nowhere. */
const stepFrom = ({
  direction,
  index,
  records,
  currentPage,
  pageCount,
}: {
  direction: Direction;
  index: number;
  records: readonly EditorRecord[];
  currentPage: number;
  pageCount: number;
}): Step | undefined => {
  if (index === -1) return undefined;
  const delta = direction === "previous" ? -1 : 1;
  const neighbour = records[index + delta];
  if (neighbour) return { kind: "row", id: neighbour.id };
  const page = currentPage + delta;
  if (page < 1 || page > pageCount) return undefined;
  return { kind: "page", page, edge: direction === "previous" ? "last" : "first" };
};

type Settled = { action: "keep" } | { action: "set"; id: string | undefined };

/** What a settled read does to the open row: wait for a crossing, move into it, or close. */
const settleOpenRow = ({
  crossing,
  records,
  index,
}: {
  crossing: Crossing | undefined;
  records: readonly EditorRecord[];
  index: number;
}): Settled => {
  if (!crossing) return index === -1 ? { action: "set", id: undefined } : { action: "keep" };
  // The store still holds the page being left; the crossed page lands on the next render.
  if (records === crossing.from) return { action: "keep" };
  const target = crossing.edge === "first" ? records[0] : records[records.length - 1];
  return { action: "set", id: target?.id };
};

const positionOf = ({
  index,
  page,
  pageSize,
}: {
  index: number;
  page: number;
  pageSize: number;
}) => (index === -1 ? undefined : (page - 1) * pageSize + index + 1);

function returnToCrossingPage({
  crossing,
  setPage,
}: {
  crossing: { current: Crossing | undefined };
  setPage: (page: number) => void;
}) {
  const from = crossing.current?.fromPage;
  if (from !== undefined) setPage(from);
}

/** What the panel's title says about a read: its page and size, its total, whether narrowed. */
type ShownRead = { page: number; pageSize: number; total: number; isNarrowed: boolean };

/** The read the rows on screen came from: the last settled one while the next loads or fails. */
export function useShownRead({
  read,
  holdingPreviousData,
  hasFailed,
}: {
  read: ShownRead;
  holdingPreviousData: boolean;
  hasFailed: boolean;
}): ShownRead {
  const shown = useRef(read);
  if (!holdingPreviousData && !hasFailed) shown.current = read;
  return shown.current;
}

/** A failed read leaves the old page's records in the store; stop waiting for the new ones. */
function useEndCrossingOnFailure({
  hasFailed,
  isCrossing,
  endCrossing,
  returnToPage,
  failedCrossing,
}: {
  hasFailed: boolean;
  isCrossing: boolean;
  endCrossing: () => void;
  returnToPage: () => void;
  /** Set while the failure belongs to a crossing, so the settle effect keeps the panel open. */
  failedCrossing: { current: boolean };
}) {
  useEffect(() => {
    if (!hasFailed || !isCrossing) return;
    failedCrossing.current = true;
    // The store still holds the page left, so the page counter goes back to it.
    returnToPage();
    endCrossing();
  }, [hasFailed, isCrossing, endCrossing, returnToPage, failedCrossing]);
}

/** Applies what a settled read means for the open row: keep, follow a crossing, or close. */
function useSettleOpenRow({
  openId,
  isSettled,
  hasFailed,
  records,
  index,
  crossing,
  failedCrossing,
  endCrossing,
  setOpenId,
}: {
  openId: string | undefined;
  isSettled: boolean;
  hasFailed: boolean;
  records: readonly EditorRecord[];
  index: number;
  crossing: { current: Crossing | undefined };
  failedCrossing: { current: boolean };
  endCrossing: () => void;
  setOpenId: (id: string | undefined) => void;
}) {
  useEffect(() => {
    if (openId === undefined || !isSettled) return;
    if (!hasFailed) failedCrossing.current = false;
    // The page left comes back once its read lands; until then keep the row the panel was on.
    if (failedCrossing.current && hasFailed && !crossing.current) return;
    const outcome = settleOpenRow({ crossing: crossing.current, records, index });
    if (outcome.action === "keep") return;
    endCrossing();
    setOpenId(outcome.id);
  }, [
    openId,
    isSettled,
    hasFailed,
    records,
    index,
    crossing,
    failedCrossing,
    endCrossing,
    setOpenId,
  ]);
}

/**
 * The row the side panel shows. Holds the record id, not its index, so the panel follows the row
 * through edits and reads the live store; closes when a settled read no longer holds that row.
 * Previous and next cross to the neighbouring page and open its first or last row once it loads.
 */
export function useOpenRow({
  records,
  isSettled,
  hasFailed,
  currentPage,
  shownPage,
  pageCount,
  pageSize,
  hasPendingWrites,
  setPage,
  clearRowSelection,
}: {
  records: readonly EditorRecord[];
  /** The read for the page on screen has settled. */
  isSettled: boolean;
  /** The read for the page on screen failed, so the crossing will never land. */
  hasFailed: boolean;
  currentPage: number;
  /** The page the records on screen came from: the old one while the next loads. */
  shownPage: number;
  pageCount: number;
  pageSize: number;
  hasPendingWrites: boolean;
  setPage: (page: number) => void;
  clearRowSelection: () => void;
}) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const crossing = useRef<Crossing | undefined>(undefined);
  const [isCrossing, setIsCrossing] = useState(false);

  const index = records.findIndex((record) => record.id === openId);

  const endCrossing = useCallback(() => {
    crossing.current = undefined;
    setIsCrossing(false);
  }, []);
  const close = useCallback(() => {
    endCrossing();
    setOpenId(undefined);
  }, [endCrossing]);

  const returnToPage = useCallback(() => returnToCrossingPage({ crossing, setPage }), [setPage]);
  const failedCrossing = useRef(false);
  useEndCrossingOnFailure({ hasFailed, isCrossing, endCrossing, returnToPage, failedCrossing });

  useSettleOpenRow({
    openId,
    isSettled,
    hasFailed,
    records,
    index,
    crossing,
    failedCrossing,
    endCrossing,
    setOpenId,
  });

  const stepOf = (direction: Direction): Step | undefined => {
    const step = stepFrom({ direction, index, records, currentPage, pageCount });
    // A page change reloads the store, which would strand an edit still being saved. While
    // another read is pending, `currentPage` is the one asked for, not the one on screen.
    const blocked = step?.kind === "page" && (hasPendingWrites || !isSettled);
    return isCrossing || blocked ? undefined : step;
  };
  const move = (direction: Direction) => {
    const step = stepOf(direction);
    if (step?.kind === "row") {
      setOpenId(step.id);
    } else if (step) {
      crossing.current = { edge: step.edge, from: records, fromPage: currentPage };
      setIsCrossing(true);
      clearRowSelection();
      setPage(step.page);
    }
  };

  return {
    openId,
    openRowIndex: index === -1 ? undefined : index,
    /** 1-based place among everything the read covers. */
    position: positionOf({
      index,
      pageSize,
      // While crossing, the records are still the page being left.
      page: crossing.current?.fromPage ?? shownPage,
    }),
    record: records[index],
    isCrossing,
    canPrevious: stepOf("previous") !== undefined,
    canNext: stepOf("next") !== undefined,
    open: setOpenId,
    close,
    previous: () => move("previous"),
    next: () => move("next"),
  };
}

/** The first column: the checkbox, with the open-row button beside it on the dataset page. */
export const CHECKBOX_WIDTH_PX = 36;
export const CHECKBOX_WITH_OPEN_WIDTH_PX = 64;

/** The width the row panel is drawn at, so the grid can leave that much room at its end. */
export const ROW_PANEL_WIDTH_KEY = "dataset-row";
const ROW_PANEL_DEFAULT_WIDTH_PX = 448;

/**
 * The row panel's wiring to the grid: opening by button or Shift+Enter, the panel following a
 * cell selected in another row, and the room the open panel takes at the end of the grid.
 */
export function useRowPanel({
  enabled,
  getRecords,
  setSelectedCell,
  ...read
}: Parameters<typeof useOpenRow>[0] & {
  enabled: boolean;
  /** The live records, read when a row is opened so the callback stays one identity. */
  getRecords: () => readonly EditorRecord[];
  setSelectedCell: (cell: CellPosition | undefined) => void;
}) {
  const row = useOpenRow(read);
  const { open, openId } = row;

  const openRowAt = useCallback(
    (rowIndex: number) => {
      const id = getRecords()[rowIndex]?.id;
      if (id !== undefined) open(id);
    },
    [getRecords, open],
  );

  // The button's row need not hold the selected cell, so drop it: the grid's key handler
  // would otherwise stay armed for a cell in another row.
  const openRowFromButton = useCallback(
    (rowIndex: number) => {
      setSelectedCell(undefined);
      openRowAt(rowIndex);
    },
    [openRowAt, setSelectedCell],
  );

  // While the panel is open, a cell selected in another row moves it to that row.
  const selectCell = useCallback(
    (cell: CellPosition | undefined) => {
      setSelectedCell(cell);
      if (!cell || openId === undefined) return;
      const id = getRecords()[cell.row]?.id;
      if (id !== undefined && id !== openId) open(id);
    },
    [getRecords, open, openId, setSelectedCell],
  );

  const panelWidth = useDrawnDrawerWidth({
    widthKey: ROW_PANEL_WIDTH_KEY,
    defaultWidth: ROW_PANEL_DEFAULT_WIDTH_PX,
  });

  return {
    ...row,
    isEnabled: enabled,
    /** Opens a row by its index; absent when the tools are off, so the grid draws no button. */
    onOpenRow: enabled ? openRowAt : undefined,
    /** The same, for the row's own button: it also clears the selected cell. */
    onOpenRowFromButton: enabled ? openRowFromButton : undefined,
    firstColumnWidth: enabled ? CHECKBOX_WITH_OPEN_WIDTH_PX : CHECKBOX_WIDTH_PX,
    selectCell,
    /** Pixels to keep clear at the grid's end while the panel is open, from `md` up. */
    reservedWidth: enabled && row.record ? panelWidth : 0,
  };
}
