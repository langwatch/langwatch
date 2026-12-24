/**
 * @vitest-environment node
 * Which runtimes put a database pressure gate over their outboxes.
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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
