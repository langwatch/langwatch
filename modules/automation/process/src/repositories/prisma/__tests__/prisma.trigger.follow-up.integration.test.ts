/**
 * @vitest-environment node
 * A monitor's live follow-up actions read from Postgres (`LANGWATCH_TEST_DATABASE_URL`).
 * Spec: modules/automation/specs/follow-up-actions.feature.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { frozenAt } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { failingResultsPlan } from "../../../__tests__/testing.ts";
import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("automation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

const refusingCipher = {
  encrypt: () => {
    throw new Error("unused");
  },
  decrypt: () => {
    throw new Error("unused");
  },
};

describe.skipIf(!databaseUrl)("given follow-up actions of one monitor in two projects", () => {
  const namespace = `automation-follow-up-${randomUUID()}`;
  const monitorId = `mon-${randomUUID()}`;
  let organizationId = "";
  const projectIds: string[] = [];

  const triggers = () =>
    PrismaTriggerRepository.create(database(), frozenAt(nowInstant()), refusingCipher);

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
    });
    for (const suffix of ["a", "b"]) {
      const project = await database().project.create({
        data: {
          name: `${namespace}-${suffix}`,
          slug: `${namespace}-${suffix}`,
          apiKey: `${namespace}-${suffix}`,
          teamId: team.id,
          language: "typescript",
          framework: "other",
        },
        select: { id: true },
      });
      projectIds.push(project.id);
    }
  });

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [
        ...projectIds.map((projectId) => ["trigger", { projectId }] as const),
        ...projectIds.map((id) => ["project", { id }] as const),
        ["team", { organizationId }],
        ["organization", { id: organizationId }],
      ]);
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  });

  /** One follow-up action stored at `minute`, so the read's order is the test's to state. */
  async function store({
    projectId,
    name,
    minute,
  }: {
    projectId: string;
    name: string;
    minute: number;
  }): Promise<string> {
    const created = await triggers().create({
      projectId,
      name,
      action: "SEND_EMAIL",
      actionParams: { members: ["a@example.com"] },
      query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${monitorId}' AND Passed = 0`,
      matchPlan: failingResultsPlan(monitorId),
      monitorId,
    });
    await database().trigger.update({
      where: { id: created.id, projectId },
      data: { createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)) },
    });
    return created.id;
  }

  describe("when the first project's live follow-up actions are read", () => {
    /** @scenario "The trigger repository finds a monitor's live follow-up actions" */
    it("answers only that project's live triggers, oldest first", async () => {
      const [first = "", second = ""] = projectIds;
      const later = await store({ projectId: first, name: "later", minute: 5 });
      const earlier = await store({ projectId: first, name: "earlier", minute: 1 });
      const deleted = await store({ projectId: first, name: "deleted", minute: 3 });
      await triggers().update({ id: deleted, projectId: first, deleted: true });
      await store({ projectId: second, name: "elsewhere", minute: 2 });

      const found = await triggers().findByMonitorId({ projectId: first, monitorId });

      expect(found.map((trigger) => trigger.id)).toEqual([earlier, later]);
    });
  });
});
