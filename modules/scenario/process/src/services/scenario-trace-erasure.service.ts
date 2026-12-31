import type { EventingCommands, OwnEventStore, RetentionPolicyResolver } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  isErasureRetried,
  isMarkedForOwner,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildScenarioTraceErasurePipeline,
  type ScenarioMarkedTraceErasure,
  type ScenarioTraceErasurePipeline,
  scenarioTraceRunsFound,
  type ScenarioTraceRunsFoundEvent,
  scenarioTraceRunsFoundEventSchema,
} from "../eventing/scenario-trace-erasure.pipeline.ts";
import type { SimulationRepository } from "../repositories/simulation.repository.ts";

const OWNER = "scenario";
/** A message's end and a run's metrics name one trace, a snapshot and a run's finish a list. */
const RUN_EVENT_TRACE_ID_PATHS = [["traceId"], ["traceIds"]] as const;
type RunEvents = Required<Pick<OwnEventStore, "findAggregateIdsOfTraces" | "erase">>;
type SimulationRunRows = Pick<SimulationRepository, "findRunIdsOfTraces" | "eraseRuns">;
const logger = createLogger("langwatch:scenario:trace-erasure");

/**
 * Scenario's part of a GDPR erasure (ADR-217 §11): on trace's marked chunk it finds the runs that
 * produced the traces in the event log and the rows, erases their events, then their rows, and
 * records the fact trace folds. A failure is retried; the last delivery records it failed.
 */
export class ScenarioTraceErasureService {
  readonly pipeline: ScenarioTraceErasurePipeline;
  #commands: EventingCommands<ScenarioTraceErasurePipeline> | undefined;
  #runEvents: OwnEventStore | undefined;
  #erasureEvents: OwnEventStore | undefined;

  private readonly rows: SimulationRunRows;

  private constructor({
    rows,
    retention,
  }: {
    rows: SimulationRunRows;
    retention: RetentionPolicyResolver;
  }) {
    this.rows = rows;
    this.pipeline = buildScenarioTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
      retention,
    });
  }

  static create({
    rows,
    retention,
  }: {
    rows: SimulationRunRows;
    /** Each project's retention, stamped on this erasure's own event rows. */
    retention: RetentionPolicyResolver;
  }): ScenarioTraceErasureService {
    return new ScenarioTraceErasureService({ rows, retention });
  }

  /** The event store of simulation_processing, handed over when that pipeline installs. */
  bindRunEvents(eventStore: OwnEventStore | undefined): void {
    this.#runEvents = eventStore;
  }

  /** This erasure's own event store, which names the runs an earlier attempt found. */
  bindErasureEvents(eventStore: OwnEventStore | undefined): void {
    this.#erasureEvents = eventStore;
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
      await this.#erase(marked);
    } catch (error) {
      if (isErasureRetried({ error, deliveryAttempt })) throw error;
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

  async #erase(marked: TraceErasureTracesMarkedEventData): Promise<void> {
    const { projectId: tenantId } = marked;
    const events = this.#events();
    const runIds = await this.#findRuns({ marked, events });
    if (runIds.length === 0) return;
    await events.erase({ tenantId, aggregateIds: runIds });
    await this.rows.eraseRuns({ tenantId, runIds });
  }

  /** The traces' runs, and those an earlier attempt found, recorded before any erase. */
  async #findRuns({
    marked: { requestId, projectId, traceIds, tracesFromMs, chunk },
    events,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    events: RunEvents;
  }): Promise<string[]> {
    const erasure = this.#erasureEvents;
    if (!erasure) {
      throw new Error("scenario_trace_erasure was installed without its event store");
    }
    const earlier = await erasure.read({
      tenantId: projectId,
      aggregateId: requestId,
      accepts: (event): event is ScenarioTraceRunsFoundEvent => {
        const found = scenarioTraceRunsFoundEventSchema.safeParse(event);
        return found.success && found.data.data.chunkIndex === chunk.index;
      },
    });
    const recorded = new Set(earlier.flatMap((event) => event.data.runIds));
    const found = new Set(recorded);
    for (const runId of await this.rows.findRunIdsOfTraces({ tenantId: projectId, traceIds })) {
      found.add(runId);
    }
    for (const traceIdPath of RUN_EVENT_TRACE_ID_PATHS) {
      const logged = await events.findAggregateIdsOfTraces({
        tenantId: projectId,
        traceIdPath,
        traceIds,
        receivedAtFromMs: tracesFromMs,
      });
      for (const runId of logged) found.add(runId);
    }
    const runIds = [...found];
    if (runIds.length > recorded.size) {
      const data = { requestId, projectId, chunkIndex: chunk.index, runIds };
      await erasure.append({ tenantId: projectId, events: [scenarioTraceRunsFound(data)] });
    }
    return runIds;
  }

  #events(): RunEvents {
    const events = this.#runEvents;
    if (!events?.findAggregateIdsOfTraces || !events.erase) {
      throw new Error("simulation_processing was installed without an event store that erases");
    }
    return { findAggregateIdsOfTraces: events.findAggregateIdsOfTraces, erase: events.erase };
  }

  #senders(): EventingCommands<ScenarioTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("scenario_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
