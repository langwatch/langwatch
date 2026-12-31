/**
 * @vitest-environment node
 * Which stored-retention change may start on the shared ClickHouse servers, and when.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryRetentionRewriteLeaseRepository } from "../../repositories/memory/memory.retention-rewrite-lease.repository.ts";
import {
  MAX_UNFINISHED_REWRITES_PER_TABLE,
  StoredRetentionPaceService,
  StoredRetentionRewriteDeferredError,
} from "../stored-retention-pace.service.ts";

function pacer({
  unfinished = 0,
  maxUnfinished,
  lease = MemoryRetentionRewriteLeaseRepository.create(),
}: {
  unfinished?: number;
  maxUnfinished?: number;
  lease?: Parameters<typeof StoredRetentionPaceService.create>[0]["lease"];
} = {}) {
  const server = { unfinished };
  const warnings: string[] = [];
  const pace = StoredRetentionPaceService.create({
    retroactive: {
      getProjectTarget: async () => ({}),
      countUnfinishedRewrites: async () => server.unfinished,
    },
    lease,
    ...(maxUnfinished === undefined ? {} : { maxUnfinished }),
    logger: { warn: (...input: unknown[]) => void warnings.push(String(input[1])) },
  });
  return { pace, server, warnings };
}

describe("StoredRetentionPaceService", () => {
  it("stays well under the 100 unfinished updates a table may have", () => {
    expect(MAX_UNFINISHED_REWRITES_PER_TABLE).toBe(30);
  });

  describe("when the count is at the limit", () => {
    it("starts nothing, and starts again one below it", async () => {
      const { pace, server } = pacer({ unfinished: MAX_UNFINISHED_REWRITES_PER_TABLE });
      const rewrite = vi.fn(async () => "started");

      await expect(pace.run({ projectId: "project-1", rewrite })).rejects.toBeInstanceOf(
        StoredRetentionRewriteDeferredError,
      );
      expect(rewrite).not.toHaveBeenCalled();

      server.unfinished -= 1;
      await expect(pace.run({ projectId: "project-1", rewrite })).resolves.toBe("started");
    });
  });

  describe("when several projects' changes ask at the same moment", () => {
    /** @scenario "Changes that ask at the same moment start one at a time" */
    it("starts one and makes the others wait, so the limit is not passed", async () => {
      const { pace, server } = pacer({ maxUnfinished: 1 });
      const rewrite = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        server.unfinished += 1;
      });

      const asked = await Promise.allSettled(
        ["project-1", "project-2", "project-3", "project-4"].map((projectId) =>
          pace.run({ projectId, rewrite }),
        ),
      );

      expect(asked.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(rewrite).toHaveBeenCalledTimes(1);
      await expect(pace.run({ projectId: "project-2", rewrite })).rejects.toThrow(
        "1 are unfinished on one table, of at most 1",
      );
    });
  });

  describe("when a change fails while it starts", () => {
    /** @scenario "A change that fails lets the next one start" */
    it("throws its failure and lets the next one start", async () => {
      const { pace } = pacer();
      const failure = new Error("the server refused the update");

      await expect(
        pace.run({
          projectId: "project-1",
          rewrite: async () => {
            throw failure;
          },
        }),
      ).rejects.toBe(failure);
      await expect(
        pace.run({ projectId: "project-2", rewrite: async () => "started" }),
      ).resolves.toBe("started");
    });
  });

  describe("when the lease store does not answer", () => {
    it("starts nothing and says so", async () => {
      const { pace, warnings } = pacer({
        lease: {
          acquire: async () => {
            throw new Error("connection lost");
          },
          release: async () => {},
        },
      });
      const rewrite = vi.fn(async () => {});

      await expect(pace.run({ projectId: "project-1", rewrite })).rejects.toBeInstanceOf(
        StoredRetentionRewriteDeferredError,
      );
      expect(rewrite).not.toHaveBeenCalled();
      expect(warnings).toEqual([expect.stringContaining("the lease cannot be read")]);
    });

    it("keeps the outcome of a change that started when only the release fails", async () => {
      const { pace, warnings } = pacer({
        lease: {
          acquire: async () => true,
          release: async () => {
            throw new Error("connection lost");
          },
        },
      });

      await expect(
        pace.run({ projectId: "project-1", rewrite: async () => "started" }),
      ).resolves.toBe("started");
      expect(warnings).toEqual([expect.stringContaining("was not released")]);
    });
  });
});
