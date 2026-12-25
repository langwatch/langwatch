import { nowInstant } from "@langwatch/time";
import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let lastTick = nowInstant().epochMilliseconds;

function subscribe(listener: () => void) {
  if (listeners.size === 0) lastTick = nowInstant().epochMilliseconds;
  listeners.add(listener);
  timer ??= setInterval(() => {
    lastTick = nowInstant().epochMilliseconds;
    listeners.forEach((notify) => notify());
  }, MINUTE_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const snapshot = () => lastTick;

/**
 * The time as read at the last minute tick, shared by every row, so a run left untouched for five
 * minutes reads Stopped on an idle page without a per-row timer.
 */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
