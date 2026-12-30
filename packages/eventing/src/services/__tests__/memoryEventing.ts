import { createTenantId } from "../../domain/tenantId.ts";
import type { Event } from "../../domain/types.ts";
import { EventSourcing } from "../../eventSourcing.ts";
import type { OwnEventStore } from "../../pipeline/feature-eventing.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";
import { PipelineEventStore } from "../../stores/pipelineEventStore.ts";
import { EventRepositoryMemory } from "../../stores/repositories/eventRepositoryMemory.ts";
import { SteppedQueue } from "./steppedQueue.ts";
import { createTestEvent } from "./testHelpers.ts";

/** One aggregate's stream in the log. */
interface MemoryStream {
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
}

/** The log's records, which a test makes refuse erasures as an unreachable ClickHouse does. */
class MemoryEventRecords extends EventRepositoryMemory {
  refusesErasures = false;

  static override createForTesting(): MemoryEventRecords {
    return new MemoryEventRecords({ duplicateEventWarnings: "disabled" });
  }

  override async eraseEventRecordsOfAggregates(
    input: Parameters<EventRepositoryMemory["eraseEventRecordsOfAggregates"]>[0],
  ): Promise<void> {
    if (this.refusesErasures) throw new Error("The event log refused the delete");
    await super.eraseEventRecordsOfAggregates(input);
  }
}

/**
 * One in-memory runtime and the event log under it, for a test of a service that sends its
 * pipeline's commands and reads or erases its own events: register the built pipelines on
 * `runtime`, hand the service `ownEventStore`, then assert on the events left in the log.
 */
export class MemoryEventing {
  static create(): MemoryEventing {
    return new MemoryEventing(MemoryEventRecords.createForTesting());
  }

  /** The same runtime whose jobs wait for `queue.drain`, so a test sees what lags and retries. */
  static createStepped(): MemoryEventing & { readonly queue: SteppedQueue } {
    const queue = new SteppedQueue();
    const eventing = new MemoryEventing(MemoryEventRecords.createForTesting(), queue);
    return Object.assign(eventing, { queue });
  }

  readonly log: EventStoreMemory;
  readonly runtime: EventSourcing;

  private constructor(
    readonly records: MemoryEventRecords,
    queue?: SteppedQueue,
  ) {
    this.log = EventStoreMemory.createForTesting(records);
    this.runtime = new EventSourcing({
      eventStore: this.log,
      ...(queue && { queueFactory: (definition) => queue.serve(definition) }),
    });
  }

  /** The store a pipeline's module is handed at install: its own aggregate's streams only. */
  ownEventStore({
    name,
    aggregateType,
  }: Readonly<{ name: string; aggregateType: string }>): Required<OwnEventStore> {
    const store = PipelineEventStore.create({
      pipeline: name,
      log: () => this.log,
      refold: () => (input) => this.runtime.refoldAggregates(input),
    });
    store.bindTo({ aggregate: { type: aggregateType } });
    return store;
  }

  /** Puts one event in the log as it was stored earlier: nothing projects or reacts to it. */
  async seedEvent({
    tenantId,
    aggregateType,
    aggregateId,
    ...event
  }: MemoryStream & { id: string; type: string; data: unknown; at?: number }): Promise<void> {
    await this.log.seed({
      events: [
        createTestEvent(
          aggregateId,
          aggregateType,
          createTenantId(tenantId),
          event.type,
          event.at,
          void 0,
          event.data,
          event.id,
        ),
      ],
    });
  }

  /** The events one aggregate's stream holds, oldest first. */
  async eventsOf({ tenantId, ...stream }: MemoryStream): Promise<readonly Event[]> {
    return this.log.getEvents({ ...stream, context: { tenantId: createTenantId(tenantId) } });
  }
}
