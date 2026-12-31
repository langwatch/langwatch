import type { EventingCommands, OwnEventStore, RetentionPolicyResolver } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  isErasureRetried,
  isMarkedForOwner,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildCodingAgentTraceErasurePipeline,
  type CodingAgentMarkedTraceErasure,
  type CodingAgentTraceErasurePipeline,
  codingAgentTraceSessionsFound,
  type CodingAgentTraceSessionsFoundEvent,
  codingAgentTraceSessionsFoundEventSchema,
} from "../eventing/coding-agent-trace-erasure.pipeline.ts";
import type { CodingAgentTraceSessionRepository } from "../repositories/coding-agent-trace-session.repository.ts";

const OWNER = "coding-agent";
/** Span and log facts name their trace at `data.traceId`; metric facts hold no trace. */
const SESSION_EVENT_TRACE_ID_PATH = ["traceId"] as const;

type TraceSessionRows = Pick<
  CodingAgentTraceSessionRepository,
  "eraseTraces" | "sessionIdsOfTraces" | "settleSessionDeletes"
>;
type SessionEvents = Required<
  Pick<OwnEventStore, "findAggregateIdsOfTraces" | "erase" | "rebuild">
>;
const logger = createLogger("langwatch:coding-agent:trace-erasure");

/**
 * Coding Agent's part of a GDPR erasure (ADR-217 §5, §12): it finds the traces' sessions in the
 * event log and the rows, erases their events, rebuilds those sessions, deletes the per-trace rows,
 * then records the fact trace folds. A failure is retried; the last delivery records it failed.
 */
export class CodingAgentTraceErasureService {
  readonly pipeline: CodingAgentTraceErasurePipeline;
  #commands: EventingCommands<CodingAgentTraceErasurePipeline> | undefined;
  #sessionEvents: OwnEventStore | undefined;
  #erasureEvents: OwnEventStore | undefined;

  private readonly rows: TraceSessionRows;

  private constructor({
    rows,
    retention,
  }: {
    rows: TraceSessionRows;
    retention: RetentionPolicyResolver;
  }) {
    this.rows = rows;
    this.pipeline = buildCodingAgentTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
      retention,
    });
  }

  static create({
    rows,
    retention,
  }: {
    rows: TraceSessionRows;
    /** Each project's retention, stamped on this erasure's own event rows. */
    retention: RetentionPolicyResolver;
  }): CodingAgentTraceErasureService {
    return new CodingAgentTraceErasureService({ rows, retention });
  }

  /** The session pipeline's own event store, handed over when coding_agent_processing installs. */
  bindSessionEvents(eventStore: OwnEventStore | undefined): void {
    this.#sessionEvents = eventStore;
  }

  /** This erasure's own event store, which names the sessions an earlier attempt found. */
  bindErasureEvents(eventStore: OwnEventStore | undefined): void {
    this.#erasureEvents = eventStore;
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<CodingAgentTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: CodingAgentMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    const commands = this.#senders();
    try {
      await this.#erase({ marked, erasureId: markedEventId });
    } catch (error) {
      if (isErasureRetried({ error, deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up erasing per-trace session rows of traces deleted forever",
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

  async #erase({
    marked,
    erasureId,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    erasureId: string;
  }): Promise<void> {
    const { projectId: tenantId, traceIds } = marked;
    const events = this.#events();
    const sessionIds = await this.#findSessions({ marked, events });
    if (sessionIds.length > 0) {
      await events.erase({
        tenantId,
        aggregateIds: sessionIds,
        traceIdPath: SESSION_EVENT_TRACE_ID_PATH,
        traceIds,
      });
      await this.#rebuildSessions({ events, tenantId, traceIds, sessionIds, erasureId });
    }
    await this.rows.eraseTraces({ tenantId, traceIds });
  }

  /**
   * A session's old row can take longer to delete than a rebuild waits. That is no failure: the
   * session's own job waits for it, and this one comes back once the delete is done.
   */
  async #rebuildSessions({
    events,
    tenantId,
    traceIds,
    sessionIds,
    erasureId,
  }: {
    events: SessionEvents;
    tenantId: string;
    traceIds: readonly string[];
    sessionIds: readonly string[];
    erasureId: string;
  }): Promise<void> {
    const deletes = { tenantId, sessionIds, erasureId };
    await this.rows.settleSessionDeletes(deletes);
    try {
      await events.rebuild({
        tenantId,
        aggregateIds: sessionIds,
        erasureId,
        erasedFrom: () => [{ traceIdPath: SESSION_EVENT_TRACE_ID_PATH, traceIds }],
      });
    } catch (error) {
      await this.rows.settleSessionDeletes(deletes);
      throw error;
    }
  }

  /** The traces' sessions, and those an earlier attempt found, recorded before any erase. */
  async #findSessions({
    marked: { requestId, projectId, traceIds, tracesFromMs, chunk },
    events,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    events: SessionEvents;
  }): Promise<string[]> {
    const erasure = this.#erasureEvents;
    if (!erasure) {
      throw new Error("coding_agent_trace_erasure was installed without its event store");
    }
    const earlier = await erasure.read({
      tenantId: projectId,
      aggregateId: requestId,
      accepts: (event): event is CodingAgentTraceSessionsFoundEvent => {
        const found = codingAgentTraceSessionsFoundEventSchema.safeParse(event);
        return found.success && found.data.data.chunkIndex === chunk.index;
      },
    });
    const recorded = new Set(earlier.flatMap((event) => event.data.sessionIds));
    const inRows = await this.rows.sessionIdsOfTraces({ tenantId: projectId, traceIds });
    const logged = await events.findAggregateIdsOfTraces({
      tenantId: projectId,
      traceIdPath: SESSION_EVENT_TRACE_ID_PATH,
      traceIds,
      receivedAtFromMs: tracesFromMs,
    });
    const sessionIds = [...new Set([...recorded, ...inRows, ...logged])];
    if (sessionIds.length > recorded.size) {
      const data = { requestId, projectId, chunkIndex: chunk.index, sessionIds };
      await erasure.append({ tenantId: projectId, events: [codingAgentTraceSessionsFound(data)] });
    }
    return sessionIds;
  }

  #events(): SessionEvents {
    const events = this.#sessionEvents;
    if (!events?.findAggregateIdsOfTraces || !events.erase || !events.rebuild) {
      throw new Error("coding_agent_processing was installed without an event store that erases");
    }
    return {
      findAggregateIdsOfTraces: events.findAggregateIdsOfTraces,
      erase: events.erase,
      rebuild: events.rebuild,
    };
  }

  #senders(): EventingCommands<CodingAgentTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("coding_agent_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
