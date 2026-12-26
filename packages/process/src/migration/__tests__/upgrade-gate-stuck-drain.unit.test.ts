// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { Server } from "../../server.ts";
import { upgradeGateComponent } from "../upgrade-gate.ts";

describe("the upgrade gate of a worker whose drain outruns its budget", () => {
  describe("when the worker is terminating", () => {
    /** @scenario "A process that gives up on its drain still says it is leaving" */
    it("lets its roster entry lapse and closes neither the gate nor the stores", async () => {
      const events: string[] = [];
      const logger = { info: vi.fn(), error: vi.fn() };
      const server = Server.create({
        name: "stuck-drain-test",
        logger,
        exit: vi.fn<(code: number) => never>(),
      });
      server
        .with(
          upgradeGateComponent({
            server: "stuck-drain-test",
            role: "worker",
            gate: {
              admit: async () => ({ admitted: true }),
              release: async () => void events.push("gate released"),
              releaseSoon: async () => void events.push("roster entry lapses soon"),
            },
            logger,
          }),
        )
        .with({ name: "stores", stop: () => void events.push("stores closed") })
        .with({
          name: "worker runtime",
          drain: true,
          timeoutMs: 20,
          stop: () => new Promise<void>(() => {}),
        });
      await server.listen();

      try {
        await server.close();
        expect(events).toEqual(["roster entry lapses soon"]);
      } finally {
        // A terminating server leaves its health door to process exit, which a test does not have.
        await server["health"]?.stop();
      }
    });
  });
});
