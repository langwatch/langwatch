import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowInstant } from "@langwatch/time";
/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TriggerSecretCipher } from "../../trigger.repository.ts";
import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";

/** Erasing sent records opens no secret. */
class UnusedCipher extends TriggerSecretCipher {
  encrypt(): string {
    throw new Error("no secret is sealed here");
  }
  decrypt(): string {
    throw new Error("no secret is opened here");
  }
}

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("langwatch:automation:test:trace-erasure"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const namespace = nanoid();
const projectId = `test-project-trigger-erasure-${namespace}`;
const otherProjectId = `test-project-trigger-erasure-other-${namespace}`;
const triggerId = `test-trigger-${namespace}`;
const erasedTraceId = `test-trace-erased-${namespace}`;
const keptTraceId = `test-trace-kept-${namespace}`;

describe.skipIf(!databaseUrl)("erasing a project's sent alerts of traces deleted forever", () => {
  const triggers = PrismaTriggerRepository.create(
    prisma,
    { now: () => nowInstant() },
    new UnusedCipher(),
  );

  beforeAll(async () => {
    await prisma.triggerSent.createMany({
      data: [
        { id: `sent-erased-${namespace}`, triggerId, projectId, traceId: erasedTraceId },
        { id: `sent-kept-${namespace}`, triggerId, projectId, traceId: keptTraceId },
        {
          id: `sent-graph-${namespace}`,
          triggerId: `${triggerId}-graph`,
          projectId,
          traceId: null,
        },
        {
          id: `sent-other-${namespace}`,
          triggerId: `${triggerId}-other`,
          projectId: otherProjectId,
          traceId: erasedTraceId,
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.triggerSent.deleteMany({
      where: { projectId: { in: [projectId, otherProjectId] } },
    });
  });

  /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
  it("deletes only the erased trace's sent records in that project, and a repeat deletes nothing", async () => {
    const input = { projectId, traceIds: [erasedTraceId] };

    await expect(triggers.eraseSendsOfTraces(input)).resolves.toBe(1);
    await expect(triggers.eraseSendsOfTraces(input)).resolves.toBe(0);

    const left = await prisma.triggerSent.findMany({
      where: { projectId: { in: [projectId, otherProjectId] } },
      select: { id: true },
    });
    expect(left.map((sent) => sent.id).toSorted()).toEqual(
      [`sent-kept-${namespace}`, `sent-graph-${namespace}`, `sent-other-${namespace}`].toSorted(),
    );
  });
});
