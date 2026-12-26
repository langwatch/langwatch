import { markForeignText } from "./ai-sdk-error.ts";

const MAX_CAUSES = 8;

/** The sentences of an error and of the errors under it, which a log line writes together. */
function sentencesOf(error: Error): string[] {
  const sentences: string[] = [];
  let next: unknown = error;
  while (next instanceof Error && sentences.length < MAX_CAUSES) {
    sentences.push(next.message);
    next = next.cause;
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
