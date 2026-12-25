import {
  STAFF_ACCESS_LOG_LIMITS,
  StaffFunctionBadInputError,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

const limits = STAFF_ACCESS_LOG_LIMITS;

/** Whole buckets, in unix seconds. */
export type LogWindow = Readonly<{
  startSeconds: number;
  endSeconds: number;
  stepSeconds: number;
}>;

/**
 * The range asked for, widened to whole buckets: the log reader counts whole ones only.
 * @throws {StaffFunctionBadInputError} for a range that is empty, too wide, too old or not past
 */
export function logWindowOf({
  since,
  until,
  stepSeconds = limits.defaultStepSeconds,
  at,
}: {
  since: string;
  until?: string | undefined;
  stepSeconds?: number | undefined;
  at: Instant;
}): LogWindow {
  const nowSeconds = at.epochMilliseconds / 1000;
  const start = secondsOf(since);
  const end = until === undefined ? nowSeconds : secondsOf(until);
  const refuse = (issue: string): never => {
    throw new StaffFunctionBadInputError({ issues: [issue] });
  };
  if (end <= start) refuse("until must be after since");
  if (end > nowSeconds) refuse("until must not be in the future");
  if (end - start > limits.maxRangeSeconds) refuse("the range spans at most 7 days");
  if (start < nowSeconds - limits.maxAgeSeconds) refuse("since must be at most 90 days ago");
  const window = {
    startSeconds: Math.floor(start / stepSeconds) * stepSeconds,
    endSeconds: Math.ceil(end / stepSeconds) * stepSeconds,
    stepSeconds,
  };
  if ((window.endSeconds - window.startSeconds) / stepSeconds > limits.maxBuckets) {
    refuse(`the range holds at most ${limits.maxBuckets} buckets, so ask a longer stepSeconds`);
  }
  return window;
}

function secondsOf(iso: string): number {
  return Temporal.Instant.from(iso).epochMilliseconds / 1000;
}
