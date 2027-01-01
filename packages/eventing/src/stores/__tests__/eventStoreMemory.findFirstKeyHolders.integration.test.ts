import { beforeEach, describe, expect, it } from "vitest";

import { createTenantId } from "../../domain/tenantId.ts";
import { type AggregateType, type Event, EventUtils } from "../../index.ts";
import { TEST_EVENT_TYPES } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../eventStoreMemory.ts";

describe("EventStoreMemory findFirstKeyHolders", () => {
  const context = { tenantId: createTenantId("test-tenant") };
  const aggregateType: AggregateType = "trace";
  let store: EventStoreMemory;

  const eventOf = ({
    createdAt,
    idempotencyKey,
    aggregateId = "aggregate-1",
    tenantId = context.tenantId,
  }: {
    createdAt: number;
    idempotencyKey?: string;
    aggregateId?: string;
    tenantId?: Event["tenantId"];
  }) =>
    EventUtils.createEvent({
      aggregateType,
      aggregateId,
      tenantId,
      type: TEST_EVENT_TYPES[0],
      version: "2025-12-17",
      data: { value: createdAt },
      createdAt,
      idempotencyKey,
    });

  beforeEach(() => {
    store = EventStoreMemory.createForTesting();
  });

  /** @scenario "The log answers the first event it accepted under each key" */
  it("answers each key's earliest event of the tenant and aggregate", async () => {
    const copy = eventOf({ createdAt: 2000, idempotencyKey: "key-1" });
    const first = eventOf({ createdAt: 1000, idempotencyKey: "key-1" });
    const second = eventOf({
      createdAt: 1500,
      idempotencyKey: "key-1",
      aggregateId: "aggregate-2",
    });
    const otherTenant = createTenantId("other-tenant");
    const foreign = eventOf({ createdAt: 500, idempotencyKey: "key-1", tenantId: otherTenant });
    await store.storeEvents([copy, first, second], context, aggregateType);
    await store.storeEvents([foreign], { tenantId: otherTenant }, aggregateType);

    const holders = await store.findFirstKeyHolders({
      context,
      aggregateType,
      events: [copy, second, eventOf({ createdAt: 3000, idempotencyKey: "absent" })],
    });

    expect(holders).toEqual([
      {
        aggregateId: "aggregate-1",
        idempotencyKey: "key-1",
        eventId: first.id,
        eventTimestamp: 1000,
      },
      {
        aggregateId: "aggregate-2",
        idempotencyKey: "key-1",
        eventId: second.id,
        eventTimestamp: 1500,
      },
    ]);
  });

  it("asks nothing for events that carry no key", async () => {
    const holders = await store.findFirstKeyHolders({
      context,
      aggregateType,
      events: [eventOf({ createdAt: 1000 })],
    });

    expect(holders).toEqual([]);
  });
});
