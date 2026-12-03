/**
 * Runs the removal pipelines' own commands, projections and subscribers in order over the given
 * repositories: what the worker does, minus the queue. A subscriber that throws is retried on the
 * next `drain` with its attempt counted; repeated idempotency keys append nothing.
 */
import { createTenantId, type Event } from "@langwatch/eventing";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
} from "@langwatch/trace-contract";

import {
  CompleteTraceErasureCommand,
  MarkErasureTracesCommand,
  RecordErasingStartedCommand,
  RecordErasureFailedCommand,
  RecordTracesArchivedCommand,
  RecordTracesErasedCommand,
  RecordTracesRestoredCommand,
  RequestTraceErasureCommand,
  RetryTraceErasureCommand,
} from "../../eventing/trace-removal.commands.ts";
import {
  TRACE_ERASURE_AGGREGATE_TYPE,
  type TraceErasureEvent,
} from "../../eventing/trace-removal.events.ts";
import {
  TraceErasureMarksMapProjection,
  traceErasureRequestProjection,
  TraceRemovalsMapProjection,
} from "../../eventing/trace-removals.projection.ts";
import { TraceRemovalsStore } from "../../eventing/trace-removals.store.ts";
import type { TraceErasureRequestRepository } from "../../repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../../repositories/trace-removal.repository.ts";
import {
  peerTraceErasureOwners,
  type PeerTraceErasureOwner,
} from "../../rules/trace-erasure-owners.rules.ts";
import { TraceErasureJobService } from "../../services/trace-erasure-job.service.ts";
import { TraceErasureRecoveryService } from "../../services/trace-erasure-recovery.service.ts";
import { TraceRemovalCommandsService } from "../../services/trace-removal-commands.service.ts";

type CommandClass<Data> = {
  new (): { handle(command: never): Event[] };
  getAggregateId(payload: Data): string;
  readonly schema: { type: string };
};

type PeerOwnerErase = (marked: TraceErasureTracesMarkedEventData) => Promise<void>;

type Job = { name: string; attempt: number; run: (deliveryAttempt: number) => Promise<void> };

export class TraceRemovalDriver {
  readonly commands = TraceRemovalCommandsService.create({ role: "test" });
  readonly events: Event[] = [];
  readonly failures: { job: string; error: unknown }[] = [];
  readonly #seen = new Set<string>();
  #queue: Job[] = [];
  readonly #store: TraceRemovalsStore;
  readonly #removalsMap: TraceRemovalsMapProjection;
  readonly #marksMap: TraceErasureMarksMapProjection;
  readonly #requestProjection: ReturnType<typeof traceErasureRequestProjection>;
  readonly #job: TraceErasureJobService;
  readonly recovery: TraceErasureRecoveryService;
  readonly #peerOwners: Partial<Record<PeerTraceErasureOwner, PeerOwnerErase>>;

  constructor({
    removals,
    requests,
    storage,
    storedObjects,
    peerOwners = {},
  }: {
    removals: TraceRemovalRepository;
    requests: TraceErasureRequestRepository;
    storage: TraceErasureStorageRepository;
    storedObjects: Pick<StoredObjectApi, "deleteOwnerObjects">;
    /** Each peer owner's own erase, run before its fact is folded; absent owners hold no rows. */
    peerOwners?: Partial<Record<PeerTraceErasureOwner, PeerOwnerErase>>;
  }) {
    this.#peerOwners = peerOwners;
    this.#store = TraceRemovalsStore.create({ removals });
    this.#removalsMap = TraceRemovalsMapProjection.create({ store: this.#store });
    this.#marksMap = TraceErasureMarksMapProjection.create({ store: this.#store });
    this.#requestProjection = traceErasureRequestProjection({ requests });
    this.#job = TraceErasureJobService.create({
      storage,
      requests,
      commands: this.commands,
      storedObjects,
    });
    this.recovery = TraceErasureRecoveryService.create({ job: this.#job, commands: this.commands });
    this.commands.connectRemoval({
      recordTracesArchived: this.#sender(RecordTracesArchivedCommand),
      recordTracesRestored: this.#sender(RecordTracesRestoredCommand),
    });
    this.commands.connectErasure({
      requestErasure: this.#sender(RequestTraceErasureCommand),
      markTraces: this.#sender(MarkErasureTracesCommand),
      recordErasingStarted: this.#sender(RecordErasingStartedCommand),
      recordTracesErased: this.#sender(RecordTracesErasedCommand),
      completeErasure: this.#sender(CompleteTraceErasureCommand),
      recordErasureFailed: this.#sender(RecordErasureFailedCommand),
      retryErasure: this.#sender(RetryTraceErasureCommand),
    });
  }

  /** Runs queued subscriber work until none is left or `rounds` passes found only failures. */
  async drain({ rounds = 1 }: { rounds?: number } = {}): Promise<void> {
    for (let round = 0; round < rounds && this.#queue.length > 0; round++) {
      const failed: Job[] = [];
      while (this.#queue.length > 0) {
        const job = this.#queue.shift()!;
        try {
          await job.run(job.attempt);
        } catch (error) {
          this.failures.push({ job: job.name, error });
          failed.push({ ...job, attempt: job.attempt + 1 });
        }
      }
      this.#queue = failed;
    }
  }

  /**
   * Stored Object's subscriber, and each peer owner as the protocol has it: skip a chunk not marked
   * for it, erase, record its fact; on its last delivery record the failure instead.
   */
  #reactAsOwners(marked: TraceErasureTracesMarkedEventData, markedEventId: string): void {
    this.#queue.push({
      name: "eraseMarkedTraceMedia",
      attempt: 1,
      run: (deliveryAttempt) =>
        this.#job.eraseMarkedMedia({ marked, markedEventId, deliveryAttempt }),
    });
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    for (const owner of peerTraceErasureOwners()) {
      this.#queue.push({
        name: `peer:${owner}`,
        attempt: 1,
        run: async (deliveryAttempt) => {
          if (!isMarkedForOwner({ marked, owner })) return;
          try {
            await this.#peerOwners[owner]?.(marked);
          } catch (error) {
            if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
            await this.#job.recordOwnerFailed({
              owner,
              fact: {
                requestId,
                organizationId,
                projectId,
                chunkIndex: chunk.index,
                traceIds,
                markedEventId,
                reason: traceErasureFailureReason(error),
              },
            });
            return;
          }
          await this.#job.recordOwnerErased({
            owner,
            fact: {
              requestId,
              organizationId,
              projectId,
              chunkIndex: chunk.index,
              erasedTraceCount: traceIds.length,
            },
          });
        },
      });
    }
  }

  get pendingJobs(): number {
    return this.#queue.length;
  }

  #sender<Data extends { tenantId: string }>(Command: CommandClass<Data>) {
    return {
      send: async (data: Data): Promise<void> => {
        const events = new Command().handle({
          tenantId: createTenantId(data.tenantId),
          aggregateId: Command.getAggregateId(data),
          type: Command.schema.type,
          data,
        } as never);
        for (const event of events) await this.#append(event);
      },
    };
  }

  async #append(event: Event): Promise<void> {
    const key = event.idempotencyKey ?? event.id;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.events.push(event);
    await this.#project(event);
    this.#react(event);
  }

  async #project(event: Event): Promise<void> {
    if (event.type === TRACE_ARCHIVED_EVENT_TYPE) {
      await this.#store.append(this.#removalsMap.mapTraceArchived(event as never));
    }
    if (event.type === TRACE_RESTORED_EVENT_TYPE) {
      await this.#store.append(this.#removalsMap.mapTraceRestored(event as never));
    }
    if (event.type === TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE) {
      await this.#store.append(this.#marksMap.mapTraceErasureTracesMarked(event as never));
    }
    if (event.aggregateType !== TRACE_ERASURE_AGGREGATE_TYPE) return;
    const definition = this.#requestProjection;
    const read = await definition.store.get(event.aggregateId, {} as never);
    const before = read.kind === "folded" ? read.projection : null;
    const now = Date.now();
    await definition.store.store(
      {
        state: definition.apply(before?.state ?? definition.init(), event as TraceErasureEvent),
        cursor: { acceptedAt: event.createdAt, eventId: event.id },
        occurredAt: event.occurredAt,
        createdAt: before?.createdAt ?? now,
        updatedAt: now,
        version: definition.version,
      },
      {} as never,
    );
  }

  #react(event: Event): void {
    if (event.type === TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE) {
      const marked = event as Extract<TraceErasureEvent, { type: typeof event.type }>;
      this.#reactAsOwners(marked.data as TraceErasureTracesMarkedEventData, event.id);
      this.#queue.push({
        name: "eraseMarkedTraces",
        attempt: 1,
        run: (deliveryAttempt) =>
          this.recovery.eraseMarkedChunk({
            marked: marked.data as never,
            markedEventId: event.id,
            deliveryAttempt,
          }),
      });
    }
    if (event.type === TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE) {
      this.#queue.push({
        name: "completeErasedRequest",
        attempt: 1,
        run: () =>
          this.#job.completeWhenErased({
            organizationId: String(event.tenantId),
            erased: event.data as never,
          }),
      });
    }
  }
}
