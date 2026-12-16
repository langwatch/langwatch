/**
 * Webhook's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * repositories, the in-memory process store and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { MemoryEventing } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import {
  WEBHOOK_DELIVERY_PIPELINE_NAME,
  WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
  WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE,
  WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/webhook-contract";
import { describe, expect, it } from "vitest";

import { MemoryWebhookRepositories } from "../../repositories/memory/memory.webhook.repositories.ts";
import { WebhookTraceErasureService } from "../webhook-trace-erasure.service.ts";
import {
  PERSON,
  type SentRequest,
  WebhookDeliveryErasureHarness,
} from "./support/webhook-erasure.harness.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "erasure-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const REQUESTS: SentRequest[] = [
  { projectId: "project-1", requestId: "erased", traceId: "trace-erased" },
  { projectId: "project-1", requestId: "kept", traceId: "trace-kept" },
  { projectId: "project-2", requestId: "elsewhere", traceId: "trace-erased" },
];
const ALL = ["project-1/erased", "project-1/kept", "project-2/elsewhere"];
const OTHERS = ["project-1/kept", "project-2/elsewhere"];
const PLACES = ["accepting batch", "buffering buffer", "deliver", "refusing batch", "state"];
const copiesOf = (owners: string[]): string[] =>
  PLACES.flatMap((place) => owners.map((owner) => `${place} ${owner}`));

async function delivered() {
  const eventing = MemoryEventing.create();
  const repositories = MemoryWebhookRepositories.create();
  const harness = await WebhookDeliveryErasureHarness.create({
    organizationId: "org-1",
    requests: REQUESTS,
    processStore: InMemoryProcessStore.createForTesting(),
    runtime: eventing.runtime,
    eventStore: eventing.ownEventStore({
      name: WEBHOOK_DELIVERY_PIPELINE_NAME,
      aggregateType: WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
    }),
    repositories,
  });
  const service = WebhookTraceErasureService.create({ deliveries: harness.erasure });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = async () => {
    const streams = await Promise.all(
      REQUESTS.map(async ({ projectId, requestId }) => {
        const events = await eventing.eventsOf({
          tenantId: projectId,
          aggregateType: WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
          aggregateId: requestId,
        });
        return events.length > 0 ? [`${projectId}/${requestId}`] : [];
      }),
    );
    return { copies: await harness.processCopiesNamingPerson(), events: streams.flat() };
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "erasure-1",
    });
  return { eventing, repositories, harness, service, left, facts };
}

const erasedFact = {
  type: WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "erasure-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("WebhookTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job clears the end user from webhook deliveries */
    it("clears their deliveries at every stage, keeps every other, and records the chunk", async () => {
      const { service, left, facts } = await delivered();
      expect(await left()).toEqual({ copies: copiesOf(ALL), events: ALL });

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual({ copies: copiesOf(OTHERS), events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await delivered();
      await service.eraseMarkedTraces(delivery);
      const before = await left();

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(before);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    /** @scenario A webhook delivery not sent yet goes out without the end user of its erased trace */
    it("still sends what was queued, with the amounts and without the person", async () => {
      const { harness, service } = await delivered();

      await service.eraseMarkedTraces(delivery);
      harness.refuses = false;
      await harness.dispatch({ laterMs: 61_000 });
      await harness.flushBuffer();

      const [refused, retried] = harness.receivedBy("refusing", "erased");
      expect(retried).toEqual({ ...refused, end_user_id: null, labels: [], metadata: {} });
      expect(harness.receivedBy("buffering", "erased")).toEqual([retried]);
      expect(harness.receivedBy("buffering", "kept")).toEqual(
        harness.receivedBy("accepting", "kept"),
      );
    });

    it("clears a receiver's answer that repeats the request, and no other answer", async () => {
      const { repositories, service } = await delivered();
      const attempt = {
        projectId: "project-1",
        triggerId: "trigger-1",
        outcome: "retryable" as const,
        latencyMs: 5,
      };
      const echo = (requestId: string) => ({
        ...attempt,
        dispatchId: requestId,
        responseStatus: 422,
        error: `HTTP 422: ${requestId}`,
        response: { body: `refused ${requestId}` },
      });
      await repositories.endpoints.recordRequestAttempt(echo("erased"));
      await repositories.endpoints.recordRequestAttempt(echo("kept"));

      await service.eraseMarkedTraces(delivery);

      const rows = await repositories.endpoints.findRequestAttempts({
        projectId: "project-1",
        triggerId: "trigger-1",
        limit: 10,
      });
      expect(rows.find((row) => row.dispatchId === "erased")).toMatchObject({
        responseStatus: 422,
        error: "HTTP 422",
        response: null,
      });
      expect(rows.find((row) => row.dispatchId === "kept")).toMatchObject(echo("kept"));
    });
  });

  describe("when a spend event of the trace arrives after the erasure", () => {
    /** @scenario A webhook delivery that arrives after its trace was deleted holds no end user */
    it("stores and delivers it without the person, and others as they are", async () => {
      const { eventing, harness, service } = await delivered();
      await service.eraseMarkedTraces(delivery);
      harness.traces.deleteForever({ projectId: "project-1", traceId: "trace-erased" });

      const late = { projectId: "project-1", requestId: "late", traceId: "trace-erased" };
      const other = {
        projectId: "project-2",
        requestId: "late-elsewhere",
        traceId: "trace-erased",
      };
      await harness.handOver(late);
      await harness.handOver(other);
      await harness.dispatch();

      const stored = ({ projectId, requestId }: SentRequest) =>
        eventing.eventsOf({
          tenantId: projectId,
          aggregateType: WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
          aggregateId: requestId,
        });
      expect(await stored(late)).toHaveLength(2);
      expect(JSON.stringify(await stored(late))).not.toContain(PERSON);
      expect(JSON.stringify(await stored(other))).toContain(PERSON);
      const [cleared] = harness.receivedBy("accepting", "late");
      const [untouched] = harness.receivedBy("accepting", "late-elsewhere");
      expect(untouched).toMatchObject({ project_id: "project-2", end_user_id: PERSON });
      expect(cleared).toMatchObject({
        project_id: "project-1",
        trace_id: "trace-erased",
        usage: untouched?.usage,
        cost: { nano_usd: 4_262_500 },
        end_user_id: null,
        labels: [],
        metadata: {},
      });
    });
  });

  describe("when a delivery waited in a queue until the erasure had finished", () => {
    const queued = { projectId: "project-1", requestId: "queued", traceId: "trace-erased" };
    const stored = (eventing: MemoryEventing) =>
      eventing.eventsOf({
        tenantId: queued.projectId,
        aggregateType: WEBHOOK_SPEND_DELIVERY_AGGREGATE_TYPE,
        aggregateId: queued.requestId,
      });

    /** @scenario A webhook delivery handled after the erasure finished leaves no end user behind */
    it("goes out without the person, and no row or event of it names them", async () => {
      const { eventing, harness, service } = await delivered();
      const waiting = await harness.queue(queued);
      await service.eraseMarkedTraces(delivery);
      harness.traces.deleteForever(queued);

      await waiting.handle();
      expect(await harness.processCopiesNamingPerson([queued])).toContain("state project-1/queued");
      await harness.dispatch();

      const [sent] = harness.receivedBy("accepting", "queued");
      expect(sent).toMatchObject({ end_user_id: null, labels: [], metadata: {} });
      const copies = await harness.processCopiesNamingPerson([queued]);
      expect(copies.filter((copy) => copy.endsWith("project-1/queued"))).toEqual([]);
      expect(await stored(eventing)).toEqual([]);
    });

    it("deletes its events too when they were stored after the erasure read the log", async () => {
      const { eventing, harness, service } = await delivered();
      await service.eraseMarkedTraces(delivery);
      const waiting = await harness.queue(queued);
      expect(JSON.stringify(await stored(eventing))).toContain(PERSON);
      harness.traces.deleteForever(queued);

      await waiting.handle();
      await harness.dispatch();

      expect(await stored(eventing)).toEqual([]);
    });

    it("finishes on the retry when the event log refused the delete", async () => {
      const { eventing, harness } = await delivered();
      const waiting = await harness.queue(queued);
      harness.traces.deleteForever(queued);
      await waiting.handle();
      eventing.records.refusesErasures = true;
      await harness.dispatch();
      expect(await stored(eventing)).not.toEqual([]);

      eventing.records.refusesErasures = false;
      await harness.dispatch({ laterMs: 61_000 });

      const copies = await harness.processCopiesNamingPerson([queued]);
      expect(copies.filter((copy) => copy.endsWith("project-1/queued"))).toEqual([]);
      expect(await stored(eventing)).toEqual([]);
      expect(harness.receivedBy("accepting", "queued")).toHaveLength(1);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("clears nothing and records nothing", async () => {
      const { service, left, facts } = await delivered();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(await left()).toEqual({ copies: copiesOf(ALL), events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when a delivery of the trace is being sent", () => {
    /** @scenario The erasure waits for a webhook delivery that is being sent */
    it("throws to be retried, keeps the events, and finishes once the send is over", async () => {
      const { harness, service, left, facts } = await delivered();
      await harness.holdOneBatch({ leaseDurationMs: 120_000 });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/still being sent/);
      expect(await left()).toEqual({ copies: copiesOf(OTHERS), events: ALL });
      expect(await facts()).toEqual([]);

      harness.passTime(120_001);
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect((await left()).events).toEqual(OTHERS);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws and keeps every copy rather than recording erased", async () => {
      const { harness, service, left, facts } = await delivered();
      harness.erasure.bindDeliveryStores({
        eventStore: undefined,
        processStore: InMemoryProcessStore.createForTesting(),
      });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/event store that erases/);

      expect(await left()).toEqual({ copies: copiesOf(ALL), events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the event log refuses the delete", () => {
    it("throws with retries left, and the retry still finds the requests", async () => {
      const { eventing, service, left, facts } = await delivered();
      eventing.records.refusesErasures = true;

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "The event log refused the delete",
      );
      expect(await facts()).toEqual([]);

      eventing.records.refusesErasures = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect((await left()).events).toEqual(OTHERS);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("records the chunk failed with the reason on the last delivery", async () => {
      const { eventing, service, facts } = await delivered();
      eventing.records.refusesErasures = true;

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "erasure-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "The event log refused the delete",
          },
        },
      ]);
    });
  });
});
