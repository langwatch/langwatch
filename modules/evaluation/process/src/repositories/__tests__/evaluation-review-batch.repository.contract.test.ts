import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The review batch store's contract, run against the memory twin always and the Postgres one
 * when `LANGWATCH_TEST_DATABASE_URL` names a test database. ADR-283.
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, describe, expect, it } from "vitest";

import type {
  EvaluationReviewBatchRepository,
  StoredReview,
} from "../evaluation-review-batch.repository.ts";
import { MemoryEvaluationReviewBatchRepository } from "../memory/memory.evaluation-review-batch.repository.ts";
import { PrismaEvaluationReviewBatchRepository } from "../prisma/prisma.evaluation-review-batch.repository.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const agreed: StoredReview = { outcome: "agreed", userId: "ann", annotationId: null, at: NOW };
const corrected: StoredReview = {
  outcome: "corrected",
  userId: "ben",
  annotationId: "annotation-1",
  at: NOW,
};

type Backend = Readonly<{ repository: () => EvaluationReviewBatchRepository; projectId: string }>;

function contractCases({ repository, projectId }: Backend): void {
  const openFor = (monitorId: string) =>
    repository().open({
      projectId,
      monitorId,
      evaluatorVersion: 3,
      items: ["one", "two"].map((evaluationId) => ({
        evaluationId,
        traceId: `trace-${evaluationId}`,
        passed: true,
        score: 0.5,
        label: null,
      })),
      createdById: "ann",
      createdAtMs: NOW,
    });
  const opened = async () => {
    const monitorId = `monitor-${randomUUID()}`;
    await openFor(monitorId);
    const [batch] = await repository().findOpen({ projectId, monitorId });
    if (!batch) throw new Error("no batch was opened");
    return { monitorId, batch, ids: { projectId, id: batch.id } };
  };
  const reviewsOf = async (ids: { projectId: string; id: string }) =>
    (await repository().findById(ids))[0]?.reviews;

  /** @scenario "Reviews recorded at the same moment are all kept" */
  it("keeps reviews recorded at once and never opens a second batch", async () => {
    const { monitorId, batch, ids } = await opened();

    await Promise.all([
      repository().recordReview({ ...ids, evaluationId: "one", review: agreed }),
      repository().recordReview({ ...ids, evaluationId: "two", review: corrected }),
    ]);

    expect(await reviewsOf(ids)).toEqual({ one: agreed, two: corrected });
    expect(await openFor(monitorId)).toBe(false);
    expect(await repository().findOpen({ projectId, monitorId })).toHaveLength(1);
    expect(batch).toMatchObject({ evaluatorVersion: 3, createdAtMs: NOW, closedAtMs: null });
    expect(batch.items.map(({ traceId }) => traceId)).toEqual(["trace-one", "trace-two"]);
  });

  it("lets a correction replace an agreement, and only its own person take it back", async () => {
    const { ids } = await opened();
    const record = (review: StoredReview) =>
      repository().recordReview({ ...ids, evaluationId: "one", review });

    expect(await record(agreed)).toBe("recorded");
    expect(await record(corrected)).toBe("recorded");
    expect(await record(agreed)).toBe("corrected_already");

    expect(await reviewsOf(ids)).toEqual({ one: corrected });

    const takenBack = { ...agreed, userId: corrected.userId };
    expect(await record(takenBack)).toBe("recorded");
    expect(await reviewsOf(ids)).toEqual({ one: takenBack });
  });

  it("records nothing on a closed batch and lists the closed ones newest first", async () => {
    const { monitorId, ids } = await opened();
    await repository().close({ ...ids, nowMs: NOW + 1_000 });
    await repository().close({ ...ids, nowMs: NOW + 9_000 });
    const late = { evaluationId: "one", review: agreed };
    expect(await repository().recordReview({ ...ids, ...late })).toBe("closed");
    expect(await repository().recordReview({ projectId, id: "gone", ...late })).toBe("closed");

    expect(await openFor(monitorId)).toBe(true);
    const [next] = await repository().findOpen({ projectId, monitorId });
    await repository().close({ projectId, id: next?.id ?? "", nowMs: NOW + 2_000 });

    const closed = await repository().findClosed({ projectId, monitorId, limit: 5 });
    expect(closed.map(({ id }) => id)).toEqual([next?.id, ids.id]);
    expect(closed[1]).toMatchObject({ closedAtMs: NOW + 1_000, reviews: {} });
    expect(await repository().findClosed({ projectId, monitorId, limit: 1 })).toHaveLength(1);
    expect(await repository().findById({ projectId: "another", id: ids.id })).toEqual([]);
  });
}

describe("given the memory review batch store", () => {
  const repository = MemoryEvaluationReviewBatchRepository.create();

  contractCases({ repository: () => repository, projectId: "project-1" });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("evaluation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres review batch store", () => {
  const projectId = `project-review-batch-${randomUUID()}`;

  afterAll(async () => {
    await cleanupTestRows(database(), [["evaluationReviewBatch", { projectId }]]);
  });

  contractCases({
    repository: () => PrismaEvaluationReviewBatchRepository.create({ prisma: database() }),
    projectId,
  });
});
