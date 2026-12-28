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
 * @see modules/automation/specs/unmatchable-conditions.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TriggerSecretCipher } from "../../trigger.repository.ts";
import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";

/** Claiming a fire opens no secret. */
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
      logger: createLogger("langwatch:automation:test:trace-fire-reuse"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const namespace = nanoid();
const projectId = `test-project-trace-fire-reuse-${namespace}`;
const triggerId = `test-trigger-${namespace}`;
const reusedTraceId = `test-trace-reused-${namespace}`;
const recentTraceId = `test-trace-recent-${namespace}`;
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!databaseUrl)("claiming a fire for a trace id seen before", () => {
  const triggers = PrismaTriggerRepository.create(
    prisma,
    { now: () => nowInstant() },
    new UnusedCipher(),
  );
  const claim = (traceId: string) => triggers.claimSend({ triggerId, traceId, projectId });

  beforeAll(async () => {
    await prisma.triggerSent.createMany({
      data: [
        {
          id: `sent-reused-${namespace}`,
          triggerId,
          projectId,
          traceId: reusedTraceId,
          createdAt: new Date(Date.now() - 30 * DAY_MS),
        },
        {
          id: `sent-recent-${namespace}`,
          triggerId,
          projectId,
          traceId: recentTraceId,
          createdAt: new Date(Date.now() - 2 * DAY_MS),
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.triggerSent.deleteMany({ where: { projectId } });
  });

  /** @scenario "A reused trace id adds dataset rows of its own beside the earlier fire's rows" */
  it("names when a trace id last fired, for fires older than a week only", async () => {
    const lapsed = await triggers.findLapsedSends({
      triggerId,
      projectId,
      traceIds: [reusedTraceId, recentTraceId],
    });
    expect([...lapsed.keys()]).toEqual([reusedTraceId]);
    expect(Date.now() - (lapsed.get(reusedTraceId) ?? 0)).toBeGreaterThan(29 * DAY_MS);
  });

  /** @scenario "A fire recorded for an earlier trace with the same id does not hold back a new one" */
  it("claims a trace id whose fire is older than a week, once", async () => {
    const before = { triggerId, traceId: reusedTraceId, projectId };
    expect(await triggers.isSendClaimed(before)).toBe(false);
    expect(await claim(reusedTraceId)).toBe(true);
    expect(await triggers.isSendClaimed(before)).toBe(true);
    expect(await claim(reusedTraceId)).toBe(false);
    const claimed = await triggers.findClaimedTraceIds({
      triggerId,
      projectId,
      traceIds: [reusedTraceId, recentTraceId],
    });
    expect([...claimed].toSorted()).toEqual([recentTraceId, reusedTraceId].toSorted());
  });

  /** @scenario "A fire recorded for an earlier trace with the same id does not hold back a new one" */
  it("still sends a trace matched again within the week only once", async () => {
    expect(await claim(recentTraceId)).toBe(false);
    expect(await triggers.isSendClaimed({ triggerId, traceId: recentTraceId, projectId })).toBe(
      true,
    );
  });
});
