import { nowInstant } from "@langwatch/time";
import { useEffect, useState } from "react";

/** The longest wait between two reads, so words that name a day or an hour follow the clock. */
const LONGEST_WAIT_MS = 60 * 60 * 1000;

const readClock = () => nowInstant().epochMilliseconds;

/** The current time, read again when `until` passes; nothing waits once it has, or without one. */
export function useNowUntil({ until }: { until: number | null | undefined }): number {
  const [now, setNow] = useState(readClock);
  useEffect(() => setNow(readClock()), [until]);
  useEffect(() => {
    if (until == null || until <= now) return;
    const waitMs = Math.min(until - now, LONGEST_WAIT_MS);
    const timer = setTimeout(() => setNow(readClock()), waitMs);
    return () => clearTimeout(timer);
  }, [until, now]);
  return now;
}
