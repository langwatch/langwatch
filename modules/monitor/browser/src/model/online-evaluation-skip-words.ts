/**
 * Plain words for a skip the judge stored by its code ("Instant Evals skipped this evaluation:
 * nothing_to_judge"), so no page shows the code itself.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

const SKIP_REASON_WORDS: ReadonlyMap<string, string> = new Map([
  ["nothing_to_judge", "nothing to judge"],
  ["classifier_input_too_large", "too long to judge"],
  ["guardrail_stream_chunk", "only part of a streamed reply"],
]);

/** A stored skip text in plain words, when it names a skip we know; null otherwise. */
export function skipReasonWordsOf(message: string | null | undefined): string | null {
  const code = message?.match(/skipped this evaluation: ([a-z_]+)\s*$/)?.[1];
  return code ? (SKIP_REASON_WORDS.get(code) ?? null) : null;
}

/** A reason row's text: the plain words, capitalised, or the stored text as it was written. */
export function reasonTextOf(message: string): string {
  const words = skipReasonWordsOf(message);
  if (!words) return message;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
