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
 * The end inset a docked panel yields: while a companion dialog is open, the room the panel
 * holds (`panelInsetPx`), capped so the dialog keeps `COMPANION_DIALOG_MIN_ROOM_PX` of the
 * viewport as it resizes, and never below `defaultInsetPx`; with none open, `defaultInsetPx`.
 */
export function useCompanionDialogEndInset({
  panelInsetPx,
  defaultInsetPx,
}: {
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
  return Math.max(defaultInsetPx, Math.min(panelInsetPx, roomCapPx));
}

/** Whether an event target sits inside a companion panel. */
export function isInDialogCompanion(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${DIALOG_COMPANION_ATTR}]`) !== null;
}
