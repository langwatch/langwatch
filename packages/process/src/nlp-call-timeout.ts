/**
 * How long the caller of the NLP engine waits for the whole answer, as it travels on the wire.
 * The engine answers a run that gets no turn in half of it, before the caller gives up.
 * @see specs/nlp-go/code-block.feature
 */
export const NLP_CALL_TIMEOUT_HEADER = "X-LangWatch-Timeout-Ms";

/** The header for one engine request, in whole milliseconds; none when it has no deadline. */
export function nlpCallTimeoutHeaders({
  timeoutMs,
}: {
  timeoutMs: number | undefined;
}): Record<string, string> {
  if (timeoutMs === undefined) return {};

  return { [NLP_CALL_TIMEOUT_HEADER]: String(Math.floor(timeoutMs)) };
}

/** Which code runs start first in the engine: one marked `background` lets the others pass. */
export const NLP_RUN_PRIORITY_HEADER = "X-LangWatch-Run-Priority";

/** The header for a run nobody waits for; none for any other, which an older engine never reads. */
export function nlpRunPriorityHeaders({
  isBackground,
}: {
  isBackground: boolean | undefined;
}): Record<string, string> {
  return isBackground ? { [NLP_RUN_PRIORITY_HEADER]: "background" } : {};
}
