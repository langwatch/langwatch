import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { topicPipelineOverMemory } from "../../eventing/__tests__/topic-model-memory.fixture.ts";
import { MemoryTopicClusteringClaimRepository } from "../../repositories/memory/memory.topic-clustering-claim.repository.ts";
import { PrismaTopicClusteringRepository } from "../../repositories/prisma/prisma.topic-clustering.repository.ts";
import { LegacyImportTopicClusteringMigration } from "../legacy-import.topic-clustering.migration.ts";

// ADR-051 one-time topic-model seed: Prisma stub routes all calls through a stand-in for the
// real tenancy guard to observe and test the accept/reject rule (not blindly answered).

/** The middleware params Prisma hands the guard for a model-API call. */
const modelParams = (model: string, action: string, args: unknown) => ({
  model,
  action,
  args,
});

const GUARD_EXEMPT_GLOBAL_MODELS = new Set(["Project"]);

/** The guard's accept/reject rule, as this walk depends on it. */
function guardProjectId(params: { model: string; args: unknown }): void {
  if (GUARD_EXEMPT_GLOBAL_MODELS.has(params.model)) return;
  const where = (params.args as { where?: Record<string, unknown> } | undefined)?.where;
  const projectId = where?.["projectId"];
  const isScoped =
    typeof projectId === "string" ||
    (typeof projectId === "object" && projectId !== null && "in" in projectId);
  if (!isScoped) {
    throw new Error(
      `Query on model ${params.model} requires a 'projectId' or 'projectId.in' filter`,
    );
  }
}

const guard = (params: unknown) => {
  guardProjectId(params as { model: string; args: unknown });
  return Promise.resolve();
};

const topicRow = (id: string, projectId: string) => ({
  id,
  projectId,
  name: `topic-${id}`,
  parentId: null,
  embeddings_model: "openai/text-embedding-3-small",
  centroid: [0.1, 0.2],
  p95Distance: 0.5,
  automaticallyGenerated: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

/**
 * The projection-ownership reads, shared by both stubs below: the per-project
 * `findUnique` the seed uses to decide "already owned?" and the per-page
 * `findMany` batch that front-runs it. Both still run the real guard.
 */
const stringOf = (value: unknown): string => (typeof value === "string" ? value : "");

const listOf = (value: unknown): string[] =>
  typeof value === "object" && value !== null && "in" in value && Array.isArray(value.in)
    ? value.in.filter((item) => typeof item === "string")
    : [];

const topicModelProjectionMock = (ownedProjectIds: Set<string>) => ({
  findUnique: async (args: Prisma.TopicModelProjectionFindUniqueArgs) => {
    await guard(modelParams("TopicModelProjection", "findUnique", args));
    const projectId = stringOf(args.where.projectId);
    return ownedProjectIds.has(projectId) ? { id: `cursor-${projectId}` } : null;
  },
  findMany: async (args?: Prisma.TopicModelProjectionFindManyArgs) => {
    await guard(modelParams("TopicModelProjection", "findMany", args));
    return listOf(args?.where?.projectId)
      .filter((projectId) => ownedProjectIds.has(projectId))
      .map((projectId) => ({ projectId }));
  },
});

/**
 * A Prisma stub that enforces the tenancy guard on every call and serves
 * `topicPages` to the fleet-wide Project walk in order.
 */
const guardedPrismaStub = ({
  topicPages,
  topicsByProject,
  ownedProjectIds = new Set<string>(),
}: {
  topicPages: string[][];
  topicsByProject: Record<string, ReturnType<typeof topicRow>[]>;
  ownedProjectIds?: Set<string>;
}) => {
  const pageArgs: { where?: Record<string, unknown> }[] = [];
  let pageIndex = 0;

  const prisma = prismaDouble({
    project: {
      findMany: async (args?: Prisma.ProjectFindManyArgs) => {
        pageArgs.push({ where: { ...args?.where } });
        await guard(modelParams("Project", "findMany", args));
        const page = topicPages[pageIndex] ?? [];
        pageIndex++;
        // `select: { id: true }` shape — the seed maps these to projectIds.
        return page.map((id) => ({ id }));
      },
    },
    topic: {
      findMany: async (args?: Prisma.TopicFindManyArgs) => {
        await guard(modelParams("Topic", "findMany", args));
        return topicsByProject[stringOf(args?.where?.projectId)] ?? [];
      },
    },
    topicModelProjection: topicModelProjectionMock(ownedProjectIds),
  });

  return { prisma, pageArgs };
};

// Faithful in-memory Postgres for Project/Topic: tests drive the seed over real page-size walk
// and assert it enumerates every project that owns topics, exactly once. Every call runs the guard.
const fakeDbStub = ({
  projectsWithTopics,
  projectsWithoutTopics = [],
  ownedProjectIds = new Set<string>(),
}: {
  projectsWithTopics: string[];
  projectsWithoutTopics?: string[];
  ownedProjectIds?: Set<string>;
}) => {
  const topicsByProject = new Map<string, ReturnType<typeof topicRow>[]>(
    projectsWithTopics.map((id) => [id, [topicRow(`t-${id}`, id)]]),
  );
  const allIds = [...projectsWithTopics, ...projectsWithoutTopics];

  const prisma = prismaDouble({
    project: {
      findMany: async (args?: Prisma.ProjectFindManyArgs) => {
        await guard(modelParams("Project", "findMany", args));
        const id = args?.where?.id;
        const gt = typeof id === "object" && typeof id.gt === "string" ? id.gt : undefined;
        const requireTopics = Boolean(args?.where?.topics);
        const matched = allIds
          .filter((id) => (requireTopics ? topicsByProject.has(id) : true))
          .filter((id) => gt === undefined || id > gt)
          .toSorted();
        return matched.slice(0, args?.take ?? matched.length).map((id) => ({ id }));
      },
    },
    topic: {
      findMany: async (args?: Prisma.TopicFindManyArgs) => {
        await guard(modelParams("Topic", "findMany", args));
        return topicsByProject.get(stringOf(args?.where?.projectId)) ?? [];
      },
    },
    topicModelProjection: topicModelProjectionMock(ownedProjectIds),
  });

  return { prisma };
};

function makeMigration(prisma: PrismaClient, recordTopics = vi.fn().mockResolvedValue(undefined)) {
  const migration = LegacyImportTopicClusteringMigration.create({
    repository: PrismaTopicClusteringRepository.create({ database: prisma }),
    claims: MemoryTopicClusteringClaimRepository.create(),
    commands: {
      recordTopics,
      requestClustering: vi.fn().mockResolvedValue(undefined),
    },
    schedule: { findNextWakeAt: vi.fn().mockResolvedValue(null) },
  });
  return { migration, recordTopics };
}

describe("seedProjectTopicModel", () => {
  describe("given a project whose topics predate ownership and no projected model", () => {
    /** @scenario "A rebuild's later page is not released by the seed of a project's first run" */
    it("stores the seed with its newest topic's creation time as the model's cursor", async () => {
      const pipeline = topicPipelineOverMemory({ projectId: "p1" });
      const legacyRow = (id: string, createdAt: string) => ({
        id,
        name: `topic-${id}`,
        parentId: null,
        embeddingsModel: "openai/text-embedding-3-small",
        centroid: [0.1, 0.2],
        p95Distance: 0.5,
        automaticallyGenerated: true,
        createdAt: Temporal.Instant.from(createdAt),
      });
      pipeline.holdLegacyRows([
        legacyRow("t1", "2026-01-01T00:00:00Z"),
        legacyRow("t2", "2026-02-01T00:00:00Z"),
      ]);

      await expect(pipeline.deps.migration.seedProjectTopicModel("p1")).resolves.toBe("seeded");

      await expect(pipeline.repository.findTopicModelCursor("p1")).resolves.toEqual({
        id: expect.any(String),
        occurredAtMs: Date.parse("2026-02-01T00:00:00Z"),
      });
      expect(await pipeline.storedTopicNames()).toEqual(["topic-t1", "topic-t2"]);
    });
  });
});

describe("seedTopicModelHistory", () => {
  describe("given projects still hold pre-ownership Topic rows", () => {
    describe("when the boot seed pass runs", () => {
      it("walks the fleet without tripping the multitenancy guard", async () => {
        const { prisma } = guardedPrismaStub({
          topicPages: [["p1", "p2"], []],
          topicsByProject: {
            p1: [topicRow("t1", "p1")],
            p2: [topicRow("t2", "p2")],
          },
        });
        const { migration, recordTopics } = makeMigration(prisma);

        const summary = await migration.seedTopicModelHistory();

        expect(summary).toEqual({ seeded: 2, skipped: 0 });
        expect(recordTopics).toHaveBeenCalledTimes(2);
      });

      it("records each project's topics against its own tenant", async () => {
        const { prisma } = guardedPrismaStub({
          topicPages: [["p1"], []],
          topicsByProject: { p1: [topicRow("t1", "p1")] },
        });
        const { migration, recordTopics } = makeMigration(prisma);

        await migration.seedTopicModelHistory();

        expect(recordTopics).toHaveBeenCalledWith(
          expect.objectContaining({
            tenantId: "p1",
            mode: "replace",
            source: "seed",
            dedupeKey: "seed:v1",
          }),
        );
      });

      it("pages the global Project model, keeping only projects that own topics", async () => {
        const { prisma, pageArgs } = guardedPrismaStub({
          topicPages: [[]],
          topicsByProject: {},
        });
        const { migration } = makeMigration(prisma);

        await migration.seedTopicModelHistory();

        // A `topics: { some }` EXISTS filter selects the fleet — the same set
        // as a distinct-projectId scan of Topic, but off the global model…
        expect(pageArgs[0]?.where).toEqual(expect.objectContaining({ topics: { some: {} } }));
        // …and it carries no projectId of its own: Project is global, so the
        // guard never asks for one (that is the whole reason this walk works).
        expect(pageArgs[0]?.where?.["projectId"]).toBeUndefined();
      });
    });
  });

  describe("given the fleet spans more than one page", () => {
    describe("when the walk advances", () => {
      it("pages on a projectId cursor the guard accepts", async () => {
        const { prisma, pageArgs } = guardedPrismaStub({
          topicPages: [["p1"], ["p2"], []],
          topicsByProject: {
            p1: [topicRow("t1", "p1")],
            p2: [topicRow("t2", "p2")],
          },
        });
        const { migration } = makeMigration(prisma);

        const summary = await migration.seedTopicModelHistory();

        expect(summary.seeded).toBe(2);
        expect(pageArgs).toHaveLength(3);
        // The second page cursors past the last id of the first.
        expect(pageArgs[1]?.where?.["id"]).toEqual({ gt: "p1" });
      });
    });
  });

  describe("given a fleet larger than one page", () => {
    describe("when the boot seed pass walks it end to end", () => {
      /** @scenario "Seeding reaches every project that predates ownership" */
      it("records every project that owns topics, exactly once, and skips the rest", async () => {
        // 450 topic-owning projects + 50 topic-less, ids zero-padded so their
        // lexical order is the keyset order the seed pages by. 450 > the walk's
        // page size (200), so the walk must cross page boundaries and still
        // terminate — exactly where a botched cursor would skip or
        // double-count a project.
        const withTopics: string[] = [];
        const withoutTopics: string[] = [];
        for (let i = 0; i < 500; i++) {
          const id = `p${String(i).padStart(4, "0")}`;
          (i % 10 === 0 ? withoutTopics : withTopics).push(id);
        }

        const recorded: string[] = [];
        const recordTopics = vi.fn(async (cmd: { tenantId: string }) => {
          recorded.push(cmd.tenantId);
        });
        const { prisma } = fakeDbStub({
          projectsWithTopics: withTopics,
          projectsWithoutTopics: withoutTopics,
        });
        const { migration } = makeMigration(prisma, recordTopics);

        const summary = await migration.seedTopicModelHistory();

        // Nothing skipped: exactly the topic-owning projects, all of them.
        expect([...recorded].toSorted()).toEqual([...withTopics].toSorted());
        // No duplicates — a cursor that re-served a boundary row trips this.
        expect(new Set(recorded).size).toBe(recorded.length);
        // No topic-less project leaked in.
        expect(recorded.filter((id) => withoutTopics.includes(id))).toEqual([]);
        expect(summary).toEqual({ seeded: withTopics.length, skipped: 0 });
      });
    });
  });

  describe("given the projection already owns a project's model", () => {
    describe("when the pass reaches it", () => {
      /** @scenario "Seeding reaches every project that predates ownership" */
      it("skips that project instead of re-seeding it", async () => {
        const { prisma } = guardedPrismaStub({
          topicPages: [["p1", "p2"], []],
          topicsByProject: {
            p1: [topicRow("t1", "p1")],
            p2: [topicRow("t2", "p2")],
          },
          ownedProjectIds: new Set(["p1"]),
        });
        const { migration, recordTopics } = makeMigration(prisma);

        const summary = await migration.seedTopicModelHistory();

        expect(summary).toEqual({ seeded: 1, skipped: 1 });
        expect(recordTopics).toHaveBeenCalledTimes(1);
        expect(recordTopics).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "p2" }));
      });
    });
  });

  describe("given the tenancy guard validates the page query", () => {
    describe("when it is the unscoped Topic walk the seed used to issue", () => {
      it("rejects it, which is why the seed failed on every boot", async () => {
        expect(() =>
          guardProjectId(
            modelParams("Topic", "findMany", {
              distinct: ["projectId"],
              select: { projectId: true },
              orderBy: { projectId: "asc" },
              take: 200,
            }),
          ),
        ).toThrow(/requires a 'projectId' or 'projectId.in'/);
      });
    });

    describe("when it is the global Project page the seed now issues", () => {
      it("accepts it, because Project is a guard-exempt global model", () => {
        expect(() =>
          guardProjectId(
            modelParams("Project", "findMany", {
              where: { topics: { some: {} } },
              select: { id: true },
              orderBy: { id: "asc" },
              take: 200,
            }),
          ),
        ).not.toThrow();
      });
    });
  });
});
