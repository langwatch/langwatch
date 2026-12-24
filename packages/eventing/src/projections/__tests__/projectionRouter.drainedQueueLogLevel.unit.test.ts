/**
 * @vitest-environment node
 * A refusal after the queue's drain finished is a shutdown race kept for re-drive, so it warns.
 * @see specs/background/queue-drain-send-gate.feature
 */
import { GroupQueueError, QueueStagingClosedError } from "@langwatch/group-queue";
import type * as observabilityModule from "@langwatch/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import type { EventSourcedQueueProcessor } from "../../queues/queue.types.ts";
import {
  createTestAggregateType,
  createTestEvent,
  createMockFoldProjectionDefinition,
  createMockMapProjectionDefinition,
  createTestEventStoreReadContext,
  createMockQueueManager,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import { ProjectionRouter } from "../projectionRouter.ts";

const { warnSpy, errorSpy } = vi.hoisted(() => ({ warnSpy: vi.fn(), errorSpy: vi.fn() }));

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return {
    ...actual,
    createLogger: () => ({
      warn: warnSpy,
      error: errorSpy,
      info: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      fatal: vi.fn(),
    }),
  };
});

const aggregateType = createTestAggregateType();
const tenantId = createTestTenantId();
const readContext = createTestEventStoreReadContext(tenantId);
const DISPATCH_FAILED = "Event subscriber dispatch failed";

const refusal = new QueueStagingClosedError({
  queueName: "{event-sourcing/jobs}",
  operation: "send",
});
function refusingQueue<Payload extends Record<string, unknown>>(
  error: Error = refusal,
): EventSourcedQueueProcessor<Payload> {
  return {
    send: () => Promise.reject(error),
    sendBatch: () => Promise.reject(error),
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

/** One lane is registered and queued, and its queue refuses. */
function routerRefusingLane(lane: "fold" | "state" | "map" | "foldSubscriber") {
  const queueManager = createMockQueueManager({
    hasProjectionSubscriberQueues: true,
    getProjectionSubscriberQueue: () => refusingQueue(),
  });
  const router = new ProjectionRouter<Event>({
    aggregateType,
    pipelineName: TEST_CONSTANTS.PIPELINE_NAME,
    queueManager,
  });
  if (lane === "fold" || lane === "foldSubscriber") {
    router.registerFoldProjection(createMockFoldProjectionDefinition("traceSummary"));
  }
  if (lane === "fold") {
    vi.spyOn(queueManager, "hasProjectionQueues").mockReturnValue(true);
    vi.spyOn(queueManager, "getProjectionQueue").mockReturnValue(refusingQueue());
  }
  if (lane === "foldSubscriber") {
    router.registerSubscriber("traceSummary", { name: "alerts", handle: vi.fn() });
  }
  if (lane === "map") {
    router.registerMapProjection(createMockMapProjectionDefinition("spans"));
    vi.spyOn(queueManager, "hasHandlerQueues").mockReturnValue(true);
    vi.spyOn(queueManager, "getHandlerQueue").mockReturnValue(refusingQueue());
  }
  if (lane === "state") {
    router.registerStateProjection({
      name: "counterRow",
      version: "2026-09-29",
      eventTypes: [],
      init: () => ({ count: 0 }),
      apply: (state) => state,
      store: { get: async () => ({ kind: "empty" }), store: async () => undefined },
    });
    vi.spyOn(queueManager, "hasStateProjectionQueues").mockReturnValue(true);
    vi.spyOn(queueManager, "getStateProjectionQueue").mockReturnValue(refusingQueue());
  }
  return router;
}

/** Only the subscriber lane is queued, and its queue refuses with `refusal`. */
function routerWhoseQueueRefuses(refusal: Error): ProjectionRouter<Event> {
  // Every other lane answers "not queued", so only the subscriber's send is exercised.
  const queueManager = createMockQueueManager({
    hasSubscriberQueues: true,
    getSubscriberQueue: () => refusingQueue(refusal),
  });
  const router = new ProjectionRouter<Event>({
    aggregateType,
    pipelineName: TEST_CONSTANTS.PIPELINE_NAME,
    queueManager,
  });
  router.registerEventSubscriber({ name: "drainedSubscriber", eventTypes: [], handle: vi.fn() });
  return router;
}

function dispatchOne(router: ProjectionRouter<Event>) {
  const event = createTestEvent(
    TEST_CONSTANTS.AGGREGATE_ID,
    aggregateType,
    tenantId,
    TEST_CONSTANTS.EVENT_TYPE_1,
    1000,
    "2025-12-17",
    {},
    "evt-drained",
  );
  return router.dispatch([event], readContext);
}

function loggedWith(spy: typeof warnSpy): unknown[][] {
  return spy.mock.calls.filter(([, message]) => message === DISPATCH_FAILED);
}

describe("ProjectionRouter dispatch failure log level", () => {
  beforeEach(() => {
    warnSpy.mockClear();
    errorSpy.mockClear();
  });

  describe("given a queue whose drain has finished during shutdown", () => {
    describe("when the router dispatches events to it", () => {
      /** @scenario A dispatch refused because the drain already ended is a warning */
      it("warns with the reason and still hands the events back for re-drive", async () => {
        const router = routerWhoseQueueRefuses(
          new QueueStagingClosedError({ queueName: "{event-sourcing/jobs}", operation: "send" }),
        );

        const failures = await dispatchOne(router);

        expect(failures).toMatchObject([{ kind: "subscriber", lane: "drainedSubscriber" }]);
        expect(loggedWith(errorSpy)).toEqual([]);
        expect(loggedWith(warnSpy)).toEqual([
          [
            expect.objectContaining({ tenantId, reason: expect.stringContaining("drain") }),
            DISPATCH_FAILED,
          ],
        ]);
      });
    });
  });

  describe("given a queue of any other lane whose drain has finished", () => {
    it.each([
      ["fold", "Failed to dispatch batch of events to fold projection queue"],
      ["state", "State projection dispatch failed"],
      ["map", "Failed to dispatch batch of events to map projection queue"],
      ["foldSubscriber", "Failed to dispatch event to subscriber queue"],
    ] as const)("names the project and the reason of a refused %s", async (lane, message) => {
      await dispatchOne(routerRefusingLane(lane));

      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId, reason: expect.stringContaining("drain") }),
        message,
      );
    });
  });

  describe("given a queue that refuses a dispatch for any other reason", () => {
    describe("when the router dispatches events to it", () => {
      /** @scenario Any other dispatch failure is still an error */
      it("logs the failure at error level", async () => {
        const router = routerWhoseQueueRefuses(
          new GroupQueueError({
            queueName: "{event-sourcing/jobs}",
            operation: "send",
            message: "Redis connection lost",
          }),
        );

        const failures = await dispatchOne(router);

        expect(failures).toHaveLength(1);
        expect(loggedWith(warnSpy)).toEqual([]);
        expect(loggedWith(errorSpy)).toHaveLength(1);
      });
    });
  });
});
