import {
  type Command,
  type CommandHandler,
  createTenantId,
  defineCommandSchema,
} from "@langwatch/eventing";
import {
  type EvaluationOutcomeRecordedEvent,
  IMPORT_TRACES_COMMAND_TYPE,
  type ImportTracesCommandData,
  importTracesCommandDataSchema,
  RECORD_EVALUATION_OUTCOME_COMMAND_TYPE,
  RECORD_SPAN_COMMAND_TYPE,
  type RecordSpanCommandData,
  type SpanReceivedEvent,
} from "@langwatch/trace-contract";

import { shardIndexFor } from "../features/ingestion/rules/trace-command-shard.rules.ts";
import type { EventingRecordSpanAdapter } from "./record-span.commands.ts";
import type { EventingTraceEvaluationOutcomeAdapter } from "./trace-evaluation-outcome.commands.ts";

/** Batches of one project handled at the same time: other projects keep the rest. */
const IMPORT_LANES = 8;

type ImportTracesDependencies = Readonly<{
  recordSpan: Pick<EventingRecordSpanAdapter, "handleBatch" | "cleanupAfterStore">;
  recordOutcome: Pick<EventingTraceEvaluationOutcomeAdapter, "handle">;
}>;

/**
 * Many whole old traces in one command: each span becomes the event `recordSpan` would make of
 * it, redacted and priced alike, and each evaluation leaves its outcome on its trace (ADR-289).
 */
export class ImportTracesCommand implements CommandHandler<
  Command<ImportTracesCommandData>,
  SpanReceivedEvent | EvaluationOutcomeRecordedEvent
> {
  static readonly schema = defineCommandSchema(
    IMPORT_TRACES_COMMAND_TYPE,
    importTracesCommandDataSchema,
    "Command to bring in whole old traces",
  );

  static create(dependencies: ImportTracesDependencies): ImportTracesCommand {
    return new ImportTracesCommand(dependencies);
  }

  private constructor(private readonly deps: ImportTracesDependencies) {}

  static getAggregateId(payload: ImportTracesCommandData): string {
    return payload.batchId;
  }

  static getGroupKey(payload: ImportTracesCommandData): string {
    return `import:${shardIndexFor(payload.batchId, IMPORT_LANES)}`;
  }

  static getSpanAttributes(
    payload: ImportTracesCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.import.spans": payload.spans.length,
      "payload.import.outcomes": payload.outcomes.length,
    };
  }

  async handle(
    command: Command<ImportTracesCommandData>,
  ): Promise<(SpanReceivedEvent | EvaluationOutcomeRecordedEvent)[]> {
    const spans = (await this.deps.recordSpan.handleBatch(spanCommands(command))).flat();
    // A trace none of whose spans is new was imported before, outcomes included.
    const recorded = new Set(spans.map(({ aggregateId }) => aggregateId));
    const tenantId = createTenantId(command.tenantId);
    const outcomes = await Promise.all(
      command.data.outcomes
        .filter(({ traceId }) => recorded.has(traceId))
        .map((data) =>
          this.deps.recordOutcome.handle({
            tenantId,
            aggregateId: data.traceId,
            type: RECORD_EVALUATION_OUTCOME_COMMAND_TYPE,
            data,
          }),
        ),
    );
    return [...spans, ...outcomes.flat()];
  }

  async cleanupAfterStore(command: Command<ImportTracesCommandData>): Promise<void> {
    for (const span of spanCommands(command)) await this.deps.recordSpan.cleanupAfterStore(span);
  }
}

function spanCommands(command: Command<ImportTracesCommandData>): Command<RecordSpanCommandData>[] {
  const tenantId = createTenantId(command.tenantId);
  return command.data.spans.map((data) => ({
    tenantId,
    aggregateId: data.span.traceId,
    type: RECORD_SPAN_COMMAND_TYPE,
    data,
  }));
}
