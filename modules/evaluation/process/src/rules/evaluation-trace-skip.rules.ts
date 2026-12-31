import type { Trace } from "@langwatch/trace-contract";

/**
 * Why a trace is not evaluated at all, none for one that is. A conversation check without a
 * thread_id has nothing to group: the online pipeline drops this skip, so it stays cheap.
 */
export function traceSkipDetailsOf({
  trace,
  isThreadLevel,
}: {
  trace: Pick<Trace, "error" | "input" | "output" | "metadata">;
  isThreadLevel: boolean;
}): string[] {
  if (trace.error && !trace.input && !trace.output) return ["Cannot evaluate trace with errors"];
  if (isThreadLevel && !trace.metadata?.thread_id) {
    return ["Trace has no thread_id for thread-based evaluation"];
  }
  return [];
}
