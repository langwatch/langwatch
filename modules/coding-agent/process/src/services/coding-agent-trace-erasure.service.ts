import type { EventingCommands, OwnEventStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildCodingAgentTraceErasurePipeline,
  type CodingAgentMarkedTraceErasure,
  type CodingAgentTraceErasurePipeline,
} from "../eventing/coding-agent-trace-erasure.pipeline.ts";
import type { CodingAgentTraceSessionRepository } from "../repositories/coding-agent-trace-session.repository.ts";

const OWNER = "coding-agent";
/** Span and log facts name their trace at `data.traceId`; metric facts hold no trace. */
const SESSION_EVENT_TRACE_ID_PATH = ["traceId"] as const;

type TraceSessionRows = Pick<
  CodingAgentTraceSessionRepository,
  "eraseTraces" | "sessionIdsOfTraces"
>;
type SessionEvents = Required<Pick<OwnEventStore, "erase" | "rebuild">>;
const logger = createLogger("langwatch:coding-agent:trace-erasure");

/**
 * Coding Agent's part of a GDPR erasure (ADR-217 §5, §12): it erases the traces' events from their
 * sessions, rebuilds those sessions from the events left, deletes the per-trace rows, then records
 * the fact trace folds. A failure throws to be retried; the last delivery records it failed.
 */
export class CodingAgentTraceErasureService {
  readonly pipeline: CodingAgentTraceErasurePipeline;
  #commands: EventingCommands<CodingAgentTraceErasurePipeline> | undefined;
  #sessionEvents: OwnEventStore | undefined;

  private constructor(private readonly rows: TraceSessionRows) {
    this.pipeline = buildCodingAgentTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({ rows }: { rows: TraceSessionRows }): CodingAgentTraceErasureService {
    return new CodingAgentTraceErasureService(rows);
  }

  /** The session pipeline's own event store, handed over when coding_agent_processing installs. */
  bindSessionEvents(eventStore: OwnEventStore | undefined): void {
    this.#sessionEvents = eventStore;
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
      await this.#erase({ tenantId: projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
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

  /** Sessions are found first and rows deleted last, so a retry still finds what to scrub. */
  async #erase({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const sessionIds = await this.rows.sessionIdsOfTraces({ tenantId, traceIds });
    if (sessionIds.length > 0) {
      const events = this.#events();
      await events.erase({
        tenantId,
        aggregateIds: sessionIds,
        traceIdPath: SESSION_EVENT_TRACE_ID_PATH,
        traceIds,
      });
      await events.rebuild({ tenantId, aggregateIds: sessionIds });
    }
    await this.rows.eraseTraces({ tenantId, traceIds });
  }

  #events(): SessionEvents {
    const events = this.#sessionEvents;
    if (!events?.erase || !events.rebuild) {
      throw new Error("coding_agent_processing was installed without an event store that erases");
    }
    return { erase: events.erase, rebuild: events.rebuild };
  }

  #senders(): EventingCommands<CodingAgentTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("coding_agent_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
