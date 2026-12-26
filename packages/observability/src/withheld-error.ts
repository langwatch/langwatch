import { markForeignText } from "./ai-sdk-error.ts";

/** What a log line writes under an error: its cause, a handled error's reasons, an aggregate's. */
function errorsUnder(error: Error): unknown[] {
  const reasons = "reasons" in error && Array.isArray(error.reasons) ? error.reasons : [];
  const errors = "errors" in error && Array.isArray(error.errors) ? error.errors : [];
  return [error.cause, ...reasons, ...errors];
}

/** The sentences of an error and of every error under it. */
function sentencesOf(error: Error): string[] {
  const seen = new Set<unknown>([error]);
  const sentences: string[] = [];
  for (const next of seen) {
    if (typeof next === "string") sentences.push(next);
    if (!(next instanceof Error)) continue;
    sentences.push(next.message);
    for (const under of errorsUnder(next)) seen.add(under);
  }
  return sentences;
}

/**
 * What a log line is given for a thrown value: the error, marked so the log drops its text where
 * `holds` finds some that must not be logged. A value that is no error is always withheld.
 * @see specs/observability/ai-error-content.feature
 */
export function withholdWhere({
  error,
  holds,
}: {
  error: unknown;
  holds: (text: string) => boolean;
}): Error {
  if (!(error instanceof Error)) return markForeignText(new Error(String(error)));

  return sentencesOf(error).some(holds) ? markForeignText(error) : error;
}
