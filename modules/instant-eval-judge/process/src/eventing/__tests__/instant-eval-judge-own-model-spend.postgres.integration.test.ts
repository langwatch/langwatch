/**
 * @vitest-environment node
 * The same retry over the process store production uses: Postgres inbox and outbox rows, leases
 * and dead letters.
 * Spec: modules/instant-eval-judge/specs/instant-eval-judge-own-model-spend.feature
 */
import { randomUUID } from "node:crypto";

import { PrismaProcessStore } from "@langwatch/eventing/server";
import { PROVIDER_USAGE_RETRY_MAX_ATTEMPTS } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type Answer,
  ownModelCalls,
  REQUEST_ID,
} from "./fixtures/instant-eval-judge-own-model-spend.fixtures.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("the own-model-spend retry against a real Postgres", () => {
  let connection: PrismaConnection;
  let prisma: PrismaClient;
  const projectIds: string[] = [];
  const open: ReturnType<typeof ownModelCalls>[] = [];

  beforeAll(() => {
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:test:instant-eval-judge-own-model-spend"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
    prisma = connection.client as PrismaClient;
  });

  afterAll(async () => {
    await Promise.all(open.map((opened) => opened.stop()));
    for (const projectId of projectIds) {
      await prisma.processManagerOutbox.deleteMany({ where: { projectId } });
      await prisma.processManagerInbox.deleteMany({ where: { projectId } });
      await prisma.processManagerInstance.deleteMany({ where: { projectId } });
    }
    await PrismaShutdownService.create().shutdown(connection);
  });

  function lane(ledgerAnswers: readonly Answer[]) {
    const projectId = `project-${randomUUID()}`;
    projectIds.push(projectId);
    const opened = ownModelCalls({
      ledgerAnswers,
      store: PrismaProcessStore.create({ database: prisma }),
      projectId,
    });
    open.push(opened);
    return opened;
  }

  /** @scenario "An own decision model usage write that keeps failing ends dead in the outbox, not dropped" */
  it("leaves a write that keeps failing dead after every attempt, then writes it on redrive", async () => {
    const spend = lane([
      ...Array<Answer>(1 + PROVIDER_USAGE_RETRY_MAX_ATTEMPTS).fill("throw"),
      "recorded",
    ]);
    await spend.classify();
    expect(await spend.firstAttempt()).toMatchObject({ status: "pending", attempts: 1 });
    await spend.stop();

    await spend.drain({ passes: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS + 2 });

    const [dead] = await spend.messages();
    expect(dead).toMatchObject({
      status: "dead",
      attempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
      payload: { entry: { requestId: REQUEST_ID } },
    });

    expect(await spend.redrive()).toBe(1);
    await spend.drain();
    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });

  it("records a write that failed once exactly once, however often the hand-off arrives", async () => {
    const spend = lane(["throw", "recorded"]);
    await spend.classify();
    await spend.firstAttempt();

    await spend.handOffAgain();
    await spend.handOffAgain();
    await spend.stop();

    expect(spend.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    const messages = await spend.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});
