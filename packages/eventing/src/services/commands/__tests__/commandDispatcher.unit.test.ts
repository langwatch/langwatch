import { GroupQueueError } from "@langwatch/group-queue";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandHandler } from "../../../commands/command.ts";
import type { CommandSchema } from "../../../commands/commandSchema.ts";
import type { TenantScopedPayload } from "../../../commands/sealedCommand.ts";
import type { AggregateType } from "../../../domain/aggregateType.ts";
import type { CommandType } from "../../../domain/commandType.ts";
import { createTenantId } from "../../../domain/tenantId.ts";
import type { Event } from "../../../domain/types.ts";
import {
  createTestAggregateType,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../__tests__/testHelpers.ts";
import { QueuedCommandPayloadInvalidError, ValidationError } from "../../errorHandling.ts";
import type { ProcessCommandBatchParams, ProcessCommandParams } from "../commandDispatcher.ts";
import {
  parseQueuedCommandPayload,
  processCommand,
  processCommandBatch,
} from "../commandDispatcher.ts";

/** A handler waiting on work still running elsewhere: the queue re-runs it without an attempt. */
const plannedWait = ({ retryable = true }: { retryable?: boolean } = {}) =>
  new GroupQueueError({
    queueName: "test-pipeline",
    operation: "process",
    message: "the work this command waits on is still running",
    waiting: true,
    retryable,
    retryAfterMs: 30_000,
  });

/** es_command_total for the test pipeline's command, by status. */
function commandTotals({
  meter,
  commandType,
}: {
  meter: ReturnType<typeof createRecordingMeterProvider>;
  commandType: string;
}) {
  const of = (status: string) =>
    meter.valueOf("es_command_total", {
      pipeline_name: "test-pipeline",
      command_type: commandType,
      status,
    });
  return { waiting: of("waiting"), failed: of("failed") };
}

describe("processCommand", () => {
  const aggregateType: AggregateType = createTestAggregateType();
  const tenantId = createTestTenantId();
  const commandType: CommandType = "lw.obs.trace.record_span";
  const commandName = "recordSpan";

  // Valid payload that commandSchema.validate will "accept"
  const validPayload = {
    tenantId: TEST_CONSTANTS.TENANT_ID_VALUE,
    occurredAt: TEST_CONSTANTS.BASE_TIMESTAMP,
    someField: "value",
  };

  // Build a valid event via the test helper
  function makeValidEvent(overrides?: Partial<Event>): Event {
    return createTestEvent(
      overrides?.aggregateId ?? TEST_CONSTANTS.AGGREGATE_ID,
      overrides?.aggregateType ?? aggregateType,
      overrides?.tenantId ?? tenantId,
      overrides?.type ?? TEST_CONSTANTS.EVENT_TYPE_1,
      overrides?.createdAt ?? TEST_CONSTANTS.BASE_TIMESTAMP,
    );
  }

  // ---- Reusable mock factories ----

  function createMockCommandSchema(
    overrides?: Partial<CommandSchema<any, CommandType>>,
  ): CommandSchema<any, CommandType> {
    return {
      type: commandType,
      validate: vi.fn().mockReturnValue({
        success: true,
        data: validPayload,
      }),
      ...overrides,
    };
  }

  function createMockHandler(events?: Event[]): CommandHandler<any, Event> {
    return {
      handle: vi.fn().mockResolvedValue(events ?? [makeValidEvent()]),
    };
  }

  function createDefaultParams(
    overrides?: Partial<ProcessCommandParams<Event, TenantScopedPayload>>,
  ): ProcessCommandParams<Event, TenantScopedPayload> {
    return {
      payload: validPayload,
      commandType,
      commandSchema: createMockCommandSchema(),
      handler: createMockHandler(),
      getAggregateId: vi.fn().mockReturnValue(TEST_CONSTANTS.AGGREGATE_ID),
      storeEventsFn: vi.fn().mockResolvedValue(undefined),
      aggregateType,
      commandName,
      pipelineName: "test-pipeline",
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(TEST_CONSTANTS.BASE_TIMESTAMP);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ─── 1. Valid flow ──────────────────────────────────────────────

  describe("when the flow is valid", () => {
    it("validates payload, invokes handler, and stores resulting events", async () => {
      const event = makeValidEvent();
      const handler = createMockHandler([event]);
      const storeEventsFn = vi.fn().mockResolvedValue(undefined);
      const commandSchema = createMockCommandSchema();

      const params = createDefaultParams({
        commandSchema,
        handler,
        storeEventsFn,
      });

      await processCommand(params);

      expect(commandSchema.validate).not.toHaveBeenCalled();
      expect(handler.handle).toHaveBeenCalledOnce();
      expect(storeEventsFn).toHaveBeenCalledWith([event], {
        tenantId: createTenantId(String(validPayload.tenantId)),
      });
    });
  });

  // ─── 2. Schema validation failure ──────────────────────────────

  describe("when schema validation fails", () => {
    it("refuses it non-retryably, naming the command, so the queue dead-letters it", async () => {
      const commandSchema = createMockCommandSchema({
        validate: vi.fn().mockReturnValue({
          success: false,
          error: {
            issues: [{ path: ["tenantId"], message: "Required", code: "invalid_type" }],
          },
        }),
      });

      const params = createDefaultParams({ commandSchema });

      const refusal = (() => {
        try {
          return parseQueuedCommandPayload(params, validPayload);
        } catch (error) {
          return error;
        }
      })();
      expect(refusal).toBeInstanceOf(QueuedCommandPayloadInvalidError);
      expect(refusal).toMatchObject({ retryable: false, commandName, commandType });
    });
  });

  describe("when the handler throws a queue error marked as a wait", () => {
    let meter = createRecordingMeterProvider();
    beforeEach(() => {
      meter = createRecordingMeterProvider();
      meter.install();
    });
    afterEach(() => meter.uninstall());

    /** The command handled by a handler that throws `error`, counted on es_command_total. */
    async function processRefused(error: GroupQueueError) {
      const handler = createApiFixture<CommandHandler<any, Event>>(
        { handle: vi.fn().mockRejectedValue(error) },
        "handler",
      );
      await expect(processCommand(createDefaultParams({ handler }))).rejects.toBe(error);
      return commandTotals({ meter, commandType });
    }

    /** @scenario "A command whose handler waits counts as waiting, not as failed" */
    it("counts the command as waiting, not failed, and rethrows the wait to the queue", async () => {
      expect(await processRefused(plannedWait())).toEqual({ waiting: 1, failed: 0 });
    });

    it("counts a wait the queue will not re-run (marked non-retryable) as failed", async () => {
      expect(await processRefused(plannedWait({ retryable: false }))).toEqual({
        waiting: 0,
        failed: 1,
      });
    });
  });

  // ─── 3. Handler returns undefined ──────────────────────────────

  describe("when the handler returns undefined", () => {
    it("throws ValidationError mentioning 'returned undefined'", async () => {
      const handler: CommandHandler<any, Event> = {
        handle: vi.fn().mockResolvedValue(undefined),
      };

      const params = createDefaultParams({ handler });

      await expect(processCommand(params)).rejects.toThrow(ValidationError);
      await expect(processCommand(params)).rejects.toThrow(/returned undefined/);
    });
  });

  // ─── 5. Handler returns non-array ──────────────────────────────

  describe("when the handler returns a non-array value", () => {
    it("throws ValidationError mentioning 'non-array value'", async () => {
      const handler: CommandHandler<any, Event> = {
        handle: vi.fn().mockResolvedValue("not-an-array" as any),
      };

      const params = createDefaultParams({ handler });

      await expect(processCommand(params)).rejects.toThrow(ValidationError);
      await expect(processCommand(params)).rejects.toThrow(/non-array value/);
    });
  });

  // ─── 6. Handler returns array with undefined at index ──────────

  describe("when the handler returns an array with an undefined element", () => {
    it("throws ValidationError mentioning the index", async () => {
      const handler: CommandHandler<any, Event> = {
        handle: vi.fn().mockResolvedValue([makeValidEvent(), undefined, makeValidEvent()]),
      };

      const params = createDefaultParams({ handler });

      await expect(processCommand(params)).rejects.toThrow(ValidationError);
      await expect(processCommand(params)).rejects.toThrow(/undefined at index 1/);
    });
  });

  // ─── 7. Handler returns invalid event ──────────────────────────

  describe("when the handler returns an invalid event", () => {
    it("throws ValidationError with zod validation details", async () => {
      const invalidEvent = { id: "some-id" }; // missing required fields
      const handler: CommandHandler<any, Event> = {
        handle: vi.fn().mockResolvedValue([invalidEvent]),
      };

      const params = createDefaultParams({ handler });

      await expect(processCommand(params)).rejects.toThrow(ValidationError);
      await expect(processCommand(params)).rejects.toThrow(/invalid event at index 0/);
    });
  });

  // ─── 8. Handler returns empty array ────────────────────────────

  describe("when the handler returns an empty array", () => {
    it("does not call storeEventsFn", async () => {
      const handler = createMockHandler([]);
      const storeEventsFn = vi.fn();

      const params = createDefaultParams({ handler, storeEventsFn });

      await processCommand(params);

      expect(storeEventsFn).not.toHaveBeenCalled();
    });
  });

  describe("when the tenant no longer resolves at append", () => {
    function unknownTenant(): Error {
      const error = new Error('tenant "organization_gone" has no known organisation');
      error.name = "UnknownTenantError";
      return error;
    }

    it("completes as a no-op instead of throwing", async () => {
      const storeEventsFn = vi.fn().mockRejectedValue(unknownTenant());

      await expect(processCommand(createDefaultParams({ storeEventsFn }))).resolves.toBeUndefined();
      expect(storeEventsFn).toHaveBeenCalledTimes(1);
    });

    it("still throws any other store failure so the queue retries it", async () => {
      const storeEventsFn = vi.fn().mockRejectedValue(new Error("ClickHouse unavailable"));

      await expect(processCommand(createDefaultParams({ storeEventsFn }))).rejects.toThrow(
        "ClickHouse unavailable",
      );
    });

    it("completes a coalesced batch as a no-op too", async () => {
      const storeEventsFn = vi.fn().mockRejectedValue(unknownTenant());
      const payload = { ...validPayload, id: "agg-0" };
      const params = {
        ...createDefaultParams({ storeEventsFn }),
        commandSchema: createMockCommandSchema(),
        payloads: [payload],
      };

      await expect(processCommandBatch(params)).resolves.toBeUndefined();
    });
  });

  // ─── 9. Correct tenantId extraction ────────────────────────────

  describe("when extracting tenantId", () => {
    it("uses createTenantId(String(validated.tenantId)) for tenant isolation", async () => {
      const numericTenantPayload = {
        tenantId: 12345,
        occurredAt: TEST_CONSTANTS.BASE_TIMESTAMP,
      };

      const commandSchema = createMockCommandSchema({
        validate: vi.fn().mockReturnValue({
          success: true,
          data: numericTenantPayload,
        }),
      });

      const storeEventsFn = vi.fn().mockResolvedValue(undefined);
      const handler = createMockHandler();

      const params = createDefaultParams({
        commandSchema,
        handler,
        storeEventsFn,
        payload: numericTenantPayload as any,
      });

      await processCommand(params);

      // storeEventsFn should receive the stringified tenantId
      const expectedTenantId = createTenantId("12345");
      expect(storeEventsFn).toHaveBeenCalledWith(expect.any(Array), {
        tenantId: expectedTenantId,
      });
    });

    it("passes validated payload (not raw) to getAggregateId", async () => {
      const getAggregateId = vi.fn().mockReturnValue("agg-from-validated");
      const commandSchema = createMockCommandSchema();

      const params = createDefaultParams({ getAggregateId, commandSchema });

      await processCommand(params);

      expect(getAggregateId).toHaveBeenCalledWith(validPayload);
    });
  });
});

// ADR-066 pillar 2 — coalesced same-command batch collapses N appends into one
// storeEvents call. See packages/eventing/specs/producer-append-coalescing.feature.
describe("processCommandBatch", () => {
  const aggregateType: AggregateType = createTestAggregateType();
  const commandType: CommandType = "lw.obs.trace.record_span";
  const commandName = "recordSpan";

  const payloadFor = (n: number): { tenantId: string } & Record<string, unknown> => ({
    tenantId: TEST_CONSTANTS.TENANT_ID_VALUE,
    occurredAt: TEST_CONSTANTS.BASE_TIMESTAMP + n,
    id: `agg-${n}`,
  });

  function makeValidEvent(): Event {
    return createTestEvent(
      TEST_CONSTANTS.AGGREGATE_ID,
      aggregateType,
      createTestTenantId(),
      TEST_CONSTANTS.EVENT_TYPE_1,
      TEST_CONSTANTS.BASE_TIMESTAMP,
    );
  }

  // A valid event carrying an idempotency key derived from its command, so the
  // store call can be asserted to preserve every payload's event and its key.
  function eventWithKey(key: string): Event {
    return { ...makeValidEvent(), idempotencyKey: key };
  }

  // Schema mock that echoes the payload as validated data, so each payload keeps
  // its own tenantId / id through validation (unlike the single-path fixture,
  // which returns one shared payload).
  function createEchoCommandSchema(
    overrides?: Partial<CommandSchema<any, CommandType>>,
  ): CommandSchema<any, CommandType> {
    return {
      type: commandType,
      validate: vi.fn().mockImplementation((p: any) => ({
        success: true,
        data: p,
      })),
      ...overrides,
    };
  }

  function createDefaultBatchParams(
    overrides?: Partial<ProcessCommandBatchParams<Event, TenantScopedPayload>>,
  ): ProcessCommandBatchParams<Event, TenantScopedPayload> {
    return {
      payloads: [payloadFor(0)],
      commandType,
      commandSchema: createEchoCommandSchema(),
      handler: {
        handle: vi.fn(async (command: any) => [eventWithKey(`k-${command.aggregateId}`)]),
      },
      getAggregateId: vi.fn((p: any) => p.id ?? TEST_CONSTANTS.AGGREGATE_ID),
      storeEventsFn: vi.fn().mockResolvedValue(undefined),
      aggregateType,
      commandName,
      pipelineName: "test-pipeline",
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(TEST_CONSTANTS.BASE_TIMESTAMP);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("given several same-command payloads across aggregates", () => {
    describe("when the batch is processed", () => {
      /** @scenario 'many items for one aggregate become one insert' */
      /** @scenario 'coalescing preserves every item' */
      it("stores every payload's events in one call with idempotency keys preserved", async () => {
        const storeEventsFn = vi.fn().mockResolvedValue(undefined);
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1), payloadFor(2)],
          storeEventsFn,
        });

        await processCommandBatch(params);

        expect(storeEventsFn).toHaveBeenCalledTimes(1);
        const [events, context] = storeEventsFn.mock.calls[0]!;
        expect((events as Event[]).map((e) => e.idempotencyKey)).toEqual([
          "k-agg-0",
          "k-agg-1",
          "k-agg-2",
        ]);
        expect(context).toEqual({
          tenantId: createTenantId(TEST_CONSTANTS.TENANT_ID_VALUE),
        });
      });
    });
  });

  describe("given a handler with its own batch path", () => {
    describe("when the batch is processed", () => {
      it("hands it every command in one call and stores each command's events in order", async () => {
        const storeEventsFn = vi.fn().mockResolvedValue(undefined);
        const calls: string[][] = [];
        const handle = vi.fn(async () => {
          throw new Error("the per-command path must not run");
        });
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1), payloadFor(2)],
          storeEventsFn,
          handler: {
            handle,
            handleBatch: async (commands) => {
              calls.push(commands.map((command) => command.aggregateId));
              return commands.map((command) => [eventWithKey(`k-${command.aggregateId}`)]);
            },
          },
        });

        await processCommandBatch(params);

        expect(calls).toEqual([["agg-0", "agg-1", "agg-2"]]);
        expect(handle).not.toHaveBeenCalled();
        const [events] = storeEventsFn.mock.calls[0]!;
        expect((events as Event[]).map((e) => e.idempotencyKey)).toEqual([
          "k-agg-0",
          "k-agg-1",
          "k-agg-2",
        ]);
      });

      it("refuses an answer that does not hold one result per command", async () => {
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1)],
          handler: {
            handle: vi.fn(),
            handleBatch: async () => [[makeValidEvent()]],
          },
        });

        await expect(processCommandBatch(params)).rejects.toBeInstanceOf(ValidationError);
      });

      it("refuses an answer missing one command's result", async () => {
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1)],
          handler: {
            handle: vi.fn(),
            handleBatch: async () => {
              const answer: Event[][] = [[makeValidEvent()]];
              answer.length = 2;
              return answer;
            },
          },
        });

        await expect(processCommandBatch(params)).rejects.toBeInstanceOf(ValidationError);
      });
    });
  });

  describe("given a batch whose handler throws a queue error marked as a wait", () => {
    describe("when the batch is processed", () => {
      /** @scenario "A command whose handler waits counts as waiting, not as failed" */
      it("counts every attempted command as waiting, not failed, and rethrows the wait", async ({
        onTestFinished,
      }) => {
        const meter = createRecordingMeterProvider();
        meter.install();
        onTestFinished(() => meter.uninstall());
        const wait = plannedWait();
        const handler = createApiFixture<CommandHandler<any, Event>>(
          {
            handle: vi.fn(async (command: any) => {
              if (command.aggregateId === "agg-1") throw wait;
              return [eventWithKey(`k-${command.aggregateId}`)];
            }),
          },
          "handler",
        );
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1)],
          handler,
        });

        await expect(processCommandBatch(params)).rejects.toBe(wait);

        expect(commandTotals({ meter, commandType })).toEqual({ waiting: 2, failed: 0 });
      });
    });
  });

  describe("given payloads from two different tenants", () => {
    describe("when the batch is processed", () => {
      it("throws ValidationError before storing", async () => {
        const storeEventsFn = vi.fn();
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), { ...payloadFor(1), tenantId: "other-tenant" }],
          storeEventsFn,
        });

        await expect(processCommandBatch(params)).rejects.toThrow(/mixes tenants/);
        expect(storeEventsFn).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a handler with post-store cleanup", () => {
    describe("when the batch is stored", () => {
      it("runs cleanup once per handled command", async () => {
        const cleanupAfterStore = vi.fn().mockResolvedValue(undefined);
        const handler = {
          handle: vi.fn(async (command: any) => [eventWithKey(`k-${command.aggregateId}`)]),
          cleanupAfterStore,
        };
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1)],
          handler,
          storeEventsFn: vi.fn().mockResolvedValue(undefined),
        });

        await processCommandBatch(params);

        expect(cleanupAfterStore).toHaveBeenCalledTimes(2);
      });
    });

    // The single path gates cleanup behind `events.length > 0`. A handler that
    // legitimately returns nothing for one payload — a malformed exemplar, say
    // — must not have its cleanup run off the back of a batch-mate's append,
    // or a resource is released for a command that never became durable.
    describe("when one command in the batch produces no events", () => {
      it("runs cleanup only for the commands that contributed events", async () => {
        const cleanupAfterStore = vi.fn().mockResolvedValue(undefined);
        const handler = {
          handle: vi.fn(async (command: any) =>
            command.aggregateId === "agg-1" ? [] : [eventWithKey(`k-${command.aggregateId}`)],
          ),
          cleanupAfterStore,
        };
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1), payloadFor(2)],
          handler,
          storeEventsFn: vi.fn().mockResolvedValue(undefined),
        });

        await processCommandBatch(params);

        expect(cleanupAfterStore.mock.calls.map(([command]) => command.aggregateId)).toEqual([
          "agg-0",
          "agg-2",
        ]);
      });
    });

    describe("when one command's cleanup rejects", () => {
      /** @contract 'a cleanup failure must never roll back durable events' */
      it("still resolves, stores once, and runs the remaining cleanups", async () => {
        const cleanupAfterStore = vi.fn(async (command: any) => {
          if (command.aggregateId === "agg-1") {
            throw new Error("cleanup boom");
          }
        });
        const handler = {
          handle: vi.fn(async (command: any) => [eventWithKey(`k-${command.aggregateId}`)]),
          cleanupAfterStore,
        };
        const storeEventsFn = vi.fn().mockResolvedValue(undefined);
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1), payloadFor(2)],
          handler,
          storeEventsFn,
        });

        await expect(processCommandBatch(params)).resolves.toBeUndefined();

        // The durable append happened exactly once, and the failing cleanup
        // neither rolled it back nor stopped the other commands' cleanups.
        expect(storeEventsFn).toHaveBeenCalledTimes(1);
        expect(cleanupAfterStore).toHaveBeenCalledTimes(3);
        expect(cleanupAfterStore.mock.calls.map(([command]) => command.aggregateId)).toEqual([
          "agg-0",
          "agg-1",
          "agg-2",
        ]);
      });
    });
  });

  describe("given every handler returns no events", () => {
    describe("when the batch is processed", () => {
      it("skips the store call", async () => {
        const storeEventsFn = vi.fn();
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1)],
          handler: { handle: vi.fn().mockResolvedValue([]) },
          storeEventsFn,
        });

        await processCommandBatch(params);

        expect(storeEventsFn).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a handler that throws on one payload", () => {
    describe("when the batch is processed", () => {
      it("fails the whole batch without storing", async () => {
        const storeEventsFn = vi.fn();
        const handler = {
          handle: vi.fn(async (command: any) => {
            if (command.aggregateId === "agg-1") {
              throw new Error("handler boom");
            }
            return [eventWithKey(`k-${command.aggregateId}`)];
          }),
        };
        const params = createDefaultBatchParams({
          payloads: [payloadFor(0), payloadFor(1), payloadFor(2)],
          handler,
          storeEventsFn,
        });

        await expect(processCommandBatch(params)).rejects.toThrow("handler boom");
        expect(storeEventsFn).not.toHaveBeenCalled();
      });
    });
  });

  describe("given an empty payload list", () => {
    describe("when the batch is processed", () => {
      it("does nothing", async () => {
        const storeEventsFn = vi.fn();
        const handler = { handle: vi.fn() };
        const params = createDefaultBatchParams({
          payloads: [],
          handler,
          storeEventsFn,
        });

        await processCommandBatch(params);

        expect(handler.handle).not.toHaveBeenCalled();
        expect(storeEventsFn).not.toHaveBeenCalled();
      });
    });
  });
});
