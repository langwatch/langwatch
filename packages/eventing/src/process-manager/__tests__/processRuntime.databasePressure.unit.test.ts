/**
 * @vitest-environment node
 * Which runtimes put a database pressure gate over their outboxes.
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { performance } from "node:perf_hooks";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { buildProcessManager } from "../../pipeline/processBuilder.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import type { OutboxDatabasePressureOptions } from "../outbox/databasePressureGate.ts";
import { type DispatchReport, OutboxDispatcherService } from "../outbox/outboxDispatcherService.ts";
import { ProcessRuntime } from "../processRuntime.ts";
import { InMemoryProcessStore } from "../stores/inMemoryProcessStore.ts";
import type { ProcessStore } from "../stores/processStore.types.ts";

const triggerSchema = testEventSchema("test.process.triggered", z.object({}));
const emptyReport: DispatchReport = {
  dispatched: [],
  retried: [],
  dead: [],
  released: [],
  refused: [],
  fenced: [],
};
const waitOptions = { timeout: 2_000, interval: 5 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A started runtime with one process manager; answers the limit its first drain leased with. */
async function firstDrainLimit({
  store,
  databasePressure,
}: {
  store: ProcessStore;
  databasePressure?: OutboxDatabasePressureOptions;
}): Promise<number | undefined> {
  const runOnce = vi
    .spyOn(OutboxDispatcherService.prototype, "runOnce")
    .mockResolvedValue(emptyReport);
  const runtime = new ProcessRuntime({
    store,
    consumersEnabled: true,
    ...(databasePressure ? { databasePressure } : {}),
  });
  runtime.registerPipeline({
    pipelineName: "gated",
    processManagers: new Map([
      [
        "first",
        buildProcessManager({
          name: "first",
          applier: (pm) =>
            pm
              .state(z.object({}), {})
              .intent("noop", z.object({}), async () => {})
              .on(triggerSchema, (state) => ({ state, intents: [] })),
        }),
      ],
    ]),
  });
  await vi.waitFor(() => expect(runOnce).toHaveBeenCalled(), waitOptions);
  await runtime.stop();
  return runOnce.mock.calls[0]?.[0].limit;
}

function probedStore() {
  const probe = vi.fn(() => Promise.resolve());
  return { store: Object.assign(InMemoryProcessStore.createForTesting(), { probe }), probe };
}

describe("ProcessRuntime database pressure gate", () => {
  describe("given enforce mode and a store that can be probed", () => {
    it("probes the store once and leases the one intent a new gate admits", async () => {
      const { store, probe } = probedStore();

      const limit = await firstDrainLimit({ store, databasePressure: { mode: "enforce" } });

      expect(probe).toHaveBeenCalledTimes(1);
      expect(limit).toBe(1);
    });
  });

  describe("given enforce mode and a probe on a connection of its own", () => {
    /** @scenario "The probe runs on its own connection when the composition supplies one" */
    it("reads the supplied probe and never the store's", async () => {
      const { store, probe } = probedStore();
      const ownProbe = vi.fn(() => Promise.resolve());

      const limit = await firstDrainLimit({
        store,
        databasePressure: { mode: "enforce", probe: ownProbe },
      });

      expect(ownProbe).toHaveBeenCalledTimes(1);
      expect(probe).not.toHaveBeenCalled();
      expect(limit).toBe(1);
    });
  });

  describe("given the gate mode is off", () => {
    /** @scenario "A runtime with the gate off leaves outbox work unbounded" */
    it.each([
      ["off", { mode: "off" } as const],
      ["unstated", undefined],
    ])("never probes and leases a full batch when it is %s", async (_name, databasePressure) => {
      const { store, probe } = probedStore();

      const limit = await firstDrainLimit({ store, databasePressure });

      expect(probe).not.toHaveBeenCalled();
      expect(limit).toBe(10);
    });
  });

  describe("given enforce mode and an outbox the runtime hosts for itself", () => {
    /** @scenario "An outbox the runtime hosts for itself is not gated" */
    it("never probes and leases a full batch", async () => {
      const { store, probe } = probedStore();
      const runOnce = vi
        .spyOn(OutboxDispatcherService.prototype, "runOnce")
        .mockResolvedValue(emptyReport);
      const runtime = new ProcessRuntime({
        store,
        consumersEnabled: true,
        databasePressure: { mode: "enforce" },
      });

      runtime.hostOutbox({ processName: "hosted", handlers: { noop: async () => {} } });
      await vi.waitFor(() => expect(runOnce).toHaveBeenCalled(), waitOptions);
      await runtime.stop();

      expect(runOnce.mock.calls[0]?.[0].limit).toBe(10);
      expect(probe).not.toHaveBeenCalled();
    });
  });

  describe("given enforce mode and a store with no probe", () => {
    /** @scenario "A store that cannot be probed gets no gate" */
    it("leases a full batch", async () => {
      const limit = await firstDrainLimit({
        store: InMemoryProcessStore.createForTesting(),
        databasePressure: { mode: "enforce" },
      });

      expect(limit).toBe(10);
    });
  });
});

/**
 * Two process managers of one runtime over the real worker and dispatcher, each with a backlog.
 * The caller owns the clock: a handler runs for `handlerMs` of it.
 */
async function runTwoBacklogs({
  probe,
  databasePressure,
  messages,
  handlerMs,
}: {
  probe: () => Promise<void>;
  databasePressure: OutboxDatabasePressureOptions;
  messages: number;
  handlerMs: number;
}) {
  const store = Object.assign(InMemoryProcessStore.createForTesting(), { probe });
  const lease = vi.spyOn(store, "leaseDueMessages");
  const handlers = { running: 0, atOnce: 0, finished: 0 };
  const deliver = async (): Promise<void> => {
    handlers.running += 1;
    handlers.atOnce = Math.max(handlers.atOnce, handlers.running);
    await new Promise((resolve) => setTimeout(resolve, handlerMs));
    handlers.running -= 1;
    handlers.finished += 1;
  };
  const names = ["first", "second"];
  for (const processName of names) {
    await store.commit({
      ref: { processName, projectId: "project-1", processKey: "trigger-1" },
      tenantId: "tenant-1",
      sourceEventId: "event-1",
      expectedRevision: 0,
      state: {},
      nextWakeAt: null,
      messages: Array.from({ length: messages }, (_, index) => ({
        messageKey: `message-${index}`,
        intentType: "deliver",
        payload: {},
        traceCarrier: {},
      })),
      now: Date.now(),
    });
  }
  const runtime = new ProcessRuntime({ store, consumersEnabled: true, databasePressure });
  runtime.registerPipeline({
    pipelineName: "gated",
    processManagers: new Map(
      names.map((name) => [
        name,
        buildProcessManager({
          name,
          applier: (pm) =>
            pm
              .state(z.object({}), {})
              .intent("deliver", z.object({}), deliver)
              .on(triggerSchema, (state) => ({ state, intents: [] }))
              .outbox({ concurrency: 10 }),
        }),
      ]),
    ),
  });
  const leaseLimits = () => lease.mock.calls.map(([params]) => params.limit);
  return { handlers, leaseLimits };
}

describe("ProcessRuntime with two process managers behind one gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The gate reads this module's clock, which fake timers leave real.
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  });

  describe("given enforce mode and a bound of one", () => {
    /** @scenario "Process managers of one runtime share one bound" */
    it("runs one handler at a time between them, and every message", async () => {
      const { handlers } = await runTwoBacklogs({
        probe: () => Promise.resolve(),
        databasePressure: { mode: "enforce", maxLimit: 1 },
        messages: 2,
        handlerMs: 100,
      });

      await vi.advanceTimersByTimeAsync(20_000);

      expect(handlers).toEqual({ running: 0, atOnce: 1, finished: 4 });
    });
  });

  describe("given observe mode and a database whose probe fails", () => {
    /** @scenario "A runtime in observe mode holds no process manager back" */
    it("leases a full batch for each and starts every handler", async () => {
      const { handlers, leaseLimits } = await runTwoBacklogs({
        probe: () => Promise.reject(new Error("database unavailable")),
        databasePressure: { mode: "observe", maxLimit: 1 },
        messages: 10,
        handlerMs: 60_000,
      });

      await vi.advanceTimersByTimeAsync(0);

      expect(leaseLimits()).toEqual([10, 10]);
      expect(handlers).toEqual({ running: 20, atOnce: 20, finished: 0 });
    });
  });

  describe("given probes that go from 1 ms to 10 ms", () => {
    /** @scenario "A stated floor reaches the gate" */
    it.each([
      { floor: "a floor of 100 ms", stated: { floorMs: 100 }, isDrained: true },
      { floor: "the default floor", stated: {}, isDrained: false },
    ])("with $floor, drains both backlogs: $isDrained", async ({ stated, isDrained }) => {
      let probes = 0;
      const { handlers } = await runTwoBacklogs({
        probe: () => {
          probes += 1;
          return new Promise((resolve) => setTimeout(resolve, probes <= 2 ? 1 : 10));
        },
        databasePressure: { mode: "enforce", ...stated },
        messages: 40,
        handlerMs: 600,
      });

      await vi.advanceTimersByTimeAsync(20_000);

      expect(handlers.finished === 80).toBe(isDrained);
    });
  });
});
