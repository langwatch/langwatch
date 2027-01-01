import { nowInstant } from "@langwatch/time";
import { firstUsableAnchor, type TraceSummaryData } from "@langwatch/trace-contract";

/** The four numbers a `trace_summaries` row holds as whole numbers. */
export function wholeNumbersAsStored(
  state: TraceSummaryData,
): Pick<
  TraceSummaryData,
  "totalDurationMs" | "timeToFirstTokenMs" | "timeToLastTokenMs" | "tokensPerSecond"
> {
  const whole = (value: number | null) => (value === null ? null : Math.round(value));
  return {
    totalDurationMs: Math.round(state.totalDurationMs),
    timeToFirstTokenMs: whole(state.timeToFirstTokenMs ?? null),
    timeToLastTokenMs: whole(state.timeToLastTokenMs ?? null),
    tokensPerSecond: whole(state.tokensPerSecond ?? null),
  };
}

/** The time a row is filed under: the frozen anchor, else the first write. */
export function storageAnchorAsStored(state: TraceSummaryData): number {
  return firstUsableAnchor({
    candidates: [state.storageAnchorMs, state.createdAt],
    now: nowInstant().epochMilliseconds,
  });
}

/**
 * A fold's state as a read of its row answers it. A row keeps neither the start times that break
 * ties between prompts, nor, in its read, the time of the last event: those are empty here too.
 */
export function summaryAsStored({
  state,
  traceId,
}: {
  state: TraceSummaryData;
  traceId: string;
}): TraceSummaryData {
  return {
    ...state,
    ...wholeNumbersAsStored(state),
    traceId,
    storageAnchorMs: storageAnchorAsStored(state),
    LastEventOccurredAt: 0,
    selectedPromptStartTimeMs: null,
    lastUsedPromptStartTimeMs: null,
    idLayout: state.idLayout ?? "v1-legacy",
    unpricedSpanCount: state.unpricedSpanCount ?? 0,
    unpricedModels: state.unpricedModels ?? [],
  };
}
