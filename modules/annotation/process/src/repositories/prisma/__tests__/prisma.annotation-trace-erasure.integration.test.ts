import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaAnnotationQueueItemRepository } from "../prisma.annotation-queue-item.repository.ts";
import { PrismaAnnotationRepository } from "../prisma.annotation.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("langwatch:annotation:test:trace-erasure"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const namespace = nanoid();
const projectId = `test-project-annotation-erasure-${namespace}`;
const otherProjectId = `test-project-annotation-erasure-other-${namespace}`;
const erasedTraceId = `test-trace-erased-${namespace}`;
const keptTraceId = `test-trace-kept-${namespace}`;

describe.skipIf(!databaseUrl)(
  "erasing a project's annotation rows of traces deleted forever",
  () => {
    const annotations = PrismaAnnotationRepository.create({ prisma });
    const queueItems = PrismaAnnotationQueueItemRepository.create({ prisma });

    beforeAll(async () => {
      await prisma.annotation.createMany({
        data: [
          { id: `annotation-erased-${namespace}`, projectId, traceId: erasedTraceId, comment: "x" },
          { id: `annotation-kept-${namespace}`, projectId, traceId: keptTraceId, comment: "y" },
          {
            id: `annotation-other-${namespace}`,
            projectId: otherProjectId,
            traceId: erasedTraceId,
            comment: "z",
          },
        ],
      });
      await prisma.annotationQueueItem.createMany({
        data: [
          { id: `item-erased-${namespace}`, projectId, traceId: erasedTraceId },
          {
            id: `item-erased-done-${namespace}`,
            projectId,
            traceId: erasedTraceId,
            doneAt: new Date("2026-01-01T00:00:00.000Z"),
          },
          { id: `item-kept-${namespace}`, projectId, traceId: keptTraceId },
          { id: `item-other-${namespace}`, projectId: otherProjectId, traceId: erasedTraceId },
        ],
      });
    });

    afterAll(async () => {
      const projectIds = [projectId, otherProjectId];
      await prisma.annotationQueueItem.deleteMany({ where: { projectId: { in: projectIds } } });
      await prisma.annotation.deleteMany({ where: { projectId: { in: projectIds } } });
    });

    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("deletes only the erased trace's rows in that project, and a repeat deletes nothing", async () => {
      const input = { projectId, traceIds: [erasedTraceId] };

      await expect(queueItems.eraseTraces(input)).resolves.toBe(2);
      await expect(annotations.eraseTraces(input)).resolves.toBe(1);

      const leftAnnotations = await prisma.annotation.findMany({
        where: { projectId: { in: [projectId, otherProjectId] } },
        select: { projectId: true, traceId: true },
      });
      expect(leftAnnotations).toEqual(
        expect.arrayContaining([
          { projectId, traceId: keptTraceId },
          { projectId: otherProjectId, traceId: erasedTraceId },
        ]),
      );
      expect(leftAnnotations).toHaveLength(2);

      const leftItems = await prisma.annotationQueueItem.findMany({
        where: { projectId: { in: [projectId, otherProjectId] } },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      expect(leftItems.map((item) => item.id).toSorted()).toEqual(
        [`item-kept-${namespace}`, `item-other-${namespace}`].toSorted(),
      );

      await expect(queueItems.eraseTraces(input)).resolves.toBe(0);
      await expect(annotations.eraseTraces(input)).resolves.toBe(0);
    });
  },
);
