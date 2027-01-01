/** @vitest-environment node */

/**
 * Deletes on a real ClickHouse that outlast the client's request timeout: each is sent once and
 * found again by its mark, across retries and clients that share nothing.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { describe, expect, it } from "vitest";

import type { TrackedMutation } from "../mutationStatement.ts";
import {
  ClickHouseMutationFailedError,
  ClickHouseMutationRunningError,
} from "../trackedMutations.ts";
import {
  askUntilDone,
  BY_TRACE,
  deleteOf,
  hold,
  killDeletes,
  newWorker,
  OTHER_TABLE,
  release,
  REQUEST_TIMEOUT_MS,
  sentDeletes,
  store,
  storedTraces,
  TABLE,
  useTrackedTables,
} from "./trackedMutations.fixture.ts";

describe("ClickHouseQueryClient.mutate", () => {
  useTrackedTables();

  describe("given a delete slower than the client's request timeout", () => {
    /** @scenario A delete slower than the client waits for finishes */
    it("ends done, with the rows gone and one delete sent", async () => {
      await store(["slow-1", "slow-2", "kept"]);
      const slow: TrackedMutation = {
        ...deleteOf(["slow-1", "slow-2"]),
        // Each row of the part takes a second, so the delete runs for about three.
        where: `${BY_TRACE} AND sleepEachRow(1) = 0`,
      };
      const startedAt = performance.now();

      const asks = await askUntilDone(slow);

      expect(performance.now() - startedAt).toBeGreaterThan(REQUEST_TIMEOUT_MS);
      expect(asks).toBeGreaterThan(1);
      expect(await storedTraces()).toEqual(["kept"]);
      expect(await sentDeletes()).toBe(1);
    });
  });

  describe("given a delete another worker sent that still runs", () => {
    /** @scenario A delete still running is not sent again by another worker */
    it("says when to ask again and sends nothing", async () => {
      await store(["held"]);
      await hold();
      try {
        const asked = () => newWorker().mutate({ mutations: [deleteOf(["held"])] });
        await expect(asked()).rejects.toBeInstanceOf(ClickHouseMutationRunningError);

        const error = await asked().catch((caught: unknown) => caught);

        expect(error).toMatchObject({ waiting: true, retryAfterMs: expect.any(Number) });
        expect(await sentDeletes()).toBe(1);
      } finally {
        await release();
      }
      await askUntilDone(deleteOf(["held"]));
      expect(await storedTraces()).toEqual([]);
      expect(await sentDeletes()).toBe(1);
    });

    /** @scenario A delete of fewer rows waits for the one that covers them */
    it("waits for it when a retry names fewer of its rows, whatever characters they hold", async () => {
      const [quoted, broken] = ["it's \\ one", "line\nbreak\ttab"];
      await store([quoted, broken, "uncovered"]);
      await hold();
      try {
        await expect(
          newWorker().mutate({ mutations: [deleteOf([quoted, broken])] }),
        ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        for (const fewer of [[quoted], [broken]]) {
          await expect(newWorker().mutate({ mutations: [deleteOf(fewer)] })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        expect(await sentDeletes()).toBe(1);

        await expect(
          newWorker().mutate({ mutations: [deleteOf([quoted, "uncovered"])] }),
        ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        expect(await sentDeletes()).toBe(2);
      } finally {
        await release();
      }
    });

    /** @scenario An ID that only occurs inside another ID is not covered */
    it("sends the delete of an ID written inside another one", async () => {
      const [inside, outer] = ["a", "prefix'a"];
      await store([inside, outer]);
      await hold();
      try {
        for (const id of [outer, inside]) {
          await expect(newWorker().mutate({ mutations: [deleteOf([id])] })).rejects.toBeInstanceOf(
            ClickHouseMutationRunningError,
          );
        }
        expect(await sentDeletes()).toBe(2);
      } finally {
        await release();
      }
    });

    /** @scenario An ID that looks like a mark does not hide the delete */
    it("finds the delete of ids written like a mark", async () => {
      const looksLikeMarks = ["langwatch-mutation-0", `langwatch-mutation-${"a".repeat(32)}`];
      await store(looksLikeMarks);
      await hold();
      try {
        for (let ask = 0; ask < 2; ask++) {
          await expect(
            newWorker().mutate({ mutations: [deleteOf(looksLikeMarks)] }),
          ).rejects.toBeInstanceOf(ClickHouseMutationRunningError);
        }
        expect(await sentDeletes()).toBe(1);
      } finally {
        await release();
      }
    });
  });

  /** @scenario Several deletes are sent together and all waited for */
  it("ends once the rows of every table asked for are gone", async () => {
    await store(["both"]);
    await store(["both"], OTHER_TABLE);
    await hold();
    const mutations = [deleteOf(["both"]), deleteOf(["both"], OTHER_TABLE)];
    try {
      await expect(newWorker().mutate({ mutations })).rejects.toThrow(TABLE);
      expect(await sentDeletes()).toBe(2);
    } finally {
      await release();
    }

    await newWorker({ waitMs: 30_000 }).mutate({ mutations });

    expect(await storedTraces()).toEqual([]);
    expect(await storedTraces(OTHER_TABLE)).toEqual([]);
    expect(await sentDeletes()).toBe(2);
  });

  /** @scenario A delete the server fails is reported with its reason */
  it("fails with the server's reason when it cannot apply the delete", async () => {
    await store(["broken"]);
    const broken: TrackedMutation = {
      ...deleteOf(["broken"]),
      where: `${BY_TRACE} AND throwIf(TraceId = 'broken', 'cannot read this part') = 0`,
    };
    try {
      const error = await newWorker({ waitMs: 5_000 })
        .mutate({ mutations: [broken] })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ClickHouseMutationFailedError);
      expect(String(error)).toContain("cannot read this part");
    } finally {
      await killDeletes();
    }
  });
});
