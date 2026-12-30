import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryTopicClusteringClaimRepository } from "../../repositories/memory/memory.topic-clustering-claim.repository.ts";
import type { TopicClusteringClaimRepository } from "../../repositories/topic-clustering-claim.repository.ts";
import type { TopicClusteringRepository } from "../../repositories/topic-clustering.repository.ts";
import { LegacyImportTopicClusteringMigration } from "../legacy-import.topic-clustering.migration.ts";

/**
 * Unit tests for the ADR-051 legacy-project schedule seed. Only the
 * boundaries are stubbed (paging query, already-scheduled lookup,
 * bootstrap command) — paging, counters and skip/failure bookkeeping stay real.
 */

/** A fake repository whose eligible-project walk serves `pages` in order, then empties. */
function fakeRepository(overrides: { pages: string[][]; alreadyScheduled?: string[] }) {
  const pageCalls: { afterId: string | null; take: number }[] = [];
  const scheduledLookups: string[] = [];
  const repository: TopicClusteringRepository = {
    findProject: vi.fn(),
    findTopicIndexRows: vi.fn(),
    findModelTopics: vi.fn(),
    findModelSubtopics: vi.fn(),
    recordClusteringCost: vi.fn(),
    findTopicModelCursor: vi.fn(),
    findSeedTopicRows: vi.fn(),
    findProjectsWithTopicsPage: vi.fn(),
    findEligibleProjectsPage: async ({ afterId, take }) => {
      pageCalls.push({ afterId, take });
      const index = pageCalls.length - 1;
      return (overrides.pages[index] ?? []).map((id) => ({ id }));
    },
    findOwnedTopicModelProjectIds: vi.fn(),
    findMaxDailyClusteringSpend: vi.fn(),
  };
  const schedule = {
    findNextWakeAt: async ({ projectId }: { projectId: string }) => {
      scheduledLookups.push(projectId);
      return overrides.alreadyScheduled?.includes(projectId) ? Temporal.Now.instant() : null;
    },
  };
  return { repository, schedule, pageCalls, scheduledLookups };
}

/** The repository and schedule halves of one fake, as the migration's two collaborators. */
function schedulerFor(fake: ReturnType<typeof fakeRepository>) {
  return { repository: fake.repository, schedule: fake.schedule };
}

function makeMigration(
  fake: ReturnType<typeof fakeRepository>,
  options: {
    requestClustering?: (args: {
      tenantId: string;
      occurredAt: number;
      trigger: "bootstrap";
    }) => Promise<void>;
    claims?: TopicClusteringClaimRepository;
    schedulePageSize?: number;
  } = {},
) {
  return LegacyImportTopicClusteringMigration.create({
    ...schedulerFor(fake),
    claims: options.claims ?? unansweredClaims(),
    commands: {
      recordTopics: vi.fn().mockResolvedValue(undefined),
      requestClustering: vi.fn(options.requestClustering ?? (async () => undefined)),
    },
    schedulePageSize: options.schedulePageSize,
  });
}

describe("backfillTopicClusteringSchedules", () => {
  describe("given every project bootstraps cleanly", () => {
    describe("when the walk runs", () => {
      it("counts one success per project and no failures", async () => {
        const requestClustering = vi.fn().mockResolvedValue(undefined);
        const migration = makeMigration(fakeRepository({ pages: [["p1", "p2", "p3"]] }), {
          requestClustering,
        });

        const summary = await migration.seedClusteringSchedules();

        expect(summary).toEqual({ succeeded: 3, failed: 0, skipped: 0, scanned: 3 });
        expect(requestClustering).toHaveBeenCalledTimes(3);
      });
    });
  });

  describe("given one project's bootstrap request throws", () => {
    describe("when the walk reaches it", () => {
      const failing = vi.fn().mockImplementation(async ({ tenantId }: { tenantId: string }) => {
        if (tenantId === "p2") throw new Error("boom");
      });

      it("continues bootstrapping the projects after it", async () => {
        const migration = makeMigration(fakeRepository({ pages: [["p1", "p2", "p3", "p4"]] }), {
          requestClustering: failing,
        });

        const summary = await migration.seedClusteringSchedules();

        expect(failing.mock.calls.map(([args]) => args.tenantId)).toEqual(["p1", "p2", "p3", "p4"]);
        expect(summary.scanned).toBe(4);
      });

      it("reports the real outcome split rather than a blanket total", async () => {
        const migration = makeMigration(fakeRepository({ pages: [["p1", "p2", "p3", "p4"]] }), {
          requestClustering: failing,
        });

        const summary = await migration.seedClusteringSchedules();

        expect(summary).toEqual({ succeeded: 3, failed: 1, skipped: 0, scanned: 4 });
      });
    });
  });

  describe("given some projects already have a scheduled wake", () => {
    describe("when the walk runs", () => {
      it("counts them as skipped without issuing a bootstrap request", async () => {
        const requestClustering = vi.fn().mockResolvedValue(undefined);
        const migration = makeMigration(
          fakeRepository({ pages: [["p1", "p2", "p3"]], alreadyScheduled: ["p1", "p3"] }),
          { requestClustering },
        );

        const summary = await migration.seedClusteringSchedules();

        expect(summary).toEqual({ succeeded: 1, failed: 0, skipped: 2, scanned: 3 });
        expect(requestClustering.mock.calls.map(([args]) => args.tenantId)).toEqual(["p2"]);
      });
    });
  });

  describe("given more projects than fit in one page", () => {
    describe("when the walk runs", () => {
      it("bootstraps every project across all pages", async () => {
        const requestClustering = vi.fn().mockResolvedValue(undefined);
        const migration = makeMigration(
          fakeRepository({ pages: [["p1", "p2"], ["p3", "p4"], ["p5"]] }),
          { requestClustering, schedulePageSize: 2 },
        );

        const summary = await migration.seedClusteringSchedules();

        expect(summary.succeeded).toBe(5);
        expect(requestClustering.mock.calls.map(([args]) => args.tenantId)).toEqual([
          "p1",
          "p2",
          "p3",
          "p4",
          "p5",
        ]);
      });

      it("advances the keyset cursor to the last id of the previous page", async () => {
        const fake = fakeRepository({ pages: [["p1", "p2"], ["p3", "p4"], ["p5"]] });
        const migration = makeMigration(fake, { schedulePageSize: 2 });

        await migration.seedClusteringSchedules();

        expect(fake.pageCalls).toEqual([
          { afterId: null, take: 2 },
          { afterId: "p2", take: 2 },
          { afterId: "p4", take: 2 },
        ]);
      });

      it("stops on a short page instead of querying again", async () => {
        const fake = fakeRepository({ pages: [["p1", "p2"], ["p3"]] });
        const migration = makeMigration(fake, { schedulePageSize: 2 });

        await migration.seedClusteringSchedules();

        expect(fake.pageCalls).toHaveLength(2);
      });

      it("asks the schedule about each project of each page, once", async () => {
        const fake = fakeRepository({ pages: [["p1", "p2"], ["p3"]] });
        const migration = makeMigration(fake, { schedulePageSize: 2 });

        await migration.seedClusteringSchedules();

        expect(fake.scheduledLookups).toEqual(["p1", "p2", "p3"]);
      });
    });
  });

  describe("given a project fails on a page that is not the last one", () => {
    describe("when the walk runs", () => {
      it("keeps paging past the failure", async () => {
        const failingFirst = vi
          .fn()
          .mockImplementation(async ({ tenantId }: { tenantId: string }) => {
            if (tenantId === "p1") throw new Error("boom");
          });
        const migration = makeMigration(
          fakeRepository({ pages: [["p1", "p2"], ["p3", "p4"], ["p5"]] }),
          { requestClustering: failingFirst, schedulePageSize: 2 },
        );

        const summary = await migration.seedClusteringSchedules();

        expect(summary).toEqual({ succeeded: 4, failed: 1, skipped: 0, scanned: 5 });
      });
    });
  });

  describe("given there are no eligible projects", () => {
    describe("when the walk runs", () => {
      it("returns a zeroed summary without touching the bootstrap command", async () => {
        const requestClustering = vi.fn();
        const migration = makeMigration(fakeRepository({ pages: [[]] }), {
          requestClustering,
        });

        const summary = await migration.seedClusteringSchedules();

        expect(summary).toEqual({ succeeded: 0, failed: 0, skipped: 0, scanned: 0 });
        expect(requestClustering).not.toHaveBeenCalled();
      });
    });
  });
});

/** A claims store that cannot answer, which the seed reads as "coordinate nothing, seed anyway". */
function unansweredClaims(): TopicClusteringClaimRepository {
  const unavailable = () => Promise.reject(new Error("claims store unavailable"));
  return { claim: unavailable, release: unavailable, mark: unavailable, isMarked: unavailable };
}

describe("seedClusteringSchedules claim coordination", () => {
  const oneProjectMigration = (
    claims: TopicClusteringClaimRepository,
    requestClustering = vi.fn().mockResolvedValue(undefined),
  ) =>
    LegacyImportTopicClusteringMigration.create({
      ...schedulerFor(fakeRepository({ pages: [["p1"]] })),
      claims,
      commands: {
        recordTopics: vi.fn().mockResolvedValue(undefined),
        requestClustering,
      },
    });

  describe("given a claims store that cannot answer", () => {
    it("runs the walk on every call", async () => {
      const requestClustering = vi.fn().mockResolvedValue(undefined);
      await makeMigration(fakeRepository({ pages: [["p1"]] }), {
        requestClustering,
      }).seedClusteringSchedules();
      await makeMigration(fakeRepository({ pages: [["p1"]] }), {
        requestClustering,
      }).seedClusteringSchedules();
      expect(requestClustering).toHaveBeenCalledTimes(2);
    });
  });

  describe("given a fresh install with no eligible projects", () => {
    /** @scenario "The schedule seed coordinates across replicas without a deploy-time job" */
    it("marks the seed done so later wakes skip the scan", async () => {
      const claims = MemoryTopicClusteringClaimRepository.create();
      const requestClustering = vi.fn();
      await LegacyImportTopicClusteringMigration.create({
        ...schedulerFor(fakeRepository({ pages: [[]] })),
        claims,
        commands: {
          recordTopics: vi.fn().mockResolvedValue(undefined),
          requestClustering,
        },
      }).seedClusteringSchedules();

      const requestClusteringAgain = vi.fn();
      await oneProjectMigration(claims, requestClusteringAgain).seedClusteringSchedules();

      expect(requestClusteringAgain).not.toHaveBeenCalled();
    });
  });

  describe("given a project failed to schedule", () => {
    it("does not mark the seed done, so the next wake retries", async () => {
      const claims = MemoryTopicClusteringClaimRepository.create();
      await oneProjectMigration(
        claims,
        vi.fn().mockRejectedValue(new Error("boom")),
      ).seedClusteringSchedules();

      const requestClusteringRetry = vi.fn().mockResolvedValue(undefined);
      await oneProjectMigration(claims, requestClusteringRetry).seedClusteringSchedules();

      expect(requestClusteringRetry).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: "p1" }),
      );
    });

    it("releases the claim so another replica is not blocked", async () => {
      const claims = MemoryTopicClusteringClaimRepository.create();
      const release = vi.spyOn(claims, "release");
      await oneProjectMigration(
        claims,
        vi.fn().mockRejectedValue(new Error("boom")),
      ).seedClusteringSchedules();

      expect(release).toHaveBeenCalledWith({ key: "topic-clustering:schedule-seed:v1" });
    });
  });

  describe("given another replica holds the claim", () => {
    /** @scenario "The schedule seed coordinates across replicas without a deploy-time job" */
    it("skips the walk without touching the bootstrap command", async () => {
      const claims = MemoryTopicClusteringClaimRepository.create();
      await claims.claim({ key: "topic-clustering:schedule-seed:v1", ttlSeconds: 3600 });

      const requestClustering = vi.fn();
      const summary = await oneProjectMigration(
        claims,
        requestClustering,
      ).seedClusteringSchedules();

      expect(requestClustering).not.toHaveBeenCalled();
      expect(summary).toEqual({ succeeded: 0, failed: 0, skipped: 0, scanned: 0 });
    });
  });
});
