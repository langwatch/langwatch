import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaShutdownService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * @vitest-environment node
 * @see modules/annotation/specs/annotation-evaluation-corrections.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
      logger: createLogger("langwatch:annotation:test:corrections"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const projectId = `test-project-annotation-corrections-${nanoid()}`;
const otherProjectId = `${projectId}-other`;

function rowOf(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `${id}-${projectId}`,
    projectId,
    traceId: `trace-${id}`,
    anchorKind: "evaluation",
    anchorId: `evaluation-${id}`,
    ...overrides,
  };
}
const at = (day: number) => ({ createdAt: new Date(Date.UTC(2026, 11, day)) });
const correction = { passed: false };

describe.skipIf(!databaseUrl)("given corrections, comments on results and on traces", () => {
  beforeAll(async () => {
    await prisma.annotation.createMany({
      data: [
        rowOf("oldest", { ...at(1), correction }),
        rowOf("newest", { ...at(9), correction }),
        rowOf("middle", { ...at(5), correction }),
        rowOf("comment", at(10)),
        rowOf("on-trace", { ...at(11), anchorKind: null, anchorId: null }),
        rowOf("elsewhere", { ...at(12), correction, projectId: otherProjectId }),
      ],
    });
  });

  afterAll(async () => {
    try {
      for (const project of [projectId, otherProjectId]) {
        await prisma.annotation.deleteMany({ where: { projectId: project } });
      }
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  });

  /** @scenario A project's corrections are listed newest first */
  it("answers the corrections alone, newest first and no more than asked", async () => {
    const annotations = PrismaAnnotationRepository.create({ prisma });

    const listed = await annotations.findAll({
      projectId,
      anchor: "all",
      isCorrection: true,
      order: "desc",
      limit: 2,
    });

    expect(listed.map(({ traceId }) => traceId)).toEqual(["trace-newest", "trace-middle"]);
    expect(listed[0]?.correction).toEqual(correction);
  });

  /** @scenario A project's corrections are listed newest first */
  it("answers none when only comments on traces are asked for", async () => {
    const annotations = PrismaAnnotationRepository.create({ prisma });

    const listed = await annotations.findAll({ projectId, anchor: "trace", isCorrection: true });

    expect(listed).toEqual([]);
  });
});
