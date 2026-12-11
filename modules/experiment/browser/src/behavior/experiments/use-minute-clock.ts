import { nowInstant } from "@langwatch/time";
import { useSyncExternalStore } from "react";

const MINUTE_MS = 60_000;

/** The current minute, in epoch milliseconds, as read at the start of that minute. */
const minuteNow = () => Math.floor(nowInstant().epochMilliseconds / MINUTE_MS) * MINUTE_MS;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), MINUTE_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/**
 * The time, moving once a minute and shared by every row, so a run left untouched for five
 * minutes reads Stopped on an idle page.
 */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, minuteNow, minuteNow);
}
