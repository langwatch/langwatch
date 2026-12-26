import { markForeignText } from "./ai-sdk-error.ts";

/** What a log line writes under an error: its cause, a handled error's reasons, an aggregate's. */
function errorsUnder(error: Error): unknown[] {
  const reasons = "reasons" in error && Array.isArray(error.reasons) ? error.reasons : [];
  const errors = "errors" in error && Array.isArray(error.errors) ? error.errors : [];
  return [error.cause, ...reasons, ...errors];
}

/** The stack above its first frame: the message the error was made with, whatever it says now. */
function stackHeading({ stack = "" }: Error): string {
  const lines = stack.split("\n");
  const firstFrame = lines.findIndex(
    (line, index) => index > 0 && line.trimStart().startsWith("at "),
  );

  return firstFrame === -1 ? stack : lines.slice(0, firstFrame).join("\n");
}

/** The message and stack heading of an error and of every error under it. */
function textsOf(error: Error): string[] {
  const seen = new Set<unknown>([error]);
  const texts: string[] = [];
  for (const next of seen) {
    if (typeof next === "string") texts.push(next);
    if (!(next instanceof Error)) continue;
    texts.push(next.message, stackHeading(next));
    for (const under of errorsUnder(next)) seen.add(under);
  }
  return texts;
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

  return textsOf(error).some(holds) ? markForeignText(error) : error;
}
