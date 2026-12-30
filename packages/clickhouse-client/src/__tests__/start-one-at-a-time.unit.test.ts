/**
 * Spec: specs/ci/integration-test-lanes.feature
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { startOneAtATime } from "../clickhouse-test-endpoints.ts";

describe("startOneAtATime", () => {
  describe("given two starts of the same container", () => {
    /** @scenario "Two test processes never start the same reused container at once" */
    it("begins the second only after the first has finished", async () => {
      const key = randomUUID();
      const events: string[] = [];
      const start = async () => {
        events.push("begins");
        await sleep(150);
        events.push("ends");
      };

      await Promise.all([startOneAtATime({ key, start }), startOneAtATime({ key, start })]);

      expect(events).toEqual(["begins", "ends", "begins", "ends"]);
    });

    it("gives the turn on when the first start fails", async () => {
      const key = randomUUID();
      const failing = startOneAtATime({ key, start: () => Promise.reject(new Error("no image")) });

      await expect(failing).rejects.toThrow("no image");
      await expect(startOneAtATime({ key, start: async () => "started" })).resolves.toBe("started");
    });
  });

  describe("given a turn that is never given back", () => {
    it("fails with the port to free", async () => {
      const key = randomUUID();
      const release = Promise.withResolvers<void>();
      const holding = startOneAtATime({ key, start: () => release.promise });

      await expect(
        startOneAtATime({ key, start: async () => "started", waitMs: 50 }),
      ).rejects.toThrow(/Port \d+ was still taken after 50 ms/);

      release.resolve();
      await holding;
    });
  });
});
