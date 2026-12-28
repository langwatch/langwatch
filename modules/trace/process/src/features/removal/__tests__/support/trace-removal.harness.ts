/**
 * The built removal and erasure pipelines on eventing's runtime, with the queue's lag and retries
 * in the test's hands, beside a stand-in for the peer owners that records their facts as each
 * owner's pipeline does. The repositories are the caller's; only named faults are added to them.
 */
import { createTenantId, defineAggregate, definePipeline, EventSchema } from "@langwatch/eventing";
import { MemoryEventing } from "@langwatch/eventing/testing";
import { traceMediaOverMemory } from "@langwatch/stored-object-process/testing";
import {
  isErasureRetried,
  isMarkedForOwner,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  traceErasureFailureReason,
  traceErasureTracesMarkedEventDataSchema,
  type TraceErasureTracesMarkedEventData,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  buildTraceErasurePipeline,
  buildTraceRemovalPipeline,
} from "../../eventing/trace-removal.pipeline.ts";
import { TraceRemovalsStore } from "../../eventing/trace-removals.store.ts";
import type { TraceErasureRequestRepository } from "../../repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../../repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../../repositories/trace-removal.repository.ts";
import {
  peerTraceErasureOwners,
  type PeerTraceErasureOwner,
  TRACE_ERASURE_OWNER_FACTS,
} from "../../rules/trace-erasure-owners.rules.ts";
import { TRACE_ERASURE_MARK_AGE_MS } from "../../rules/trace-removal.rules.ts";
import { TraceErasureJobService } from "../../services/trace-erasure-job.service.ts";
import { TraceErasureMarkingService } from "../../services/trace-erasure-marking.service.ts";
import { TraceErasureRecoveryService } from "../../services/trace-erasure-recovery.service.ts";
import { TraceRemovalCommandsService } from "../../services/trace-removal-commands.service.ts";

const OWNERS_AGGREGATE = "trace_owners_stand_in";

type TraceRemovalStores = {
  removals: TraceRemovalRepository;
  requests: TraceErasureRequestRepository;
  storage: TraceErasureStorageRepository;
};

/** How many of the next calls of each step fail, as an unreachable store does. */
type TraceRemovalFaults = {
  storageErase: number;
  userPage: number;
  /** Reads of a person's first page that find nothing, as a read missing the rows would. */
  emptyFirstPage: number;
  /** Traces the next read of a person's first page leaves out, from its start. */
  missedOnFirstPage: number;
  /** Per project: first-page reads that find nothing, and later-page reads that fail. */
  emptyFirstPageIn: Record<string, number>;
  laterPageIn: Record<string, number>;
  /** Runs before each read of a person's first page, to change the store in between. */
  beforeFirstPage?: ((input: { tenantId: string }) => Promise<void>) | undefined;
  owners: Partial<Record<PeerTraceErasureOwner, number>>;
};

export function traceRemovalHarness({ removals, requests, storage }: TraceRemovalStores) {
  const eventing = MemoryEventing.createStepped();
  const media = traceMediaOverMemory();
  const faults: TraceRemovalFaults = {
    storageErase: 0,
    userPage: 0,
    emptyFirstPage: 0,
    missedOnFirstPage: 0,
    emptyFirstPageIn: {},
    laterPageIn: {},
    owners: {},
  };
  /** Trace's own deletes that went through, and the owners each marking asked. */
  const erasedByTrace: (readonly string[])[] = [];
  const askedOwners: PeerTraceErasureOwner[] = [];

  const commands = TraceRemovalCommandsService.create({ role: "test" });
  const job = TraceErasureJobService.create({
    storage: {
      eraseTraces: async (input) => {
        if (faults.storageErase > 0) {
          faults.storageErase -= 1;
          throw new Error("ClickHouse refused the delete");
        }
        await storage.eraseTraces(input);
        erasedByTrace.push(input.traceIds);
      },
    },
    removals,
    requests,
    commands,
    storedObjects: media.storedObjects,
    // The stepped queue skips the delays, so the job's clock runs ahead by the marks' age.
    now: () => Date.now() + TRACE_ERASURE_MARK_AGE_MS,
  });
  const recovery = TraceErasureRecoveryService.create({ job, commands });
  const marking = TraceErasureMarkingService.create({
    removals: {
      findFirstSeen: (query) => removals.findFirstSeen(query),
      findTraceIdsByUserId: async (query) => {
        const { tenantId } = query;
        if (query.afterTraceId === "") await faults.beforeFirstPage?.({ tenantId });
        if ((faults.laterPageIn[tenantId] ?? 0) > 0 && query.afterTraceId !== "") {
          faults.laterPageIn[tenantId] = (faults.laterPageIn[tenantId] ?? 0) - 1;
          throw new Error("ClickHouse refused the read");
        }
        if ((faults.emptyFirstPageIn[tenantId] ?? 0) > 0 && query.afterTraceId === "") {
          faults.emptyFirstPageIn[tenantId] = (faults.emptyFirstPageIn[tenantId] ?? 0) - 1;
          return [];
        }
        if (faults.userPage > 0 && query.afterTraceId !== "") {
          faults.userPage -= 1;
          throw new Error("ClickHouse refused the read");
        }
        if (faults.emptyFirstPage > 0 && query.afterTraceId === "") {
          faults.emptyFirstPage -= 1;
          return [];
        }
        const page = await removals.findTraceIdsByUserId(query);
        if (faults.missedOnFirstPage > 0 && query.afterTraceId === "") {
          const missed = faults.missedOnFirstPage;
          faults.missedOnFirstPage = 0;
          return page.slice(missed);
        }
        return page;
      },
      countTracesBetween: (query) => removals.countTracesBetween(query),
      countMarkedBy: (query) => removals.countMarkedBy(query),
    },
    requests,
    commands,
  });

  const store = TraceRemovalsStore.create({ removals });
  commands.connectRemoval(eventing.runtime.register(buildTraceRemovalPipeline({ store })).commands);
  commands.connectErasure(
    eventing.runtime.register(
      buildTraceErasurePipeline({
        store,
        requests,
        job,
        recovery,
        marking,
        // The emails have a suite of their own over the real user and notification modules.
        notifications: { notifyRequester: async () => {}, notifyFailed: async () => {} },
        alerts: { recordFailure: () => {} },
        priorEvents: async ({ tenantId, aggregateId, accepts }) => {
          const query = { tenantId, aggregateType: "trace_erasure", aggregateId };
          return (await eventing.eventsOf(query)).filter((event) => accepts(event));
        },
      }),
    ).commands,
  );
  const owners = eventing.runtime.register(
    ownersPipeline(async ({ owner, marked, markedEventId, deliveryAttempt }) => {
      if (!isMarkedForOwner({ marked, owner })) return;
      askedOwners.push(owner);
      const { traceIds, chunk, requestId, organizationId, projectId } = marked;
      const base = { requestId, organizationId, projectId, chunkIndex: chunk.index };
      const failures = faults.owners[owner] ?? 0;
      if (failures === 0) {
        await recordFact({
          type: TRACE_ERASURE_OWNER_FACTS[owner].erased,
          data: { ...base, erasedTraceCount: traceIds.length },
          markedEventId,
        });
        return;
      }
      faults.owners[owner] = failures - 1;
      const error = new Error(`${owner} refused the delete`);
      if (isErasureRetried({ error, deliveryAttempt })) throw error;
      await recordFact({
        type: TRACE_ERASURE_OWNER_FACTS[owner].failed,
        data: { ...base, traceIds, markedEventId, reason: traceErasureFailureReason(error) },
        markedEventId,
      });
    }),
  );

  async function recordFact({
    type,
    data,
    markedEventId,
  }: {
    type: string;
    data: z.input<
      typeof traceRowsErasedEventDataSchema | typeof traceRowsEraseFailedEventDataSchema
    >;
    markedEventId: string;
  }): Promise<void> {
    const tenantId = createTenantId(data.organizationId);
    const at = Date.now();
    const id = `${type}:${markedEventId}`;
    await owners.service.storeEvents(
      [
        {
          id,
          idempotencyKey: id,
          aggregateId: data.requestId,
          aggregateType: OWNERS_AGGREGATE,
          tenantId,
          createdAt: at,
          occurredAt: at,
          version: "2026-12-02",
          type,
          data,
        } as never,
      ],
      { tenantId },
    );
  }

  return {
    commands,
    recovery,
    media,
    faults,
    erasedByTrace,
    askedOwners,
    queue: eventing.queue,
    /** The request's own events, oldest first. */
    eventsOf: ({ organizationId, requestId }: { organizationId: string; requestId: string }) =>
      eventing.eventsOf({
        tenantId: organizationId,
        aggregateType: "trace_erasure",
        aggregateId: requestId,
      }),
    close: () => eventing.runtime.close(),
  };
}

export type TraceRemovalHarness = ReturnType<typeof traceRemovalHarness>;

type OwnerReaction = (input: {
  owner: PeerTraceErasureOwner;
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt: number | undefined;
}) => Promise<void>;

/** Every peer owner's subscriber to `traces_marked` and its two facts, on one pipeline. */
function ownersPipeline(react: OwnerReaction) {
  const fact = <Data extends z.ZodTypeAny>(type: string, data: Data) =>
    z.object({ ...EventSchema.shape, type: z.literal(type), data });
  const pipeline = definePipeline({
    name: OWNERS_AGGREGATE,
    aggregate: defineAggregate({ type: OWNERS_AGGREGATE }),
  }).withEvents(
    peerTraceErasureOwners().flatMap((owner) => [
      fact(TRACE_ERASURE_OWNER_FACTS[owner].erased, traceRowsErasedEventDataSchema),
      fact(TRACE_ERASURE_OWNER_FACTS[owner].failed, traceRowsEraseFailedEventDataSchema),
    ]),
  );
  for (const owner of peerTraceErasureOwners()) {
    pipeline.withPeerSubscriber(`erase_${owner.replaceAll("-", "_")}_rows`, {
      eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
      data: traceErasureTracesMarkedEventDataSchema,
      handle: (marked, context) =>
        react({
          owner,
          marked,
          markedEventId: context.eventId,
          deliveryAttempt: context.deliveryAttempt,
        }),
    });
  }
  return pipeline.build();
}
