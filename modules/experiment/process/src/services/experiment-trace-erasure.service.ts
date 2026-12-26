import type { EventingCommands, OwnAggregatesRebuild, OwnEventStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  isErasureRetried,
  isMarkedForOwner,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildExperimentTraceErasurePipeline,
  type ExperimentMarkedTraceErasure,
  type ExperimentTraceErasurePipeline,
  experimentTraceRunsFound,
  type ExperimentTraceRunsFoundEvent,
  experimentTraceRunsFoundEventSchema,
} from "../eventing/experiment-trace-erasure.pipeline.ts";
import type { ExperimentResultFeedbackRepository } from "../repositories/experiment-result-feedback.repository.ts";
import type { ExperimentRunRepository } from "../repositories/experiment-run.repository.ts";
import {
  cellsOfTraces,
  type ExperimentRunCell,
  isRunResult,
  runKeyOfCell,
  verdictOnCells,
} from "../rules/experiment-run-erasure.rules.ts";

const OWNER = "experiment";
/** Target results and trace metrics name their trace here; a verdict names its cell instead. */
const RUN_EVENT_TRACE_ID_PATH = ["traceId"] as const;

type RunItemRows = Pick<
  ExperimentRunRepository,
  "findCellsOfTraces" | "eraseVerdicts" | "eraseTraces" | "settleStateDeletes"
>;
type RunEvents = Required<
  Pick<OwnEventStore, "read" | "findAggregateIdsOfTraces" | "erase" | "rebuild">
>;
const logger = createLogger("langwatch:experiment:trace-erasure");

/**
 * Experiment's part of a GDPR erasure (ADR-217 §5, §12): it finds the traces' runs in the event
 * log and the rows, erases their results and the verdicts on them, rebuilds those runs, then
 * records the fact trace folds. A failure is retried; the last delivery records it failed.
 */
export class ExperimentTraceErasureService {
  readonly pipeline: ExperimentTraceErasurePipeline;
  #commands: EventingCommands<ExperimentTraceErasurePipeline> | undefined;
  #runEvents: OwnEventStore | undefined;
  #erasureEvents: OwnEventStore | undefined;

  private constructor(
    private readonly rows: RunItemRows,
    private readonly feedback: Pick<ExperimentResultFeedbackRepository, "deleteOfTraces">,
  ) {
    this.pipeline = buildExperimentTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({
    rows,
    feedback,
  }: {
    rows: RunItemRows;
    feedback: Pick<ExperimentResultFeedbackRepository, "deleteOfTraces">;
  }): ExperimentTraceErasureService {
    return new ExperimentTraceErasureService(rows, feedback);
  }

  /** The run pipeline's own event store, handed over when experiment_run_processing installs. */
  bindRunEvents(eventStore: OwnEventStore | undefined): void {
    this.#runEvents = eventStore;
  }

  /** This erasure's own event store, which names the runs an earlier attempt found. */
  bindErasureEvents(eventStore: OwnEventStore | undefined): void {
    this.#erasureEvents = eventStore;
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<ExperimentTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: ExperimentMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    const commands = this.#senders();
    try {
      await this.#erase({ marked, erasureId: markedEventId });
    } catch (error) {
      if (isErasureRetried({ error, deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up erasing run items of traces deleted forever",
      );
      await commands.recordTraceRowsEraseFailed.send({
        tenantId: projectId,
        requestId,
        organizationId,
        projectId,
        chunkIndex: chunk.index,
        traceIds,
        markedEventId,
        reason: traceErasureFailureReason(error),
      });
      return;
    }
    await commands.recordTraceRowsErased.send({
      tenantId: projectId,
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  /** The events and rows naming a trace go after the verdicts, so a retry finds the cells again. */
  async #erase({
    marked,
    erasureId,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    erasureId: string;
  }): Promise<void> {
    const { projectId: tenantId, traceIds } = marked;
    const events = this.#events();
    const rowCells = await this.rows.findCellsOfTraces({ tenantId, traceIds });
    const aggregateIds = await this.#findRuns({ marked, events, rowCells });
    if (aggregateIds.length > 0) {
      const { cells, verdictIds } = await this.#findVerdicts({
        tenantId,
        traceIds,
        events,
        aggregateIds,
        rowCells,
      });
      const eventIds = [...verdictIds.values()].flat();
      await events.erase({ tenantId, aggregateIds, eventIds });
      await this.rows.eraseVerdicts({ tenantId, cells });
      await events.erase({
        tenantId,
        aggregateIds,
        traceIdPath: RUN_EVENT_TRACE_ID_PATH,
        traceIds,
      });
      await this.#rebuildRuns({
        events,
        tenantId,
        runKeys: aggregateIds,
        erasureId,
        erasedFrom: (runKey) => [
          { eventIds: verdictIds.get(runKey) ?? [] },
          { traceIdPath: RUN_EVENT_TRACE_ID_PATH, traceIds },
        ],
      });
    }
    // Comments may quote the output; deleted before the rows, so a retry repeats it.
    await this.feedback.deleteOfTraces({ projectId: tenantId, traceIds });
    await this.rows.eraseTraces({ tenantId, traceIds });
    // A rating that read its cell before the rows went may land after the first sweep: it is
    // taken back by the check after its write, or here, whichever sees it.
    await this.feedback.deleteOfTraces({ projectId: tenantId, traceIds });
  }

  /**
   * A run's old row can take longer to delete than a rebuild waits. That is no failure: the run's
   * own job waits for it, and this one comes back once the delete is done.
   */
  async #rebuildRuns({
    events,
    tenantId,
    runKeys,
    erasureId,
    erasedFrom,
  }: {
    events: RunEvents;
    tenantId: string;
    runKeys: readonly string[];
    erasureId: string;
    erasedFrom: OwnAggregatesRebuild["erasedFrom"];
  }): Promise<void> {
    const deletes = { tenantId, runKeys, erasureId };
    await this.rows.settleStateDeletes(deletes);
    try {
      await events.rebuild({ tenantId, aggregateIds: runKeys, erasureId, erasedFrom });
    } catch (error) {
      await this.rows.settleStateDeletes(deletes);
      throw error;
    }
  }

  /** The runs of these traces, and those an earlier attempt found, recorded before any erase. */
  async #findRuns({
    marked: { requestId, projectId, traceIds, tracesFromMs, chunk },
    events,
    rowCells,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    events: RunEvents;
    rowCells: readonly ExperimentRunCell[];
  }): Promise<string[]> {
    const erasure = this.#erasureEvents;
    if (!erasure) {
      throw new Error("experiment_trace_erasure was installed without its event store");
    }
    const earlier = await erasure.read({
      tenantId: projectId,
      aggregateId: requestId,
      accepts: (event): event is ExperimentTraceRunsFoundEvent => {
        const found = experimentTraceRunsFoundEventSchema.safeParse(event);
        return found.success && found.data.data.chunkIndex === chunk.index;
      },
    });
    const recorded = new Set(earlier.flatMap((event) => event.data.runKeys));
    const logged = await events.findAggregateIdsOfTraces({
      tenantId: projectId,
      traceIdPath: RUN_EVENT_TRACE_ID_PATH,
      traceIds,
      receivedAtFromMs: tracesFromMs,
    });
    const runKeys = [...new Set([...recorded, ...rowCells.map(runKeyOfCell), ...logged])];
    if (runKeys.length > recorded.size) {
      await erasure.append({
        tenantId: projectId,
        events: [
          experimentTraceRunsFound({ requestId, projectId, chunkIndex: chunk.index, runKeys }),
        ],
      });
    }
    return runKeys;
  }

  /** The traces' cells in these runs, and by run the stored verdicts on them. */
  async #findVerdicts({
    tenantId,
    traceIds,
    events,
    aggregateIds,
    rowCells,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    events: RunEvents;
    aggregateIds: readonly string[];
    rowCells: readonly ExperimentRunCell[];
  }): Promise<{ cells: ExperimentRunCell[]; verdictIds: Map<string, string[]> }> {
    const cells = new Map(rowCells.map((cell) => [cellKey(cell), cell]));
    const verdictIds = new Map<string, string[]>();
    // One run at a time: a run's events are read whole.
    for (const aggregateId of aggregateIds) {
      const results = await events.read({ tenantId, aggregateId, accepts: isRunResult });
      for (const cell of cellsOfTraces({ results, traceIds })) cells.set(cellKey(cell), cell);
      const verdicts = results.filter(verdictOnCells({ cells: [...cells.values()] }));
      verdictIds.set(
        aggregateId,
        verdicts.map((verdict) => verdict.id),
      );
    }
    return { cells: [...cells.values()], verdictIds };
  }

  #events(): RunEvents {
    const events = this.#runEvents;
    if (!events?.findAggregateIdsOfTraces || !events.erase || !events.rebuild) {
      throw new Error("experiment_run_processing was installed without an event store that erases");
    }
    return {
      read: events.read,
      findAggregateIdsOfTraces: events.findAggregateIdsOfTraces,
      erase: events.erase,
      rebuild: events.rebuild,
    };
  }

  #senders(): EventingCommands<ExperimentTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("experiment_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}

const cellKey = (cell: ExperimentRunCell): string =>
  [runKeyOfCell(cell), cell.index, cell.targetId].join("\n");
