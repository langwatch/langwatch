/**
 * The width a reader dragged a resizable drawer to, remembered per `widthKey` in the store the
 * UI shell installs: the signed-in reader's localStorage keys, forgotten at sign-out (§10.2).
 */
import { useSyncExternalStore } from "react";

import { clampWidth } from "../components/layout/resize-handle.tsx";

/** The narrowest a resized drawer gets. */
export const DRAWER_MIN_WIDTH_PX = 360;
/** The share of the window a resized drawer may take, so the page behind stays in sight. */
export const DRAWER_MAX_VIEWPORT_SHARE = 0.9;
/** A wide-screen drawer floats 0.5rem off each side (`floatMargin`'s default). */
const FLOAT_MARGINS_PX = 16;
const KEY_PREFIX = "drawer-width:";

/** Web Storage's shape, so the shell can pass the reader's own store. */
export type DrawerWidthStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

let storage: DrawerWidthStorage | undefined;
/** This tab's widths, so a drag works before, or without, a store to remember it in. */
const tabWidths = new Map<string, number | null>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** Called by the UI shell; a new store starts from what it remembers. */
export function setDrawerWidthStorage(port: DrawerWidthStorage | undefined): void {
  if (port === storage) return;
  storage = port;
  tabWidths.clear();
  notify();
}

function subscribeToWidths(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function subscribeToViewport(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

function subscribeToNothing() {
  return () => undefined;
}

function readWidth(widthKey: string | undefined): number | null {
  if (!widthKey) return null;
  if (tabWidths.has(widthKey)) return tabWidths.get(widthKey) ?? null;
  try {
    const raw = storage?.getItem(KEY_PREFIX + widthKey) ?? null;
    const width = Number(raw);
    return raw !== null && Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

function writeWidth({ widthKey, width }: { widthKey: string; width: number | null }) {
  tabWidths.set(widthKey, width);
  try {
    if (width === null) storage?.removeItem(KEY_PREFIX + widthKey);
    else storage?.setItem(KEY_PREFIX + widthKey, String(width));
  } catch {
    // A device that will not remember still resizes for this tab.
  }
  notify();
}

/** A resizable drawer's width and the bounds a drag or an arrow key keeps it in. */
export interface DrawerWidth {
  /** The remembered width, inside today's bounds; null keeps the drawer's default width. */
  width: number | null;
  min: number;
  max: number;
  setWidth: (width: number) => void;
  /** Forgets the remembered width, so the drawer returns to its default. */
  reset: () => void;
}

/** The widest a drawer may be: about 90vw, and never under a docked panel's `inset`. */
export function drawerWidthBounds({ viewport, inset }: { viewport: number; inset: number }) {
  const max = Math.round(
    Math.min(viewport * DRAWER_MAX_VIEWPORT_SHARE, viewport - FLOAT_MARGINS_PX - inset),
  );
  return { min: DRAWER_MIN_WIDTH_PX, max: Math.max(DRAWER_MIN_WIDTH_PX, max) };
}

/**
 * The width remembered under `widthKey`. Without a key it is always null and the hook
 * subscribes to nothing, so a drawer that does not opt in never re-renders for it.
 */
export function useDrawerWidth({
  widthKey,
  inset,
}: {
  widthKey?: string;
  inset: number;
}): DrawerWidth {
  const stored = useSyncExternalStore(
    subscribeToWidths,
    () => readWidth(widthKey),
    () => null,
  );
  const viewport = useSyncExternalStore(
    widthKey ? subscribeToViewport : subscribeToNothing,
    () => (widthKey ? window.innerWidth : 0),
    () => 0,
  );
  const bounds = drawerWidthBounds({ viewport, inset });
  return {
    width: stored === null ? null : clampWidth({ width: stored, ...bounds }),
    ...bounds,
    setWidth: (width) => {
      if (widthKey) writeWidth({ widthKey, width });
    },
    reset: () => {
      if (widthKey) writeWidth({ widthKey, width: null });
    },
  };
}

/** The content's width props for a remembered width; a phone sheet still fills the screen. */
export function drawerWidthStyle(width: number | null) {
  if (width === null) return {};
  return {
    width: { base: "100%", md: `${width}px` },
    maxWidth: { base: "100%", md: "none" },
  };
}
