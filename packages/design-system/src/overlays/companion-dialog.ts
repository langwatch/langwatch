import { useSyncExternalStore } from "react";

/** Marks a panel that stays usable beside a companion dialog, such as an assistant. */
export const DIALOG_COMPANION_ATTR = "data-lw-dialog-companion";

let openCompanionDialogs = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** A companion dialog calls this while open; the returned function unregisters it. */
export function registerCompanionDialog(): () => void {
  openCompanionDialogs += 1;
  notify();
  return () => {
    openCompanionDialogs -= 1;
    notify();
  };
}

/** Whether a companion dialog is open: a companion panel then lifts above its backdrop. */
export function useCompanionDialogOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => openCompanionDialogs > 0,
    () => false,
  );
}

/**
 * The narrowest room a companion dialog keeps beside a docked panel: the `sm` dialog width
 * (28rem) plus the 2rem viewport margin its width cap holds back, at a 16px root.
 */
export const COMPANION_DIALOG_MIN_ROOM_PX = 480;

function subscribeToResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/**
 * A docked panel's end inset: `defaultInsetPx` with no companion dialog open; while one is,
 * `panelInsetPx` capped so the dialog keeps `COMPANION_DIALOG_MIN_ROOM_PX` as the window resizes,
 * never below the panel's rendered width (up to `defaultInsetPx`), so the dialog sits beside it.
 */
export function useCompanionDialogEndInset({
  panelWidthPx,
  panelInsetPx,
  defaultInsetPx,
}: {
  /** The width the panel renders at right now. */
  panelWidthPx: number;
  /** That width plus whatever gap the panel keeps from the page. */
  panelInsetPx: number;
  defaultInsetPx: number;
}): number {
  const open = useCompanionDialogOpen();
  // Only an open dialog follows the window, so a resize re-renders nothing while none is open.
  const viewportWidthPx = useSyncExternalStore(
    subscribeToResize,
    () => (open ? window.innerWidth : 0),
    () => 0,
  );
  if (!open) return defaultInsetPx;
  const roomCapPx = viewportWidthPx - COMPANION_DIALOG_MIN_ROOM_PX;
  // A panel past the cap is held at its minimum width on a small window, so the dialog sits beside
  // it, not under it; a width over the default (not yet narrowed) still yields to the cap.
  const floorPx = Math.min(panelWidthPx, defaultInsetPx);
  return Math.max(floorPx, Math.min(panelInsetPx, roomCapPx));
}

/** Whether an event target sits inside a companion panel. */
export function isInDialogCompanion(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${DIALOG_COMPANION_ATTR}]`) !== null;
}
