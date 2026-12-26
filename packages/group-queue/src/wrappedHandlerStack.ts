import { errorFacts } from "@langwatch/observability";

/** Where a wrapped handler error was thrown, as frames: a stack's first line is the message. */
export function wrappedHandlerStack(lastError: Error | undefined): string | undefined {
  return lastError?.cause instanceof Error ? errorFacts(lastError.cause).stack : undefined;
}
