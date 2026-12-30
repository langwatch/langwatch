/**
 * @vitest-environment node
 * The trigger query, monitor and plan columns against Postgres (`LANGWATCH_TEST_DATABASE_URL`).
 * Spec: modules/automation/specs/trigger-query.feature.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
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

const QUERY = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";

describe.skipIf(!databaseUrl)("given a trigger written as one LangWatchQL statement", () => {
  const namespace = `automation-trigger-query-${randomUUID()}`;
  let organizationId = "";
  let projectId = "";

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
    const project = await database().project.create({
      data: {
        name: namespace,
        slug: namespace,
        apiKey: namespace,
        teamId: team.id,
        language: "typescript",
        framework: "other",
      },
      select: { id: true },
    });
    projectId = project.id;
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["trigger", { projectId }],
      ["project", { id: projectId }],
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  describe("when it is read back and listed among the project's active triggers", () => {
    /** @scenario "The query, monitor and plan columns round-trip through Postgres" */
    it("answers the query, monitorId and plan as written, and clears the plan to null", async () => {
      const plan = failingResultsPlan("monitor_1");
      const created = await triggers().create({
        projectId,
        name: "Failing answers",
        action: "SEND_EMAIL",
        actionParams: { members: ["ada@example.com"] },
        filters: {},
        filterQuery: null,
        query: QUERY,
        monitorId: "monitor_1",
        matchPlan: plan,
      });

      const read = await triggers().findById({ triggerId: created.id, projectId });
      const listed = (await triggers().findActiveForProject(projectId)).find(
        (row) => row.id === created.id,
      );
      expect(read).toMatchObject({ query: QUERY, monitorId: "monitor_1", matchPlan: plan });
      expect(listed).toMatchObject({ query: QUERY, monitorId: "monitor_1", matchPlan: plan });

      const cleared = await triggers().update({
        id: created.id,
        projectId,
        query: null,
        monitorId: null,
        matchPlan: null,
        filterQuery: 'status:"error"',
      });
      expect(cleared).toMatchObject({ query: null, monitorId: null, matchPlan: null });
    });
  });
});
