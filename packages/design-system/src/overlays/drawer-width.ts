/**
 * The width a reader dragged a resizable drawer to, remembered per `widthKey` in the store the
 * UI shell installs: the signed-in reader's localStorage keys, forgotten at sign-out (§10.2).
 */
import { useSyncExternalStore } from "react";

import { clampWidth } from "../components/layout/resize-handle.tsx";
import { useDrawerEndInset } from "./drawer-inset.ts";

/** The narrowest a resized drawer gets. */
export const DRAWER_MIN_WIDTH_PX = 360;
/** The share of the window a resized drawer may take, so the page behind stays in sight. */
export const DRAWER_MAX_VIEWPORT_SHARE = 0.9;
/** A wide-screen drawer floats 0.5rem off each side (`floatMargin`'s default). */
const FLOAT_MARGINS_PX = 16;
const KEY_PREFIX = "drawer-width:";

/** Web Storage's shape, so the shell can pass the reader's own store. */
export type DrawerWidthStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> & {
  /**
   * Calls `listener` when the store starts answering for someone else (a sign-in, a sign-out),
   * so one reader's drags are not served to the next. Returns the unsubscribe.
   */
  subscribe?: (listener: () => void) => () => void;
};

let storage: DrawerWidthStorage | undefined;
let unsubscribeStorage: (() => void) | undefined;
/** This tab's widths, so a drag works before, or without, a store to remember it in. */
const tabWidths = new Map<string, number | null>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function forgetTabWidths() {
  tabWidths.clear();
  notify();
}

/** Called by the UI shell; a new store, or a new reader behind it, starts from its own widths. */
export function setDrawerWidthStorage(port: DrawerWidthStorage | undefined): void {
  if (port === storage) return;
  unsubscribeStorage?.();
  storage = port;
  unsubscribeStorage = port?.subscribe?.(forgetTabWidths);
  forgetTabWidths();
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

/** `persist: false` moves the drawer for this tab only, as a drag does until it ends. */
function writeWidth({
  widthKey,
  width,
  persist,
}: {
  widthKey: string;
  width: number | null;
  persist: boolean;
}) {
  tabWidths.set(widthKey, width);
  if (persist) rememberWidth({ widthKey, width });
  notify();
}

function rememberWidth({ widthKey, width }: { widthKey: string; width: number | null }) {
  try {
    if (width === null) storage?.removeItem(KEY_PREFIX + widthKey);
    else storage?.setItem(KEY_PREFIX + widthKey, String(width));
  } catch {
    // A device that will not remember still resizes for this tab.
  }
}

/** A resizable drawer's width and the bounds a drag or an arrow key keeps it in. */
export interface DrawerWidth {
  /** The remembered width, inside `fit`; null keeps the drawer's default width. */
  width: number | null;
  min: number;
  /** The widest a drag goes: about 90% of the window. */
  max: number;
  /** The widest the drawer is drawn: the window less its margins and any docked panel. */
  fit: number;
  /** Moves the drawer for this tab without remembering it, for each step of a drag. */
  previewWidth: (width: number) => void;
  setWidth: (width: number) => void;
  /** Forgets the remembered width, so the drawer returns to its default. */
  reset: () => void;
}

/**
 * A drag stops at about 90vw (`max`); a drawer is drawn no wider than the window less its
 * margins (`fit`), the cap its default size already has. Neither goes under a docked `inset`.
 */
export function drawerWidthBounds({ viewport, inset }: { viewport: number; inset: number }) {
  const fit = Math.max(DRAWER_MIN_WIDTH_PX, Math.round(viewport - FLOAT_MARGINS_PX - inset));
  const share = Math.max(DRAWER_MIN_WIDTH_PX, Math.round(viewport * DRAWER_MAX_VIEWPORT_SHARE));
  return { min: DRAWER_MIN_WIDTH_PX, max: Math.min(share, fit), fit };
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
    width: stored === null ? null : clampWidth({ width: stored, min: bounds.min, max: bounds.fit }),
    ...bounds,
    previewWidth: (width) => {
      if (widthKey) writeWidth({ widthKey, width, persist: false });
    },
    setWidth: (width) => {
      if (widthKey) writeWidth({ widthKey, width, persist: true });
    },
    reset: () => {
      if (widthKey) writeWidth({ widthKey, width: null, persist: true });
    },
  };
}

/**
 * The width the drawer under `widthKey` is drawn at: the width the reader resized it to, or its
 * `defaultWidth` (px) capped, as the drawer's own size is, by the room a docked panel leaves.
 * For content that lays itself out to the drawer rather than the window.
 */
export function useDrawnDrawerWidth({
  widthKey,
  defaultWidth,
}: {
  widthKey: string;
  defaultWidth: number;
}): number {
  const { width, fit } = useDrawerWidth({ widthKey, inset: useDrawerEndInset() });
  return width ?? Math.min(defaultWidth, fit);
}

/** The content's width props for a remembered width; a phone sheet still fills the screen. */
export function drawerWidthStyle(width: number | null) {
  if (width === null) return {};
  return {
    width: { base: "100%", md: `${width}px` },
    maxWidth: { base: "100%", md: "none" },
  };
}
