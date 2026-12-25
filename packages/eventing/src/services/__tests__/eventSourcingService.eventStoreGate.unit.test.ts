/** Spec: packages/eventing/specs/event-store-gate.feature */
import { describe, expect, it } from "vitest";

import type { Event } from "../../domain/types.ts";
import { sealMapProjection } from "../../projections/sealedProjection.ts";
import type { EventStoreGate } from "../../stores/eventStoreGate.types.ts";
import { EventSourcingService } from "../eventSourcingService.ts";
import {
  createMockEventStore,
  createMockMapProjectionDefinition,
  createTestAggregateType,
  createTestEvent,
  createTestEventStoreReadContext,
  createTestTenantId,
  parseTestEvent,
  TEST_CONSTANTS,
} from "./testHelpers.ts";

const tenantId = createTestTenantId();
const context = createTestEventStoreReadContext(tenantId);
const eventOf = (aggregateId: string) =>
  createTestEvent(aggregateId, TEST_CONSTANTS.AGGREGATE_TYPE, tenantId);

function serviceWith(eventStoreGate?: EventStoreGate<Event>) {
  const eventStore = createMockEventStore<Event>();
  const mapped: string[] = [];
  const projection = createMockMapProjectionDefinition("test-map", {
    eventTypes: [TEST_CONSTANTS.EVENT_TYPE_1],
    map: (event) => {
      mapped.push(String(event.aggregateId));
      return null;
    },
  });
  const service = new EventSourcingService<Event>({
    parseEvent: parseTestEvent,
    pipelineName: TEST_CONSTANTS.PIPELINE_NAME,
    aggregateType: createTestAggregateType(),
    allowedEventTypes: [TEST_CONSTANTS.EVENT_TYPE_1, TEST_CONSTANTS.EVENT_TYPE_2],
    eventStore,
    mapProjections: [sealMapProjection(projection)],
    ...(eventStoreGate && { eventStoreGate }),
  });
  return { service, eventStore, mapped };
}

describe("EventSourcingService event store gate", () => {
  describe("given a pipeline whose gate leaves out one aggregate", () => {
    /** @scenario A pipeline's gate decides which events are stored */
    it("stores and dispatches the events the gate admits and no other", async () => {
      const { service, eventStore, mapped } = serviceWith(async ({ events, store }) =>
        store(events.filter(({ aggregateId }) => aggregateId !== "gone")),
      );

      await service.storeEvents([eventOf("gone"), eventOf("kept")], context);

      expect(eventStore.storeEvents).toHaveBeenCalledTimes(1);
      expect(eventStore.storeEvents).toHaveBeenCalledWith(
        [expect.objectContaining({ aggregateId: "kept" })],
        context,
        createTestAggregateType(),
      );
      expect(mapped).toEqual(["kept"]);
    });

    it("never reaches the store when the gate admits nothing", async () => {
      const { service, eventStore } = serviceWith(async ({ store }) => store([]));

      await service.storeEvents([eventOf("gone")], context);

      expect(eventStore.storeEvents).not.toHaveBeenCalled();
    });
  });

  describe("when the gate cannot answer", () => {
    /** @scenario A gate that fails keeps the command for a retry */
    it("fails the command and stores nothing", async () => {
      const { service, eventStore } = serviceWith(() =>
        Promise.reject(new Error("the store of deleted traces is unreachable")),
      );

      await expect(service.storeEvents([eventOf("kept")], context)).rejects.toThrow(
        "the store of deleted traces is unreachable",
      );
      expect(eventStore.storeEvents).not.toHaveBeenCalled();
    });
  });
});
