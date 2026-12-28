/** Spec: packages/eventing/specs/event-admission.feature */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import type { Event } from "../../domain/types.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import { ProjectionRouter } from "../../projections/projectionRouter.ts";
import { MemoryEventing } from "./memoryEventing.ts";
import { createMockQueueManager, createTestEvent, testEventSchema } from "./testHelpers.ts";

const TENANT = "project-1";
const EVENT_TYPE = "test.noted";
const notedSchema = testEventSchema(EVENT_TYPE, z.object({}));

function worker() {
  const eventing = MemoryEventing.createStepped();
  const refused = new Set<string>();
  const outages: Error[] = [];
  const folded = new Map<string, { count: number }>();
  const mapped: string[] = [];
  const pipeline = eventing.runtime.register(
    definePipeline({ name: "notes", aggregate: defineAggregate({ type: "trace" }) })
      .withEvents([notedSchema])
      .withEventAdmission(async ({ events }) => {
        const outage = outages.shift();
        if (outage) throw outage;
        return events.filter(({ aggregateId }) => !refused.has(String(aggregateId)));
      })
      .withClickHouseFoldProjection({
        name: "noteCount",
        LastEventOccurredAtKey: "LastEventOccurredAt",
        version: "2026-01-01",
        eventTypes: [EVENT_TYPE],
        init: () => ({ count: 0 }),
        apply: (state: { count: number }) => ({ count: state.count + 1 }),
        store: {
          get: async (aggregateId) => {
            const state = folded.get(aggregateId);
            return state ? { kind: "folded", state } : { kind: "empty" };
          },
          store: async (state, { aggregateId }) => {
            folded.set(String(aggregateId), state);
          },
        },
      })
      .withClickHouseMapProjection({
        name: "noteRows",
        eventTypes: [EVENT_TYPE],
        map: (event) => String(event.aggregateId),
        store: {
          append: async (aggregateId: string) => {
            mapped.push(aggregateId);
          },
        },
      })
      .build(),
  );
  const tenantId = createTenantId(TENANT);
  return {
    queue: eventing.queue,
    refuse: (aggregateId: string) => refused.add(aggregateId),
    failNextAdmission: () => outages.push(new Error("the admission is unreachable")),
    store: (...aggregateIds: string[]) =>
      pipeline.service.storeEvents(
        aggregateIds.map((aggregateId) => {
          const event = createTestEvent(aggregateId, "trace", tenantId, EVENT_TYPE);
          return notedSchema.parse({ ...event, id: `event-${aggregateId}`, data: {} });
        }),
        { tenantId },
      ),
    stored: async (aggregateId: string) =>
      (await eventing.eventsOf({ tenantId: TENANT, aggregateType: "trace", aggregateId })).length,
    written: () => ({ folded: [...folded.keys()].toSorted(), mapped: mapped.toSorted() }),
  };
}

describe("a pipeline's event admission", () => {
  describe("given a pipeline that no longer admits one aggregate", () => {
    describe("when a command produces its event and another's", () => {
      /** @scenario An event a pipeline no longer admits is never stored */
      it("stores the other's event only", async () => {
        const { refuse, store, stored, queue } = worker();
        refuse("gone");

        await store("gone", "kept");

        expect(await stored("gone")).toBe(0);
        expect(await stored("kept")).toBe(1);
        expect(queue.stagedCount).toBe(2);
      });
    });
  });

  describe("given events stored and queued for a fold and a map projection", () => {
    describe("when the pipeline stops admitting one aggregate before the jobs run", () => {
      /** @scenario A queued projection job skips an event the pipeline no longer admits */
      it("writes the other aggregate only", async () => {
        const { refuse, store, written, queue } = worker();
        await store("gone", "kept");
        refuse("gone");

        await queue.drain({ rounds: 3 });

        expect(queue.failures).toEqual([]);
        expect(written()).toEqual({ folded: ["kept"], mapped: ["kept"] });
      });
    });

    describe("when a missed event rebuilds the state of an aggregate with a refused event", () => {
      /** @scenario A state rebuild leaves out the history the pipeline no longer admits */
      it("builds the state from the admitted events only", async () => {
        const noted = (id: string, at: number) =>
          createTestEvent(
            "notes",
            "trace",
            createTenantId(TENANT),
            EVENT_TYPE,
            at,
            undefined,
            {},
            id,
          );
        const missed = noted("missed", 3);
        const states: string[][] = [];
        const router = new ProjectionRouter<Event>({
          aggregateType: "trace",
          pipelineName: "notes",
          queueManager: createMockQueueManager(),
          aggregateHistory: async () => [noted("kept", 1), noted("refused", 2), missed],
          eventAdmission: async ({ events }) => events.filter(({ id }) => id !== "refused"),
        });
        router.registerStateProjection<string[]>({
          name: "noteIds",
          version: "2026-01-01",
          eventTypes: [EVENT_TYPE],
          init: () => [],
          apply: (state, { id }) => [...state, id],
          store: {
            get: async () => ({ kind: "empty" }),
            store: async ({ state }) => {
              states.push(state);
            },
          },
        });

        await router.redeliver({ kind: "state", lane: "noteIds", event: missed });

        expect(states).toEqual([["kept", "missed"]]);
      });
    });

    describe("when the admission cannot answer on the first delivery", () => {
      /** @scenario A projection job whose admission cannot be answered is retried */
      it("delivers the job again and writes the projection", async () => {
        const { failNextAdmission, store, written, queue } = worker();
        await store("kept");
        failNextAdmission();

        await queue.drain({ rounds: 3 });

        expect(queue.failures).toHaveLength(1);
        expect(written()).toEqual({ folded: ["kept"], mapped: ["kept"] });
      });
    });
  });
});
