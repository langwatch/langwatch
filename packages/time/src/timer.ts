/** A length of time as a timer takes it: whole milliseconds, at least one. */
export function wholeTimerMs(ms: number): number {
  return Math.max(1, Math.floor(ms));
}
