/**
 * @vitest-environment node
 * @see modules/annotation/specs/annotation-evaluation-corrections.feature
 */
import {
  ANNOTATION_CREATED_EVENT_TYPE,
  AnnotationCorrectionExistsError,
} from "@langwatch/annotation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";

import { recordingLifecycleSenders } from "../../eventing/__tests__/annotation-lifecycle.fixture.ts";
import { PostgresAnnotationRepositories } from "../../repositories/prisma/prisma.annotation.repositories.ts";
import { createAnnotationTestApp, createAnnotationTestTraces } from "./annotation.fixture.ts";

/** Hold the first two empty lookups until both transactions have read the same gap. */
class ConcurrentReads extends PrismaQueryGuard {
  readonly #ready = Promise.withResolvers<void>();
  emptyReads = 0;

  async execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    const result = await next(context.args);
    if (
      context.model === "Annotation" &&
      context.action === "findFirst" &&
      result === null &&
      this.emptyReads < 2
    ) {
      this.emptyReads++;
      if (this.emptyReads === 2) this.#ready.resolve();
      await this.#ready.promise;
    }
    return result;
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("given a result with no correction yet in Postgres", () => {
  /** @scenario Two simultaneous corrections by one reviewer leave one annotation */
  it("keeps the first correction and refuses a duplicate create without editing it", async () => {
    if (!databaseUrl) throw new Error("A test database is required");
    const guard = new ConcurrentReads();
    const connection = PrismaConnectionService.create({
      guard,
      logger: createLogger("langwatch:annotation:test:corrections"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const prisma = connection.client;
    const projectId = `test-review-${nanoid()}`;
    const facts = recordingLifecycleSenders();
    const traces = createAnnotationTestTraces();
    traces.findExistingTraceIds = async ({ traceIds }) => [...traceIds];
    traces.recordAnnotation = async () => {};
    const app = createAnnotationTestApp({
      repositories: PostgresAnnotationRepositories.create({ prisma }),
      dependencies: { traces },
      facts,
    });
    const save = (actorId: string, comment: string) =>
      app.createReview({
        projectId,
        actorId,
        comment,
        traceId: "trace-1",
        anchorKind: "evaluation",
        anchorId: "evaluation-1",
        correction: { passed: false },
        scoreOptions: {},
      });

    try {
      const results = await Promise.allSettled([save("ann", "one"), save("ann", "two")]);
      expect(guard.emptyReads).toBe(2);
      const saved = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      expect(saved).toHaveLength(1);
      expect(results).toContainEqual({
        status: "rejected",
        reason: expect.any(AnnotationCorrectionExistsError),
      });
      expect(
        await prisma.annotation.findMany({
          where: { projectId },
          select: { id: true, comment: true },
        }),
      ).toEqual([{ id: saved[0]!.id, comment: saved[0]!.comment }]);
      expect(facts.events().map((event) => event.type)).toEqual([ANNOTATION_CREATED_EVENT_TYPE]);
      const other = await save("ben", "three");
      expect(other.id).not.toBe(saved[0]!.id);

      const comment = await app.createReview({
        projectId,
        actorId: "ann",
        traceId: "trace-1",
        anchorKind: "evaluation",
        anchorId: "evaluation-1",
        comment: "Just a comment",
        scoreOptions: {},
      });
      await expect(
        app.updateReview({
          projectId,
          actorId: "ann",
          traceId: "trace-1",
          id: comment.id,
          comment: "A second correction",
          correction: { passed: false },
          scoreOptions: {},
        }),
      ).rejects.toBeInstanceOf(AnnotationCorrectionExistsError);
    } finally {
      await cleanupTestRows(prisma, [["annotation", { projectId }]]);
      await connection.closeOnce();
    }
  });
});
