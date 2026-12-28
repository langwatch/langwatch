/**
 * How long a provider's refusal asks to wait before the call is sent again.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { nowInstant, toEpochMs } from "@langwatch/time";

/**
 * A `Retry-After` in whole ms, whether it names seconds or a date (a past one is no wait), or
 * `otherwiseMs` when it names neither.
 */
export function instantEvalRetryAfterMsOf({
  header,
  otherwiseMs = 0,
  nowMs = nowInstant().epochMilliseconds,
}: {
  header: string | null;
  otherwiseMs?: number;
  nowMs?: number;
}): number {
  if (header === null) return otherwiseMs;
  const seconds = Number.parseFloat(header);
  if (Number.isFinite(seconds)) return seconds >= 0 ? Math.ceil(seconds * 1_000) : otherwiseMs;
  const atMs = toEpochMs(header);
  return Number.isFinite(atMs) ? Math.max(0, atMs - nowMs) : otherwiseMs;
}
