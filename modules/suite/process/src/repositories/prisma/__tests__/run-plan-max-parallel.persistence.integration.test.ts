/**
 * @vitest-environment node
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { randomUUID } from "node:crypto";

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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaSuiteRepository } from "../prisma.suite.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("run-plan-max-parallel-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) {
    throw new Error("DATABASE_URL is required for the run plan max parallel persistence test");
  }
  return connection.client;
}

const namespace = `run-plan-max-parallel-${randomUUID()}`;
let organizationId = "";
let teamId = "";
let projectId = "";

function createPlan(maxParallel?: number) {
  return PrismaSuiteRepository.create(database()).create({
    id: `suite_${randomUUID()}`,
    slug: `plan-${randomUUID()}`,
    projectId,
    name: "Max parallel plan",
    scenarioIds: [],
    targets: [],
    repeatCount: 1,
    labels: [],
    ...(maxParallel === undefined ? {} : { maxParallel }),
  });
}

function runByName(name: string, config: { maxParallel?: number | null }) {
  return PrismaSuiteRepository.create(database()).findOrCreatePlanByName({
    id: `suite_${randomUUID()}`,
    projectId,
    name,
    scope: { mode: "scenarios" },
    targets: [],
    scenarioIds: [],
    config: { scope: { mode: "scenarios" }, targets: [], ...config },
  });
}

describe.skipIf(!databaseUrl)("Run plan max parallel runs persistence", () => {
  beforeAll(async () => {
    const db = database();
    organizationId = (await db.organization.create({ data: { name: namespace, slug: namespace } }))
      .id;
    teamId = (await db.team.create({ data: { name: namespace, slug: namespace, organizationId } }))
      .id;
    projectId = (
      await db.project.create({
        data: {
          name: namespace,
          slug: namespace,
          apiKey: namespace,
          teamId,
          language: "typescript",
          framework: "other",
        },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      if (projectId) {
        await cleanupTestRows(database(), [
          ["simulationSuite", { projectId }],
          ["project", { id: projectId }],
          ["team", { id: teamId }],
          ["organization", { id: organizationId }],
        ]);
      }
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("given a run plan created with a max of 2", () => {
    /** @scenario "A run plan's max parallel runs is stored and kept" */
    it("reads the max back, and a plan created without one as no limit", async () => {
      const repository = PrismaSuiteRepository.create(database());
      const capped = await createPlan(2);
      const uncapped = await createPlan();

      expect(await repository.findById({ id: capped.id, projectId })).toMatchObject({
        maxParallel: 2,
      });
      expect(await repository.findById({ id: uncapped.id, projectId })).toMatchObject({
        maxParallel: null,
      });
    });
  });

  describe("when the plan is saved", () => {
    /** @scenario "A run plan's max parallel runs is stored and kept" */
    it("keeps the max when the save leaves it out, and stores no limit when it clears it", async () => {
      const repository = PrismaSuiteRepository.create(database());
      const created = await createPlan(2);

      await repository.update({ id: created.id, projectId, name: "Renamed plan" });
      const kept = await repository.findById({ id: created.id, projectId });
      await repository.update({ id: created.id, projectId, maxParallel: null });
      const cleared = await repository.findById({ id: created.id, projectId });

      expect(kept).toMatchObject({ name: "Renamed plan", maxParallel: 2 });
      expect(cleared).toMatchObject({ maxParallel: null });
    });
  });

  describe("when the plan is run by its name", () => {
    /** @scenario "A run plan's max parallel runs is stored and kept" */
    it("creates it with the max, keeps it when a run leaves it out, and clears it on null", async () => {
      const name = `By name ${randomUUID()}`;

      const created = await runByName(name, { maxParallel: 2 });
      const kept = await runByName(name, {});
      const cleared = await runByName(name, { maxParallel: null });

      expect(created).toMatchObject({ created: true, suite: { maxParallel: 2 } });
      expect(kept).toMatchObject({
        created: false,
        suite: { id: created.suite.id, maxParallel: 2 },
      });
      expect(cleared).toMatchObject({
        created: false,
        suite: { id: created.suite.id, maxParallel: null },
      });
    });
  });
});
