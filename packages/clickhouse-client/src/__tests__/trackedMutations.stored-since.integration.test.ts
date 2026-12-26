/** @vitest-environment node */

/**
 * What becomes of rows stored after a delete of them was sent, on a real ClickHouse.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { describe, expect, it, vi } from "vitest";

import { ClickHouseMutationRunningError } from "../trackedMutations.ts";
import {
  askUntilDone,
  deleteOf,
  hold,
  newWorker,
  release,
  sentDeletes,
  store,
  storedTraces,
  useTrackedTables,
} from "./trackedMutations.fixture.ts";

describe("Rows stored after their delete was sent", () => {
  useTrackedTables();

  /** @scenario A delete of rows stored just now is sent whatever was sent before */
  it("sends a delete of rows stored just now and does not wait for it", async () => {
    await store(["late"]);
    await askUntilDone(deleteOf(["late"]));
    await store(["late"]);
    await hold();
    try {
      await newWorker().sendMutations({ mutations: [deleteOf(["late"])] });
      expect(await sentDeletes()).toBe(2);
    } finally {
      await release();
    }
    await vi.waitFor(async () => expect(await storedTraces()).toEqual([]), { timeout: 20_000 });
  });

  describe("given a delete that finished", () => {
    /** @scenario A finished delete is not sent again while its rows are gone */
    it("sends nothing while its rows are gone", async () => {
      await store(["done"]);
      await askUntilDone(deleteOf(["done"]));

      await newWorker().mutate({ mutations: [deleteOf(["done"])] });

      expect(await sentDeletes()).toBe(1);
    });

    /** @scenario Rows stored after a delete finished are deleted by asking again */
    it("sends it again for a row stored since", async () => {
      await store(["late"]);
      await askUntilDone(deleteOf(["late"]));
      await store(["late"]);

      await askUntilDone(deleteOf(["late"]));

      expect(await storedTraces()).toEqual([]);
      expect(await sentDeletes()).toBe(2);
    });
  });

  /** @scenario "A row stored while another worker's delete runs is deleted too" */
  it("sends one more delete for a row stored while the first one ran", async () => {
    await store(["during"]);
    await hold();
    const asked = () => newWorker().mutate({ mutations: [deleteOf(["during"])] });
    try {
      await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
      await store(["during"]);
      await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
      expect(await sentDeletes()).toBe(1);
      const waiting = newWorker({ waitMs: 30_000 }).mutate({ mutations: [deleteOf(["during"])] });
      await release();
      await waiting;
    } finally {
      await release();
    }

    expect(await storedTraces()).toEqual([]);
    expect(await sentDeletes()).toBe(2);
  });

  describe("given a request that deletes a row and stores it again", () => {
    const mutations = () => [{ ...deleteOf(["again"]), requestId: "request-1" }];

    /**
     * @scenario "A row stored again after its request's delete stays"
     * @scenario "A request waits for the deletes it sent"
     */
    it("deletes the old row once, keeps the new one and waits for the delete", async () => {
      await newWorker().settleMutations({ mutations: mutations() });
      expect(await sentDeletes()).toBe(0);
      await store(["again"]);
      await hold();
      try {
        for (const ask of ["mutateOnce", "mutateOnce", "settleMutations"] as const) {
          await expect(newWorker()[ask]({ mutations: mutations() })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        await store(["again"]);
      } finally {
        await release();
      }

      await newWorker({ waitMs: 30_000 }).settleMutations({ mutations: mutations() });
      await newWorker().mutateOnce({ mutations: mutations() });

      expect(await storedTraces()).toEqual(["again"]);
      expect(await sentDeletes()).toBe(1);
    });
  });
});
