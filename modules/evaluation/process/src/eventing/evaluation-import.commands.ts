import {
  EVALUATION_COMMAND_TYPES,
  type EvaluationReportedEvent,
  type ImportEvaluationsCommandData,
  importEvaluationsCommandDataSchema,
  type ReportEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  type Command,
  type CommandHandler,
  createTenantId,
  defineCommandSchema,
  historyLane,
} from "@langwatch/eventing";

import type { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";

/** Batches of one project handled at the same time: the rest of the workers stay free. */
const IMPORT_LANES = 4;

type ReportHandler = Pick<
  CommandHandler<Command<ReportEvaluationCommandData>, EvaluationReportedEvent>,
  "handle"
>;

/**
 * Many finished evaluations of old traces in one command: each becomes the event its own report
 * would, except one of a trace deleted forever (ADR-289, ADR-217 §9).
 */
export class ImportEvaluationsCommand implements CommandHandler<
  Command<ImportEvaluationsCommandData>,
  EvaluationReportedEvent
> {
  static readonly schema = defineCommandSchema(
    EVALUATION_COMMAND_TYPES.IMPORT,
    importEvaluationsCommandDataSchema,
    "Command to bring in the finished evaluations of old traces",
  );

  static create(deps: {
    report: ReportHandler;
    erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
  }): ImportEvaluationsCommand {
    return new ImportEvaluationsCommand(deps);
  }

  private constructor(
    private readonly deps: {
      report: ReportHandler;
      erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
    },
  ) {}

  static getAggregateId(payload: ImportEvaluationsCommandData): string {
    return payload.batchId;
  }

  static getGroupKey(payload: ImportEvaluationsCommandData): string {
    const firstId = payload.evaluations[0]?.evaluationId ?? payload.batchId;
    return historyLane({ firstId, lanes: IMPORT_LANES });
  }

  async handle(command: Command<ImportEvaluationsCommandData>): Promise<EvaluationReportedEvent[]> {
    const { tenantId, data } = command;
    const kept = await this.deps.erasedTraces.withoutErased(data.evaluations, ({ traceId }) => ({
      tenantId,
      traceId,
    }));
    const events: EvaluationReportedEvent[] = [];
    for (const evaluation of kept) {
      events.push(
        ...(await this.deps.report.handle({
          tenantId: createTenantId(tenantId),
          aggregateId: evaluation.evaluationId,
          type: EVALUATION_COMMAND_TYPES.REPORT,
          data: { ...evaluation, tenantId },
        })),
      );
    }
    return events;
  }
}
