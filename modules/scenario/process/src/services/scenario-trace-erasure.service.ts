import type { EventingCommands, OwnEventStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildScenarioTraceErasurePipeline,
  type ScenarioMarkedTraceErasure,
  type ScenarioTraceErasurePipeline,
} from "../eventing/scenario-trace-erasure.pipeline.ts";
import type { SimulationRepository } from "../repositories/simulation.repository.ts";

const OWNER = "scenario";
type SimulationRunRows = Pick<SimulationRepository, "findRunIdsOfTraces" | "eraseRuns">;
const logger = createLogger("langwatch:scenario:trace-erasure");

/**
 * Scenario's part of a GDPR erasure (ADR-217 §11): on trace's marked chunk it erases the runs that
 * produced the traces, their events first, then records the fact trace folds as its progress. A
 * failure throws to be retried; on the last delivery it records the chunk failed instead.
 */
export class ScenarioTraceErasureService {
  readonly pipeline: ScenarioTraceErasurePipeline;
  #commands: EventingCommands<ScenarioTraceErasurePipeline> | undefined;
  #runEvents: OwnEventStore | undefined;

  private constructor(private readonly rows: SimulationRunRows) {
    this.pipeline = buildScenarioTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({ rows }: { rows: SimulationRunRows }): ScenarioTraceErasureService {
    return new ScenarioTraceErasureService(rows);
  }

  /** The event store of simulation_processing, handed over when that pipeline installs. */
  bindRunEvents(eventStore: OwnEventStore | undefined): void {
    this.#runEvents = eventStore;
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<ScenarioTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: ScenarioMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    const commands = this.#senders();
    try {
      await this.#erase({ tenantId: projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up erasing simulation runs of traces deleted forever",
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

  /** The runs are found first and deleted last, so a retry still finds every event to erase. */
  async #erase({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const runIds = await this.rows.findRunIdsOfTraces({ tenantId, traceIds });
    if (runIds.length === 0) return;
    const events = this.#runEvents;
    if (!events?.erase) {
      throw new Error("simulation_processing was installed without an event store that erases");
    }
    await events.erase({ tenantId, aggregateIds: runIds });
    await this.rows.eraseRuns({ tenantId, runIds });
  }

  #senders(): EventingCommands<ScenarioTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("scenario_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
