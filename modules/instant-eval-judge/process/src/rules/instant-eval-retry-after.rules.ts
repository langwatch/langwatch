/**
 * How long a provider's refusal asks to wait before the call is sent again.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

/** A `Retry-After` in whole ms, or `otherwiseMs` when it names no number of seconds. */
export function instantEvalRetryAfterMsOf({
  header,
  otherwiseMs = 0,
}: {
  header: string | null;
  otherwiseMs?: number;
}): number {
  const seconds = header === null ? Number.NaN : Number.parseFloat(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1_000) : otherwiseMs;
}
