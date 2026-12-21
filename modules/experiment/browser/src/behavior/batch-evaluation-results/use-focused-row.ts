/**
 * Takes the results table to a row another part of the page asked for, such as a dot on the
 * metrics strip, and highlights that row for a moment.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 */
import { useEffect, useRef, useState } from "react";

/** A new object on every ask, so asking for the same row twice still scrolls and flashes. */
export type RowFocusRequest = Readonly<{ rowIndex: number }>;

const HIGHLIGHT_MS = 2000;
const MAX_REVEAL_FRAMES = 30;

/** Waits for a virtualised row to mount, then scrolls the page and the table so it is in view. */
const revealRow = ({
  container,
  rowIndex,
}: {
  container: HTMLElement;
  rowIndex: number;
}): (() => void) => {
  let frames = 0;
  let frame = 0;
  const reveal = () => {
    if (!container.isConnected) return;
    const row = container.querySelector(`tr[data-row-index="${rowIndex}"]`);
    if (row) {
      row.scrollIntoView?.({ block: "center", behavior: "smooth" });
      return;
    }
    frames++;
    if (frames < MAX_REVEAL_FRAMES) frame = requestAnimationFrame(reveal);
  };
  frame = requestAnimationFrame(reveal);
  return () => cancelAnimationFrame(frame);
};

export const useFocusedRow = ({
  request,
  rows,
  scrollToPosition,
  container,
  onRowHidden,
  onHandled,
}: {
  request: RowFocusRequest | null | undefined;
  /** The rows the table shows, in the order it shows them. */
  rows: readonly Readonly<{ index: number }>[];
  scrollToPosition: (position: number) => void;
  container: HTMLElement | null;
  /** Shows a row the filters hide; the ask is tried again once with the new rows. */
  onRowHidden?: () => void;
  /** The ask is done with, so its owner can drop it and a remounted table does not repeat it. */
  onHandled?: () => void;
}): number | null => {
  const [highlighted, setHighlighted] = useState<RowFocusRequest | null>(null);
  const handled = useRef<RowFocusRequest | null>(null);
  const unhid = useRef<RowFocusRequest | null>(null);
  const cancelReveal = useRef<(() => void) | null>(null);

  // Each ask is handled once: a live run's new rows re-run this without scrolling again.
  useEffect(() => {
    if (!request || !container || handled.current === request) return;
    const position = rows.findIndex((row) => row.index === request.rowIndex);
    if (position < 0 && onRowHidden && unhid.current !== request) {
      unhid.current = request;
      onRowHidden();
      return;
    }
    handled.current = request;
    onHandled?.();
    if (position < 0) return;
    scrollToPosition(position);
    setHighlighted(request);
    cancelReveal.current?.();
    cancelReveal.current = revealRow({ container, rowIndex: request.rowIndex });
  }, [request, rows, scrollToPosition, container, onRowHidden, onHandled]);

  useEffect(() => () => cancelReveal.current?.(), []);

  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  return highlighted?.rowIndex ?? null;
};
