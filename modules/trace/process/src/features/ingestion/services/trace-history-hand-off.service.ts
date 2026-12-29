import { fitsHistoryWeeks, historyBatches } from "@langwatch/eventing";
import type {
  ImportTracesCommandData,
  RecordEvaluationOutcomeCommandData,
  RecordSpanCommandData,
} from "@langwatch/trace-contract";
import {
  convertUnixNanoToUnixMs,
  normalizeOtlpUnixNano,
} from "@langwatch/trace-contract/otlp-decoding";

import type { TraceProcessingCommandsService } from "../../../services/trace-processing-commands.service.ts";
import type {
  NormalizedSpanInput,
  RecordSpanOutcome,
  SpanHandOff,
  SpanIngestionResult,
} from "./trace-span-collection.service.ts";

/** What one import command holds at most: enough to share its inserts, little enough to queue. */
const TRACES_PER_COMMAND = 200;
const CHARACTERS_PER_COMMAND = 8_000_000;
/** A longer trace goes span by span: a character takes up to three bytes. */
const CHARACTERS_OF_ONE_TRACE = 16_000_000;

const ANOTHER_SPAN_FAILED = new Error("another span of the trace failed, so none of it was sent");
const NOT_ANSWERED: RecordSpanOutcome = {
  status: "failed",
  error: new Error("the queue did not answer for the span"),
};

/** An old trace with every span it has, and the outcomes its evaluations leave on it. */
export type HistoryTrace = Readonly<{
  traceId: string;
  spans: readonly NormalizedSpanInput[];
  outcomes: readonly RecordEvaluationOutcomeCommandData[];
}>;

type HistoryHandOffDependencies = Readonly<{
  /** Collects spans as every door does, each batch handed off as told. */
  collect: (input: {
    spans: readonly NormalizedSpanInput[];
    handOff: SpanHandOff;
  }) => Promise<SpanIngestionResult[]>;
  commands: Pick<
    TraceProcessingCommandsService,
    "importTraces" | "recordSpans" | "recordEvaluationOutcomes"
  >;
  mintBatchId: () => string;
  now: () => number;
}>;

/** One trace's claimed spans, with where each stands in the batch. */
type ClaimedTrace = {
  trace: HistoryTrace;
  spans: { position: number; data: RecordSpanCommandData }[];
};

/**
 * Hands old traces to the pipeline many at a time, each with every span the project takes. One that
 * no command can carry goes span by span as live ones do (ADR-289).
 */
export class TraceHistoryHandOffService {
  static create(dependencies: HistoryHandOffDependencies): TraceHistoryHandOffService {
    return new TraceHistoryHandOffService(dependencies);
  }

  private constructor(private readonly deps: HistoryHandOffDependencies) {}

  /** One answer per span, traces and spans in the order given. */
  async ingest(traces: readonly HistoryTrace[]): Promise<SpanIngestionResult[]> {
    const spans = traces.flatMap((trace) => trace.spans);
    if (spans.length === 0) return [];
    const byId = new Map(traces.map((trace) => [trace.traceId, trace]));
    return this.deps.collect({
      spans,
      handOff: (data, { failedTraceIds }) => this.handOff({ data, byId, failedTraceIds }),
    });
  }

  private async handOff({
    data,
    byId,
    failedTraceIds,
  }: {
    data: readonly RecordSpanCommandData[];
    byId: ReadonlyMap<string, HistoryTrace>;
    failedTraceIds: ReadonlySet<string>;
  }): Promise<RecordSpanOutcome[]> {
    // The rest of a trace with a failed span stays here: the whole trace is sent again, and could
    // overtake a part that is queued already.
    const outcomes = data.map(({ span }): RecordSpanOutcome | undefined =>
      failedTraceIds.has(span.traceId)
        ? { status: "failed", error: ANOTHER_SPAN_FAILED }
        : undefined,
    );
    const ready = claimedTraces({ data, byId }).filter(
      ({ trace }) => !failedTraceIds.has(trace.traceId),
    );
    const carried = ready.filter(isCarried);
    const tooLarge = ready.filter((each) => !carried.includes(each));
    for (const batch of commandBatches(carried)) {
      const answer = await this.sendBatch(batch);
      for (const { position } of batch.flatMap(({ spans }) => spans)) outcomes[position] = answer;
    }
    if (tooLarge.length > 0) await this.sendSpanBySpan({ tooLarge, outcomes });
    return outcomes.map((outcome) => outcome ?? NOT_ANSWERED);
  }

  private async sendBatch(batch: readonly ClaimedTrace[]): Promise<RecordSpanOutcome> {
    const spans = batch.flatMap((claimed) => claimed.spans.map(({ data }) => data));
    const [first] = spans;
    if (!first) return { status: "recorded" };
    const command: ImportTracesCommandData = {
      tenantId: first.tenantId,
      batchId: this.deps.mintBatchId(),
      occurredAt: this.deps.now(),
      spans,
      outcomes: batch.flatMap(({ trace }) => trace.outcomes),
    };
    try {
      await this.deps.commands.importTraces(command);
      return { status: "recorded" };
    } catch (error) {
      return { status: "failed", error };
    }
  }

  /** When a call is refused, these traces fail as a whole; batches queued before keep theirs. */
  private async sendSpanBySpan({
    tooLarge,
    outcomes,
  }: {
    tooLarge: readonly ClaimedTrace[];
    outcomes: (RecordSpanOutcome | undefined)[];
  }): Promise<void> {
    const spans = tooLarge.flatMap((claimed) => claimed.spans);
    const evaluated = tooLarge.flatMap(({ trace }) => trace.outcomes);
    try {
      const answers = await this.deps.commands.recordSpans(spans.map(({ data }) => data));
      if (evaluated.length > 0) await this.deps.commands.recordEvaluationOutcomes(evaluated);
      for (const [index, { position }] of spans.entries()) {
        const answer = answers[index];
        if (!answer) continue;
        outcomes[position] =
          answer.status === "staged" || answer.status === "deduplicated"
            ? { status: "recorded" }
            : { status: "failed", error: answer.error };
      }
    } catch (error) {
      for (const { position } of spans) outcomes[position] = { status: "failed", error };
    }
  }
}

function claimedTraces({
  data,
  byId,
}: {
  data: readonly RecordSpanCommandData[];
  byId: ReadonlyMap<string, HistoryTrace>;
}): ClaimedTrace[] {
  const claimed = new Map<string, ClaimedTrace>();
  for (const [position, span] of data.entries()) {
    const { traceId } = span.span;
    const trace = byId.get(traceId);
    if (!trace) continue;
    const entry = claimed.get(traceId) ?? { trace, spans: [] };
    entry.spans.push({ position, data: span });
    claimed.set(traceId, entry);
  }
  return [...claimed.values()];
}

/** The traces in order, cut where a command would grow past a bound; none is split. */
function commandBatches(traces: readonly ClaimedTrace[]): ClaimedTrace[][] {
  return historyBatches({
    items: traces,
    maxItems: TRACES_PER_COMMAND,
    maxCharacters: CHARACTERS_PER_COMMAND,
    charactersOf,
    timesMsOf: startTimesMs,
  });
}

/** Whether one command can carry the trace: the queue refuses a job over 50 MiB (ADR-289). */
function isCarried(trace: ClaimedTrace): boolean {
  return charactersOf(trace) <= CHARACTERS_OF_ONE_TRACE && fitsHistoryWeeks(startTimesMs(trace));
}

function charactersOf({ spans }: ClaimedTrace): number {
  return JSON.stringify(spans).length;
}

function startTimesMs({ spans }: ClaimedTrace): number[] {
  return spans.map(({ data }) =>
    convertUnixNanoToUnixMs(normalizeOtlpUnixNano(data.span.startTimeUnixNano)),
  );
}
