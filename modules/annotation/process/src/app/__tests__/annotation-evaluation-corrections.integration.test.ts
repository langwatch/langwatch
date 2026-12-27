/**
 * @vitest-environment node
 * @see modules/annotation/specs/annotation-evaluation-corrections.feature
 */
import {
  ANNOTATION_CREATED_EVENT_TYPE,
  ANNOTATION_UPDATED_EVENT_TYPE,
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

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("given a result with no correction yet in Postgres", () => {
  /** @scenario Two simultaneous corrections by one reviewer leave one annotation */
  it("records a creation and an edit for the same person and result", async () => {
    if (!databaseUrl) throw new Error("A test database is required");
    const connection = PrismaConnectionService.create({
      guard: new AllowTestQueries(),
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
      const [first, second] = await Promise.all([save("ann", "one"), save("ann", "two")]);
      expect(first.id).toBe(second.id);
      expect([first.comment, second.comment].toSorted()).toEqual(["one", "two"]);
      expect(await prisma.annotation.count({ where: { projectId } })).toBe(1);
      expect(
        facts
          .events()
          .map((event) => event.type)
          .toSorted(),
      ).toEqual([ANNOTATION_CREATED_EVENT_TYPE, ANNOTATION_UPDATED_EVENT_TYPE].toSorted());
      const other = await save("ben", "three");
      expect(other.id).not.toBe(first.id);
    } finally {
      await cleanupTestRows(prisma, [["annotation", { projectId }]]);
      await connection.closeOnce();
    }
  });
});
