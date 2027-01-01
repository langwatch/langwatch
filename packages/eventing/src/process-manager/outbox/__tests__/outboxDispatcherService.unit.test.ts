import { HandledError } from "@langwatch/handled-error";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as metricsModule from "../../../metrics.ts";
import {
  type PilotState,
  pilotDefinition,
  pilotEvent,
  pilotRef,
  T0,
} from "../../__tests__/helpers/pilotProcess.fixture.ts";
import { ProcessManagerService } from "../../processManagerService.ts";
import { InMemoryProcessStore } from "../../stores/inMemoryProcessStore.ts";
import { runOutsideDelivery, trackDeliveryProgress } from "../deliveryProgress.ts";
import {
  type DispatchableMessage,
  type DispatchReport,
  type IntentHandler,
  OutboxDispatcherService,
} from "../outboxDispatcherService.ts";

const { observeDispatchLag } = vi.hoisted(() => ({
  observeDispatchLag: vi.fn(),
}));
vi.mock("../../../metrics.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof metricsModule>()),
  observeEsProcessOutboxDispatchLag: observeDispatchLag,
}));

/** A store whose lease renewals never land: the worker holding the lease is gone. */
function withoutRenewals(store: InMemoryProcessStore): InMemoryProcessStore {
  return new Proxy(store, {
    get(target, property, receiver) {
      if (property === "renewLease") return () => new Promise(() => undefined);
      return Reflect.get(target, property, receiver);
    },
  });
}

/** A short lease and silence limit, polled in steps, so a test walks minutes in a few ticks. */
const SILENCE = { leaseDurationMs: 30_000, maxSilenceMs: 60_000, stepMs: 10_000 } as const;

/** A handler that, until finished, waits a step and, when calling, reads a tracked repository. */
function repositoryCaller({ calling, stepMs }: { calling: boolean; stepMs: number }) {
  const repository = trackDeliveryProgress({ read: () => Promise.resolve("row") });
  let finished = false;
  const handler = async (): Promise<void> => {
    while (!finished) {
      if (calling) await repository.read();
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };
  return { handler, finish: () => (finished = true) };
}

/** A hung handler whose only activity is a lock renewal on a real timer, armed as `arm` says. */
function lockRenewingHang({
  everyMs,
  arm,
}: {
  everyMs: number;
  arm: (start: () => NodeJS.Timeout) => NodeJS.Timeout;
}) {
  const renew = vi.fn(() => Promise.resolve(true));
  const lock = trackDeliveryProgress({ renew });
  let release: () => void = () => undefined;
  const handler = async (): Promise<void> => {
    const timer = arm(() => setInterval(() => void lock.renew(), everyMs));
    await new Promise<void>((resolve) => (release = resolve));
    clearInterval(timer);
  };
  return { handler, finish: () => release(), renew };
}

/** Holds a hung handler on real timers past a short silence limit; answers whether it warned. */
async function holdHungOnRealTimers({
  store,
  arm,
}: {
  store: InMemoryProcessStore;
  arm: (start: () => NodeJS.Timeout) => NodeJS.Timeout;
}) {
  const { logger, lines } = createTestLogger();
  const hang = lockRenewingHang({ everyMs: 10, arm });
  const holder = new OutboxDispatcherService({
    store,
    handlers: { "worker-dispatch": hang.handler },
    leaseDurationMs: 90,
    maxSilenceMs: 60,
    logger,
  });
  const run = holder.runOnce({ now: Date.now() });
  await new Promise((resolve) => setTimeout(resolve, 300));
  hang.finish();
  await run;
  return { renewals: hang.renew.mock.calls.length, warned: lines.findLine("warn", "no call") };
}

/** Runs a holder for three minutes beside a polling rival; reports when the rival took over. */
async function holdBesideRival({
  store,
  caller,
}: {
  store: InMemoryProcessStore;
  caller: { handler: () => Promise<void>; finish: () => void };
}) {
  const { leaseDurationMs, maxSilenceMs, stepMs } = SILENCE;
  const { logger, lines } = createTestLogger();
  const holder = new OutboxDispatcherService({
    store,
    handlers: { "worker-dispatch": caller.handler },
    leaseDurationMs,
    maxSilenceMs,
    logger,
  });
  const rivalHandler = vi.fn().mockResolvedValue(undefined);
  const rival = new OutboxDispatcherService({
    store,
    handlers: { "worker-dispatch": rivalHandler },
    leaseDurationMs,
  });
  const startedAt = Date.now();
  const run = holder.runOnce({ now: startedAt });
  let takenAfterMs: number | null = null;
  for (let elapsed = stepMs; elapsed <= 180_000; elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
    await rival.runOnce({ now: Date.now() });
    takenAfterMs ??= rivalHandler.mock.calls.length > 0 ? Date.now() - startedAt : null;
  }
  caller.finish();
  await vi.advanceTimersByTimeAsync(stepMs);
  return { report: await run, takenAfterMs, lines };
}

/** Fails one attempt on the default backoff; answers the first probe offset that redelivers. */
async function redeliveryDelay({
  store,
  random,
  error,
  probes,
}: {
  store: InMemoryProcessStore;
  random: () => number;
  error: Error;
  probes: number[];
}): Promise<number | undefined> {
  const handler = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined);
  const dispatcher = new OutboxDispatcherService({
    store,
    handlers: { "worker-dispatch": handler },
    random,
    // A frozen clock, so no real time passes between the lease and the failure.
    clock: () => T0,
  });
  await dispatcher.runOnce({ now: T0 });
  for (const offset of probes) {
    await dispatcher.runOnce({ now: T0 + offset });
    if (handler.mock.calls.length === 2) return offset;
  }
  return undefined;
}

describe("OutboxDispatcherService", () => {
  let store: InMemoryProcessStore;
  let service: ProcessManagerService<PilotState>;

  beforeEach(() => {
    observeDispatchLag.mockClear();
    store = InMemoryProcessStore.createForTesting();
    service = new ProcessManagerService({
      definition: pilotDefinition,
      store,
    });
  });

  async function commitStartedTurn(): Promise<void> {
    await service.handleEvent({
      envelope: pilotEvent({ eventId: "evt_start" }),
      now: T0,
    });
  }

  describe("given a pending worker-dispatch intent", () => {
    beforeEach(commitStartedTurn);

    describe("when the database pressure gate has no room", () => {
      /** @scenario "A refused intent spends no attempt" */
      it("releases the lease, keeps the message's attempts and never runs the handler", async () => {
        const handler = vi.fn().mockResolvedValue(undefined);
        const release = vi.fn();
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          admission: { tryAcquire: () => false, release },
        });

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.released).toEqual(["dispatch:turn_1:1"]);
        expect(report.refused).toEqual(["dispatch:turn_1:1"]);
        expect(handler).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
        const [message] = await store.findMessagesByRef({ ref: pilotRef });
        expect(message).toMatchObject({ attempts: 0, status: "pending" });
      });
    });

    describe("when the database pressure gate has room", () => {
      it("gives the slot back once the handler settles, failed or not", async () => {
        const release = vi.fn();
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(new Error("refused")) },
          admission: { tryAcquire: () => true, release },
        });

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.retried).toEqual(["dispatch:turn_1:1"]);
        expect(release).toHaveBeenCalledTimes(1);
      });

      /** @scenario "A slot comes back when the acknowledgement cannot be written" */
      it("gives the slot back when neither outcome can be written and the drain ends", async () => {
        const release = vi.fn();
        const failure = new Error("connection terminated");
        vi.spyOn(store, "markDispatched").mockRejectedValue(failure);
        vi.spyOn(store, "markFailed").mockRejectedValue(failure);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockResolvedValue(undefined) },
          admission: { tryAcquire: () => true, release },
        });

        await expect(dispatcher.runOnce({ now: T0 + 1 })).rejects.toBe(failure);

        expect(release).toHaveBeenCalledTimes(1);
      });
    });

    describe("when the dispatcher runs", () => {
      it("tells the handler when its lease lapses", async () => {
        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 45_000,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        const { message } = handler.mock.calls[0]![0] as {
          message: DispatchableMessage;
        };
        // Anchored at the drain's own clock, which is where the store anchored
        // the lease, so a handler can bound paid work by the same instant the
        // store will hand the message to someone else at.
        expect(message.leaseExpiresAt).toBe(T0 + 1 + 45_000);
      });

      it("invokes the handler with the message identity and payload", async () => {
        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
        });

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toEqual(["dispatch:turn_1:1"]);
        expect(handler).toHaveBeenCalledTimes(1);
        const { message } = handler.mock.calls[0]![0] as {
          message: DispatchableMessage;
        };
        expect(message).toMatchObject({
          processName: pilotRef.processName,
          projectId: pilotRef.projectId,
          processKey: pilotRef.processKey,
          tenantId: "tenant_1",
          messageKey: "dispatch:turn_1:1",
          intentType: "worker-dispatch",
          sourceEventId: "evt_start",
          attempt: 1,
          payload: {
            turnId: "turn_1",
            generation: 1,
            handoffKey: "handoff:turn_1",
          },
        });
      });

      it("does not redeliver a dispatched message", async () => {
        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
        });

        await dispatcher.runOnce({ now: T0 + 1 });
        const second = await dispatcher.runOnce({ now: T0 + 60_000 });

        expect(second.dispatched).toEqual([]);
        expect(handler).toHaveBeenCalledTimes(1);
      });
    });

    describe("when the handler fails on the first attempt", () => {
      it("redelivers the same logical message after the retry delay (at-least-once)", async () => {
        const handler = vi
          .fn()
          .mockRejectedValueOnce(new Error("worker unavailable"))
          .mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 5_000,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);

        const tooSoon = await dispatcher.runOnce({ now: T0 + 2 });
        expect(tooSoon.dispatched).toEqual([]);
        expect(tooSoon.retried).toEqual([]);

        const second = await dispatcher.runOnce({ now: T0 + 1 + 5_000 });
        expect(second.dispatched).toEqual(["dispatch:turn_1:1"]);
        expect(handler).toHaveBeenCalledTimes(2);

        const attempts = handler.mock.calls.map(
          (call) => (call[0] as { message: DispatchableMessage }).message,
        );
        expect(attempts[0]!.messageKey).toBe(attempts[1]!.messageKey);
        expect(attempts.map((message) => message.attempt)).toEqual([1, 2]);
      });

      it("uses a provider Retry-After as a floor over exponential backoff", async () => {
        const handler = vi
          .fn()
          .mockRejectedValueOnce(Object.assign(new Error("slow down"), { retryAfterMs: 90_000 }))
          .mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 5_000,
        });

        await dispatcher.runOnce({ now: T0 + 1 });
        await dispatcher.runOnce({ now: T0 + 5_001 });
        expect(handler).toHaveBeenCalledTimes(1);

        await dispatcher.runOnce({ now: T0 + 90_001 });
        expect(handler).toHaveBeenCalledTimes(2);
      });

      /** @scenario "Retries are spread out" */
      it.each([
        { draw: 0, delayMs: 1_000 },
        { draw: 0.5, delayMs: 1_125 },
        { draw: 0.9999, delayMs: 1_249 },
      ])(
        "stretches the default backoff by 1x to 1.25x, never shorter (draw $draw)",
        async ({ draw, delayMs }) => {
          const delay = await redeliveryDelay({
            store,
            random: () => draw,
            error: new Error("worker unavailable"),
            probes: [999, delayMs - 1, delayMs],
          });
          expect(delay).toBe(delayMs);
        },
      );

      /** @scenario "Retries are spread out" */
      it("stretches a provider Retry-After by the same factor, never below it", async () => {
        const delay = await redeliveryDelay({
          store,
          random: () => 0.5,
          error: Object.assign(new Error("slow down"), { retryAfterMs: 7_000 }),
          probes: [6_999, 7_874, 7_875],
        });
        expect(delay).toBe(7_875);
      });

      it("waits the longer of a rate limit's Retry-After and its capacity wait, and keeps the attempt", async () => {
        const delay = await redeliveryDelay({
          store,
          random: () => 0,
          error: Object.assign(new Error("HTTP 429"), {
            retryable: true,
            rateLimited: true,
            retryAfterMs: 90_000,
          }),
          probes: [89_999, 90_000],
        });
        expect(delay).toBe(90_000);
      });

      /** @scenario "Retries are spread out" */
      it("counts a Retry-After from when the handler failed, not from the drain", async () => {
        let elapsed = 0;
        const handler = vi
          .fn()
          .mockImplementationOnce(async () => {
            elapsed += 4_000;
            throw Object.assign(new Error("slow down"), { retryAfterMs: 7_000 });
          })
          .mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          random: () => 0,
          clock: () => elapsed,
        });
        await dispatcher.runOnce({ now: T0 });
        await dispatcher.runOnce({ now: T0 + 10_999 });
        expect(handler).toHaveBeenCalledTimes(1);
        await dispatcher.runOnce({ now: T0 + 11_000 });
        expect(handler).toHaveBeenCalledTimes(2);
      });
    });

    describe("when the handler keeps failing past maxAttempts", () => {
      it("marks the message dead and stops leasing it", async () => {
        const handler = vi.fn().mockRejectedValue(new Error("always broken"));
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);
        const second = await dispatcher.runOnce({ now: T0 + 2_000 });
        expect(second.dead).toEqual(["dispatch:turn_1:1"]);

        const third = await dispatcher.runOnce({ now: T0 + 60_000 });
        expect(third.dispatched).toEqual([]);
        expect(third.retried).toEqual([]);
        expect(handler).toHaveBeenCalledTimes(2);
      });
    });

    describe("when failed deliveries are recorded to the attempt log", () => {
      /** @scenario Each failed delivery records why it failed */
      it("appends one entry per failed attempt, oldest first, with the killer marked dead", async () => {
        // DispatchError's shape: a deliberately-written delivery diagnostic,
        // which the attempt log preserves verbatim.
        const transient = Object.assign(new Error("receiver returned 503"), {
          name: "DispatchError",
          retryable: true,
        });
        const handler = vi.fn().mockRejectedValue(transient);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
        });

        await dispatcher.runOnce({ now: T0 + 1 });
        await dispatcher.runOnce({ now: T0 + 2_000 });

        const attempts = store.findFailedAttempts({
          processName: pilotRef.processName,
          projectId: pilotRef.projectId,
          messageKey: "dispatch:turn_1:1",
        });
        expect(attempts.map((a) => a.attempt)).toEqual([1, 2]);
        expect(attempts[0]?.outcome).toBe("retry_scheduled");
        expect(attempts[1]?.outcome).toBe("dead");
        expect(attempts[1]?.errorMessage).toBe("receiver returned 503");
      });

      it("redacts the diagnostic for an untyped error, which can carry anything", async () => {
        const handler = vi.fn().mockRejectedValue(new Error("raw payload: sk-secret"));
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        const attempts = store.findFailedAttempts({
          processName: pilotRef.processName,
          projectId: pilotRef.projectId,
          messageKey: "dispatch:turn_1:1",
        });
        expect(attempts[0]?.errorMessage).not.toContain("sk-secret");
      });

      it("redacts an error that merely claims to be retryable", async () => {
        // `retryable` alone is not proof of provenance: anything can carry it,
        // and only our own class stamps the DispatchError name.
        const impostor = Object.assign(new Error("raw payload: sk-secret"), {
          retryable: true,
        });
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(impostor) },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        const attempts = store.findFailedAttempts({
          processName: pilotRef.processName,
          projectId: pilotRef.projectId,
          messageKey: "dispatch:turn_1:1",
        });
        expect(attempts[0]?.errorMessage).not.toContain("sk-secret");
      });

      /** @scenario "A redacted delivery failure keeps where it failed in the server log" */
      it("logs the cause's class and stack frames but never its message", async () => {
        const { logger, lines } = createTestLogger();
        const cause = new TypeError("Cannot read properties of null (reading 'sk-secret')");
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(cause) },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
          logger,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        const attempts = store.findFailedAttempts({
          processName: pilotRef.processName,
          projectId: pilotRef.projectId,
          messageKey: "dispatch:turn_1:1",
        });
        expect(attempts[0]?.errorMessage).toBe("Operation failed; sensitive details were omitted");
        expect(lines.filter((l) => String(l.msg).includes("redacted cause"))).toHaveLength(1);
        const line = lines.findLine("warn", "redacted cause");
        expect(line).toMatchObject({
          messageKey: "dispatch:turn_1:1",
          attempt: 1,
          causeType: "TypeError",
        });
        const frames = line?.causeStackFrames;
        expect(frames).toEqual(expect.arrayContaining([expect.stringMatching(/^at /)]));
        expect(JSON.stringify(line)).not.toContain("sk-secret");
        expect(line).not.toHaveProperty("payload");
        expect(line).not.toHaveProperty("error");
      });

      describe("given a foreign message that spans lines shaped like stack frames", () => {
        /** @scenario "A redacted delivery failure keeps where it failed in the server log" */
        it("keeps every line of the message out of the logged frames", async () => {
          const { logger, lines } = createTestLogger();
          const cause = new Error(
            "boom\n    at Authorization: Bearer sk-secret\n    at leak (/sk-secret.js:1:2)",
          );
          const dispatcher = new OutboxDispatcherService({
            store,
            handlers: { "worker-dispatch": vi.fn().mockRejectedValue(cause) },
            retryDelayMs: () => 1_000,
            maxAttempts: 2,
            logger,
          });

          await dispatcher.runOnce({ now: T0 + 1 });

          const line = lines.findLine("warn", "redacted cause");
          expect(line?.causeStackFrames).not.toHaveLength(0);
          expect(JSON.stringify(line)).not.toContain("sk-secret");
        });

        /** @scenario "A redacted delivery failure keeps where it failed in the server log" */
        it("keeps a multi-line name that repeats the message out of the logged frames", async () => {
          const { logger, lines } = createTestLogger();
          const cause = new Error("boom");
          cause.name = "boom\n    at leak (/sk-secret.js:1:2)\nVendorError";
          cause.stack = `${cause.name}: boom\n    at run (/app/handler.js:3:4)`;
          const dispatcher = new OutboxDispatcherService({
            store,
            handlers: { "worker-dispatch": vi.fn().mockRejectedValue(cause) },
            retryDelayMs: () => 1_000,
            maxAttempts: 2,
            logger,
          });

          await dispatcher.runOnce({ now: T0 + 1 });

          const line = lines.findLine("warn", "redacted cause");
          expect(line?.causeStackFrames).toEqual(["at run (/app/handler.js:3:4)"]);
        });
      });

      describe("when a redacted cause is logged", () => {
        /** @scenario "A redacted cause is logged at the level of the delivery outcome" */
        it.each([
          ["a scheduled retry", 2, {}, "warn", "error"],
          [
            "a customer-fault dead-letter",
            1,
            { code: "invalid_action", fault: "customer" },
            "warn",
            "error",
          ],
          [
            "a platform dead-letter",
            1,
            { code: "internal_failure", fault: "platform" },
            "error",
            "warn",
          ],
          ["an unattributed dead-letter", 1, {}, "error", "warn"],
        ] as const)("logs %s at %s", async (_outcome, maxAttempts, fields, level, other) => {
          const { logger, lines } = createTestLogger();
          const dispatcher = new OutboxDispatcherService({
            store,
            handlers: {
              "worker-dispatch": vi
                .fn()
                .mockRejectedValue(Object.assign(new Error("third-party text"), fields)),
            },
            retryDelayMs: () => 1_000,
            maxAttempts,
            logger,
          });

          await dispatcher.runOnce({ now: T0 + 1 });

          expect(lines.findLine(level, "redacted cause")).toBeDefined();
          expect(lines.findLine(other, "redacted cause")).toBeUndefined();
        });
      });

      it("logs no extra cause for an error whose message we wrote", async () => {
        const { logger, lines } = createTestLogger();
        const dispatchError = Object.assign(new Error("receiver returned 503"), {
          name: "DispatchError",
          retryable: true,
        });
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(dispatchError) },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
          logger,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        expect(lines.findLine("warn", "redacted cause")).toBeUndefined();
        expect(lines.findLine("error", "redacted cause")).toBeUndefined();
      });

      describe("when the message is dead-lettered", () => {
        const DEAD_LINE = "exhausted delivery attempts";

        async function deadLetterOn(error: unknown) {
          const { logger, lines } = createTestLogger();
          const dispatcher = new OutboxDispatcherService({
            store,
            handlers: { "worker-dispatch": vi.fn().mockRejectedValue(error) },
            retryDelayMs: () => 1_000,
            maxAttempts: 1,
            logger,
          });
          const report = await dispatcher.runOnce({ now: T0 + 1 });
          expect(report.dead).toEqual(["dispatch:turn_1:1"]);
          return lines;
        }

        /** @scenario "A message dead-lettered by the customer's own setup is logged as a warning" */
        it("logs a customer-fault dead-letter at warn, even after serialisation", async () => {
          const serialised = Object.assign(new Error("invalid_action"), {
            code: "invalid_action",
            fault: "customer",
            retryable: false,
          });

          const lines = await deadLetterOn(serialised);

          expect(lines.findLine("warn", DEAD_LINE)).toBeDefined();
          expect(lines.findLine("error", "")).toBeUndefined();
        });

        /** @scenario "A message dead-lettered by our own or a provider's failure is logged as an error" */
        it.each([
          ["platform", { code: "internal_failure", fault: "platform" }],
          ["provider", { code: "provider_failure", fault: "provider" }],
          ["unattributed", {}],
        ])("logs a %s dead-letter at error", async (_fault, fields) => {
          const lines = await deadLetterOn(Object.assign(new Error("failed"), fields));

          expect(lines.findLine("error", DEAD_LINE)).toBeDefined();
          expect(lines.findLine("warn", DEAD_LINE)).toBeUndefined();
        });
      });

      /** @scenario A recording failure never fails the delivery accounting */
      it("retries and retires exactly as it would have when the attempt log write throws", async () => {
        const failingStore = new Proxy(store, {
          get(target, prop, receiver) {
            if (prop === "recordFailedAttempt") {
              return () => Promise.reject(new Error("attempt log down"));
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        const handler = vi.fn().mockRejectedValue(new Error("always broken"));
        const dispatcher = new OutboxDispatcherService({
          store: failingStore,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 2,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);
        const second = await dispatcher.runOnce({ now: T0 + 2_000 });
        expect(second.dead).toEqual(["dispatch:turn_1:1"]);

        // The missing attempt entry is the only loss.
        expect(
          store.findFailedAttempts({
            processName: pilotRef.processName,
            projectId: pilotRef.projectId,
            messageKey: "dispatch:turn_1:1",
          }),
        ).toEqual([]);
      });
    });

    describe("when the handler throws a terminal error", () => {
      /** @scenario A permanent receiver error retires the batch immediately */
      it("dead-letters on that attempt instead of burning the remaining ladder", async () => {
        const terminal = Object.assign(new Error("HTTP 404"), {
          retryable: false,
        });
        const handler = vi.fn().mockRejectedValue(terminal);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.dead).toEqual(["dispatch:turn_1:1"]);
        expect(first.retried).toEqual([]);

        const second = await dispatcher.runOnce({ now: T0 + 60_000 });
        expect(second.dispatched).toEqual([]);
        expect(second.retried).toEqual([]);
        expect(handler).toHaveBeenCalledTimes(1);
      });
    });

    describe("when the handler is refused because its project no longer exists", () => {
      /** Shaped as project's contract refusal: a handled error recognised by its code. */
      class ProjectNotFound extends HandledError {
        constructor() {
          super("project_not_found", "Project not found", { httpStatus: 404 });
        }
      }

      let meter = createRecordingMeterProvider();
      beforeEach(() => {
        meter = createRecordingMeterProvider();
        meter.install();
      });
      afterEach(() => meter.uninstall());

      /** @scenario "A process-manager outbox message whose project no longer exists is retired as completed" */
      it("retires the message as dispatched with a warning, neither dead nor retried", async () => {
        const { logger, lines } = createTestLogger();
        const handler = vi
          .fn()
          .mockRejectedValue(new Error("lookup failed", { cause: new ProjectNotFound() }));
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
          logger,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first).toMatchObject({ dispatched: ["dispatch:turn_1:1"], dead: [], retried: [] });
        expect(lines.findLine("warn", "no longer exists")).toBeDefined();

        const second = await dispatcher.runOnce({ now: T0 + 60_000 });
        expect(second.dispatched).toEqual([]);
        expect(handler).toHaveBeenCalledTimes(1);
      });

      /** @scenario "A job or outbox message completed because its project is gone is counted" */
      it("counts the retirement once, under the outbox queue and its intent type", async () => {
        const handler = vi.fn().mockRejectedValue(new ProjectNotFound());
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        await dispatcher.runOnce({ now: T0 + 1 });

        expect(
          meter.valueOf("es_jobs_project_gone_total", {
            queue: "process_outbox",
            job_type: "worker-dispatch",
          }),
        ).toBe(1);
      });
    });

    describe("when the handler throws a retryable-true error", () => {
      it("classifies it as retried and re-dispatches after the delay", async () => {
        const transient = Object.assign(new Error("HTTP 503"), {
          retryable: true,
        });
        const handler = vi.fn().mockRejectedValue(transient);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);
        expect(first.dead).toEqual([]);

        // The ladder is real: past the delay the same message dispatches
        // again as attempt two.
        const second = await dispatcher.runOnce({ now: T0 + 1_100 });
        expect(second.retried).toEqual(["dispatch:turn_1:1"]);
        expect(handler).toHaveBeenCalledTimes(2);
      });
    });

    describe("when the handler is refused as clickhouse_unavailable", () => {
      /** Shaped as process-stores' refusal: a handled error left at its default `retryable`. */
      class Unavailable extends HandledError {
        constructor(reason: Error) {
          super("clickhouse_unavailable", "Database temporarily unavailable", {
            httpStatus: 503,
            fault: "platform",
            reasons: [reason],
          });
        }
      }
      const refusedOver = (reason: Error) => new Unavailable(reason);

      /** @scenario "A message whose ClickHouse is unavailable is retried, never dead-lettered on its first attempt" */
      it("retries a dropped connection instead of dead-lettering it", async () => {
        const dropped = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
        const handler = vi.fn().mockRejectedValue(refusedOver(dropped));
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);
        expect(first.dead).toEqual([]);
      });

      /** @scenario "A platform-fault refusal is retried like the group queue retries it" */
      it("retries a platform refusal even when its cause looks permanent", async () => {
        const handler = vi.fn().mockRejectedValue(refusedOver(new Error("Syntax error in SQL")));
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.retried).toEqual(["dispatch:turn_1:1"]);
        expect(first.dead).toEqual([]);
      });

      /** @scenario "A customer-fault refusal is dead on its first attempt" */
      it("retires a customer refusal at once", async () => {
        class InvalidAction extends HandledError {
          constructor() {
            super("invalid_action", "Trigger action parameters are invalid", {
              httpStatus: 422,
              fault: "customer",
            });
          }
        }
        const handler = vi.fn().mockRejectedValue(new InvalidAction());
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          retryDelayMs: () => 1_000,
          maxAttempts: 10,
        });

        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.dead).toEqual(["dispatch:turn_1:1"]);
      });
    });

    describe("when no handler is registered for the intent type", () => {
      it("schedules a retry instead of crashing", async () => {
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: {},
        });

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toEqual([]);
        expect(report.retried).toEqual(["dispatch:turn_1:1"]);
      });
    });

    describe("when another dispatcher holds the lease", () => {
      /** @scenario "A message already leased by one dispatcher is not dispatched again by another" */
      it("does not double-dispatch the same message", async () => {
        let releaseHandler!: () => void;
        const blocked = new Promise<void>((resolve) => {
          releaseHandler = resolve;
        });
        const handler = vi.fn().mockImplementation(async () => blocked);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 60_000,
        });

        const firstRun = dispatcher.runOnce({ now: T0 + 1 });
        await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));

        const secondRun = await dispatcher.runOnce({ now: T0 + 2 });
        expect(secondRun.dispatched).toEqual([]);

        releaseHandler();
        const firstReport = await firstRun;
        expect(firstReport.dispatched).toEqual(["dispatch:turn_1:1"]);
        expect(handler).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("given several pending intents", () => {
    async function commitTurns(count: number): Promise<void> {
      for (let index = 0; index < count; index++) {
        await service.handleEvent({
          envelope: pilotEvent({
            eventId: `evt_start_${index}`,
            processKey: `conv_${index}`,
            payload: { turnId: `turn_${index}` },
          }),
          now: T0,
        });
      }
    }

    /** Dispatcher whose handler records the peak number of in-flight calls. */
    function trackingDispatcher(concurrency?: number) {
      const seen = { inFlight: 0, peak: 0 };
      const dispatcher = new OutboxDispatcherService({
        store,
        ...(concurrency === undefined ? {} : { concurrency }),
        handlers: {
          "worker-dispatch": async () => {
            seen.inFlight += 1;
            seen.peak = Math.max(seen.peak, seen.inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            seen.inFlight -= 1;
          },
        },
      });
      return { dispatcher, seen };
    }

    describe("when concurrency is left at its default", () => {
      it("dispatches the batch one message at a time", async () => {
        await commitTurns(3);
        const { dispatcher, seen } = trackingDispatcher();

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toHaveLength(3);
        expect(seen.peak).toBe(1);
      });
    });

    describe("when concurrency is raised", () => {
      it("keeps that many dispatches in flight at once", async () => {
        await commitTurns(3);
        const { dispatcher, seen } = trackingDispatcher(3);

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toHaveLength(3);
        // Leasing three at a time but awaiting them in a loop still peaks at
        // one, which is how ADR-051's "~3 concurrent" claim went unmet: the
        // batch size bounded the lease, never the dispatch.
        expect(seen.peak).toBe(3);
      });
    });
  });

  describe("given a lease that lapses mid-delivery", () => {
    beforeEach(commitStartedTurn);

    describe("when the superseded delivery succeeds", () => {
      it("reports the acknowledgement as fenced, never as dispatched", async () => {
        let releaseSlowHandler!: () => void;
        const blocked = new Promise<void>((resolve) => {
          releaseSlowHandler = resolve;
        });
        const slow = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockReturnValue(blocked) },
          leaseDurationMs: 100,
        });
        const fast = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockResolvedValue(undefined) },
          leaseDurationMs: 100,
        });

        const slowRun = slow.runOnce({ now: T0 + 1 });
        // The slow dispatcher's lease lapses; a second dispatcher re-leases
        // and completes the same message.
        const fastReport = await fast.runOnce({ now: T0 + 200 });
        expect(fastReport.dispatched).toEqual(["dispatch:turn_1:1"]);

        releaseSlowHandler();
        const slowReport = await slowRun;
        expect(slowReport.fenced).toEqual(["dispatch:turn_1:1"]);
        expect(slowReport.dispatched).toEqual([]);
      });
    });

    describe("when the superseded delivery fails", () => {
      it("reports the acknowledgement as fenced, never as retried or dead", async () => {
        let rejectSlowHandler!: (error: Error) => void;
        const blocked = new Promise<void>((_resolve, reject) => {
          rejectSlowHandler = reject;
        });
        const slow = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockReturnValue(blocked) },
          leaseDurationMs: 100,
        });
        const fast = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockResolvedValue(undefined) },
          leaseDurationMs: 100,
        });

        const slowRun = slow.runOnce({ now: T0 + 1 });
        const fastReport = await fast.runOnce({ now: T0 + 200 });
        expect(fastReport.dispatched).toEqual(["dispatch:turn_1:1"]);

        rejectSlowHandler(new Error("handler failed after the lease lapsed"));
        const slowReport = await slowRun;
        expect(slowReport.fenced).toEqual(["dispatch:turn_1:1"]);
        expect(slowReport.retried).toEqual([]);
        expect(slowReport.dead).toEqual([]);

        // The rival's success stands: a fenced failure must not reopen a
        // message another dispatcher already completed.
        const rows = await store.findMessagesByRef({ ref: pilotRef });
        expect(rows[0]).toMatchObject({ status: "dispatched", attempts: 2 });
      });
    });
  });

  describe("given a batch whose earlier deliveries consume the lease budget", () => {
    describe("when the dispatcher reaches the remaining messages", () => {
      it("releases the tail un-attempted and leaves it immediately leasable", async () => {
        for (let index = 0; index < 3; index++) {
          await service.handleEvent({
            envelope: pilotEvent({
              eventId: `evt_start_${index}`,
              processKey: `conv_${index}`,
              payload: { turnId: `turn_${index}` },
            }),
            now: T0,
          });
        }
        let elapsed = 0;
        const handler = vi.fn().mockImplementation(async () => {
          elapsed += 600;
        });
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 1_000,
          clock: () => elapsed,
        });

        // Safety margin is 200ms (20% of the lease). Deliveries one and two
        // fit; the third would start with none of the lease left.
        const first = await dispatcher.runOnce({ now: T0 + 1 });
        expect(first.dispatched).toHaveLength(2);
        expect(first.released).toHaveLength(1);
        expect(handler).toHaveBeenCalledTimes(2);

        // The released message was returned to the pool, not delayed: the
        // next drain at the same logical time picks it up.
        const second = await dispatcher.runOnce({ now: T0 + 2 });
        expect(second.dispatched).toEqual(first.released);
      });
    });
  });

  describe("given a domain whose slow deliveries earn it a large lease", () => {
    describe("when a delivery would start with less than the scaled margin", () => {
      it("scales the safety margin with the lease instead of capping it", async () => {
        for (let index = 0; index < 2; index++) {
          await service.handleEvent({
            envelope: pilotEvent({
              eventId: `evt_large_${index}`,
              processKey: `conv_large_${index}`,
              payload: { turnId: `turn_large_${index}` },
            }),
            now: T0,
          });
        }
        let elapsed = 0;
        const handler = vi.fn().mockImplementation(async () => {
          elapsed += 85_000;
        });
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 100_000,
          clock: () => elapsed,
        });

        // Margin is 20_000ms (20% of the lease). After the first delivery
        // 15_000ms remain: under a flat 10_000ms cap the second delivery
        // would start and outlive the lease; the scaled margin releases it.
        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toHaveLength(1);
        expect(report.released).toHaveLength(1);
        expect(handler).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("given a lease query slowed by the same degraded store", () => {
    describe("when the query consumes most of the lease before any delivery", () => {
      it("counts the query time against the lease budget", async () => {
        await commitStartedTurn();
        let elapsed = 0;
        const slowLeasingStore = new Proxy(store, {
          get(target, property, receiver) {
            if (property !== "leaseDueMessages") {
              return Reflect.get(target, property, receiver);
            }
            return async (params: Parameters<typeof store.leaseDueMessages>[0]) => {
              // The store anchors leasedUntil before the query runs, so a
              // slow query burns real lease time before any delivery starts.
              elapsed += 900;
              return target.leaseDueMessages(params);
            };
          },
        });
        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store: slowLeasingStore,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 1_000,
          clock: () => elapsed,
        });

        // 900ms of the 1_000ms lease went to the query; 100ms remain, under
        // the 200ms margin, so the delivery must not start.
        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dispatched).toHaveLength(0);
        expect(report.released).toHaveLength(1);
        expect(handler).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a message whose leases keep lapsing without any acknowledgement", () => {
    beforeEach(commitStartedTurn);

    describe("when a dispatcher leases it again", () => {
      it("retires it as dead without invoking the handler again", async () => {
        // Two delivery starts that never acknowledge (crashed mid-delivery):
        // each lease charges an attempt, each lease lapses.
        await store.leaseDueMessages({
          now: T0 + 1,
          limit: 1,
          leaseDurationMs: 100,
        });
        await store.leaseDueMessages({
          now: T0 + 200,
          limit: 1,
          leaseDurationMs: 100,
        });

        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          maxAttempts: 2,
          leaseDurationMs: 100,
        });

        const report = await dispatcher.runOnce({ now: T0 + 400 });

        expect(report.dead).toEqual(["dispatch:turn_1:1"]);
        expect(handler).not.toHaveBeenCalled();

        const rows = await store.findMessagesByRef({ ref: pilotRef });
        expect(rows[0]).toMatchObject({ status: "dead" });
      });
    });
  });

  describe("given a delivery that crashed between the handler and its acknowledgement", () => {
    beforeEach(commitStartedTurn);

    describe("when the lease lapses and another dispatcher leases the message", () => {
      /** @scenario Attempt counting survives crashes between delivery and acknowledgement */
      it("redelivers with a higher attempt number and observes dispatch lag only once", async () => {
        // The crash: the first delivery starts, charging attempt one and
        // observing the commit-to-dispatch lag, and never acknowledges.
        const crashed = new OutboxDispatcherService({
          // A dead worker sends no renewals, so its lease lapses on time.
          store: withoutRenewals(store),
          handlers: {
            "worker-dispatch": vi.fn().mockReturnValue(new Promise<void>(() => undefined)),
          },
          leaseDurationMs: 100,
        });
        void crashed.runOnce({ now: T0 + 1 });
        await vi.waitFor(() => expect(observeDispatchLag).toHaveBeenCalledTimes(1));

        const handler = vi.fn().mockResolvedValue(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          leaseDurationMs: 100,
        });
        const report = await dispatcher.runOnce({ now: T0 + 200 });

        expect(report.dispatched).toEqual(["dispatch:turn_1:1"]);
        const { message } = handler.mock.calls[0]![0] as {
          message: DispatchableMessage;
        };
        // Before attempts were counted at lease time, this redelivery
        // reported attempt one forever: it re-observed first-attempt dispatch
        // lag on every redelivery and never crossed maxAttempts.
        expect(message.attempt).toBe(2);
        expect(observeDispatchLag).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("given a delivery ClickHouse refused for want of a statement slot", () => {
    beforeEach(commitStartedTurn);

    describe("when the refunded message is leased again after its wait", () => {
      /** @scenario "A capacity wait never reads as outbox lag" */
      it("observes lag from when the message fell due again, not from its commit", async () => {
        class Overloaded extends HandledError {
          constructor() {
            super("clickhouse_overloaded", "Too many queries in flight", {
              httpStatus: 503,
              fault: "platform",
              retryable: true,
            });
          }
        }
        const handler = vi
          .fn()
          .mockRejectedValueOnce(new Overloaded())
          .mockResolvedValueOnce(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          clock: () => 0,
          random: () => 0,
        });
        await dispatcher.runOnce({ now: T0 + 1 });
        const [refunded] = await store.findMessagesByRef({ ref: pilotRef });
        expect(refunded!.attempts).toBe(0);

        await dispatcher.runOnce({ now: refunded!.nextAttemptAt + 50 });

        expect(observeDispatchLag).toHaveBeenLastCalledWith(expect.objectContaining({ lagMs: 50 }));
      });
    });
  });

  describe("given a delivery that runs for many lease lengths", () => {
    beforeEach(async () => {
      vi.useFakeTimers({ now: T0 + 1 });
      await commitStartedTurn();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A long-running intent keeps its lease while it runs" */
    it("renews the lease so no other dispatcher takes the message for the whole hour", async () => {
      const caller = repositoryCaller({ calling: true, stepMs: 60_000 });
      const handler = vi.fn<IntentHandler>(caller.handler);
      const holder = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": handler },
      });
      const rivalHandler = vi.fn().mockResolvedValue(undefined);
      const rival = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": rivalHandler },
      });

      const run = holder.runOnce({ now: Date.now() });
      for (let minute = 0; minute < 60; minute += 1) {
        await vi.advanceTimersByTimeAsync(60_000);
        await rival.runOnce({ now: Date.now() });
      }
      // Each renewal counts as progress, so the worker never takes this drain for stuck.
      const quietMs = Date.now() - holder.lastProgressAt();
      caller.finish();
      await vi.advanceTimersByTimeAsync(60_000);
      const report = await run;

      expect(rivalHandler).not.toHaveBeenCalled();
      expect(report.dispatched).toEqual(["dispatch:turn_1:1"]);
      expect(quietMs).toBeLessThanOrEqual(40_000);
      expect(await store.findMessagesByRef({ ref: pilotRef })).toEqual([
        expect.objectContaining({ status: "dispatched", attempts: 1 }),
      ]);
    });
  });

  describe("given a handler that runs past its silence limit", () => {
    const { leaseDurationMs, maxSilenceMs, stepMs } = SILENCE;

    beforeEach(async () => {
      vi.useFakeTimers({ now: T0 + 1 });
      await commitStartedTurn();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A handler silent past its limit loses its lease and the message is redelivered" */
    it("stops renewing once silent past the limit, so another dispatcher redelivers it", async () => {
      const { report, takenAfterMs, lines } = await holdBesideRival({
        store,
        caller: repositoryCaller({ calling: false, stepMs }),
      });

      expect(takenAfterMs).toBeGreaterThan(maxSilenceMs);
      expect(takenAfterMs).toBeLessThanOrEqual(maxSilenceMs + 2 * stepMs + leaseDurationMs);
      expect(report.fenced).toEqual(["dispatch:turn_1:1"]);
      expect(lines.findLine("warn", "no call through its dependencies")).toEqual(
        expect.objectContaining({
          processName: pilotRef.processName,
          messageKey: "dispatch:turn_1:1",
          maxSilenceMs,
        }),
      );
    });

    /** @scenario "A handler silent past its limit loses its lease and the message is redelivered" */
    it("keeps the lease for a handler that keeps calling a repository past the same limit", async () => {
      const { report, takenAfterMs } = await holdBesideRival({
        store,
        caller: repositoryCaller({ calling: true, stepMs }),
      });

      expect(takenAfterMs).toBeNull();
      expect(report.dispatched).toEqual(["dispatch:turn_1:1"]);
    });

    /** @scenario "A handler silent past its limit loses its lease and the message is redelivered" */
    it("defaults the limit to five minutes even under a longer lease", async () => {
      const { logger, lines } = createTestLogger();
      let finish: () => void = () => undefined;
      const holder = new OutboxDispatcherService({
        store,
        handlers: {
          "worker-dispatch": () => new Promise<void>((resolve) => (finish = resolve)),
        },
        leaseDurationMs: 30 * 60_000,
        logger,
      });

      const run = holder.runOnce({ now: Date.now() });
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      finish();
      await run;

      expect(lines.findLine("warn", "no call through its dependencies")).toEqual(
        expect.objectContaining({ maxSilenceMs: 5 * 60_000 }),
      );
    });
  });

  describe("given a hung handler whose only activity is a lock renewal timer", () => {
    beforeEach(commitStartedTurn);

    /** @scenario "A handler silent past its limit loses its lease and the message is redelivered" */
    it("stops renewing past the limit when the timer was armed outside the delivery", async () => {
      const { renewals, warned } = await holdHungOnRealTimers({ store, arm: runOutsideDelivery });

      expect(renewals).toBeGreaterThan(5);
      expect(warned).toEqual(expect.objectContaining({ maxSilenceMs: 60 }));
    });

    /** @scenario "A handler silent past its limit loses its lease and the message is redelivered" */
    it("keeps renewing when the same timer was armed inside it, which is why renewals opt out", async () => {
      const { warned } = await holdHungOnRealTimers({ store, arm: (start) => start() });

      expect(warned).toBeUndefined();
    });
  });

  describe("given a worker that leased a message and died", () => {
    beforeEach(commitStartedTurn);

    /** @scenario "A crashed worker's intent is taken again within one short lease" */
    it("is leasable again one lease later, charged a further attempt", async () => {
      const leaseDurationMs = 120_000;
      await store.leaseDueMessages({ now: T0 + 1, limit: 1, leaseDurationMs });
      const handler = vi.fn().mockResolvedValue(undefined);
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": handler },
        leaseDurationMs,
      });

      const early = await dispatcher.runOnce({ now: T0 + leaseDurationMs });
      const onTime = await dispatcher.runOnce({ now: T0 + 1 + leaseDurationMs });

      expect(early.dispatched).toEqual([]);
      expect(onTime.dispatched).toEqual(["dispatch:turn_1:1"]);
      const { message } = handler.mock.calls[0]![0] as { message: DispatchableMessage };
      expect(message.attempt).toBe(2);
    });

    /** @scenario "A crashed worker's intent is taken again within one short lease" */
    it("retires the message once crashes have used every attempt", async () => {
      const leaseDurationMs = 120_000;
      for (let crash = 0; crash < 3; crash += 1) {
        await store.leaseDueMessages({
          now: T0 + 1 + crash * leaseDurationMs,
          limit: 1,
          leaseDurationMs,
        });
      }
      const handler = vi.fn().mockResolvedValue(undefined);
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": handler },
        leaseDurationMs,
        maxAttempts: 3,
      });

      const report = await dispatcher.runOnce({ now: T0 + 1 + 3 * leaseDurationMs });

      expect(report.dead).toEqual(["dispatch:turn_1:1"]);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe("given a worker whose lease was taken over mid-delivery", () => {
    const leaseDurationMs = 3_000;
    let blip: boolean;
    let finish: { resolve: () => void; reject: (error: Error) => void };
    let holder: OutboxDispatcherService;
    let run: Promise<DispatchReport>;
    let rivalToken: string;

    beforeEach(async () => {
      vi.useFakeTimers({ now: T0 + 1 });
      await commitStartedTurn();
      blip = true;
      // Renewals fail while the database blips, long enough for the lease to lapse.
      const blippingStore = new Proxy(store, {
        get(target, property, receiver) {
          if (property !== "renewLease") return Reflect.get(target, property, receiver);
          return (params: Parameters<typeof store.renewLease>[0]) =>
            blip ? Promise.reject(new Error("connection reset")) : target.renewLease(params);
        },
      });
      holder = new OutboxDispatcherService({
        store: blippingStore,
        handlers: {
          "worker-dispatch": () =>
            new Promise<void>((resolve, reject) => (finish = { resolve, reject })),
        },
        leaseDurationMs,
      });
    });
    beforeEach(async () => {
      run = holder.runOnce({ now: Date.now() });
      await vi.advanceTimersByTimeAsync(leaseDurationMs + 1);
      rivalToken = await takeOver();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function takeOver(): Promise<string> {
      const rival = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": vi.fn(() => new Promise<void>(() => undefined)) },
        leaseDurationMs,
      });
      void rival.runOnce({ now: Date.now() });
      await vi.advanceTimersByTimeAsync(0);
      const [row] = await store.findMessagesByRef({ ref: pilotRef });
      blip = false;
      await vi.advanceTimersByTimeAsync(leaseDurationMs);
      return row!.leaseToken!;
    }

    /** @scenario "A worker whose lease was taken over does not record its result" */
    it("drops the handler's success and reports the delivery as fenced", async () => {
      finish.resolve();
      const report = await run;

      expect(report.fenced).toEqual(["dispatch:turn_1:1"]);
      expect(report.dispatched).toEqual([]);
      expect(await store.findMessagesByRef({ ref: pilotRef })).toEqual([
        expect.objectContaining({ status: "pending", attempts: 2, leaseToken: rivalToken }),
      ]);
    });

    /** @scenario "A worker whose lease was taken over does not record its result" */
    it("drops the handler's failure instead of scheduling a retry", async () => {
      finish.reject(new Error("handler failed"));
      const report = await run;

      expect(report.fenced).toEqual(["dispatch:turn_1:1"]);
      expect(report.retried).toEqual([]);
      expect(await store.findMessagesByRef({ ref: pilotRef })).toEqual([
        expect.objectContaining({ status: "pending", attempts: 2, leaseToken: rivalToken }),
      ]);
    });
  });
});
