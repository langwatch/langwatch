import { randomUUID } from "node:crypto";

import type { AgentApi, AgentOverview, ConnectorFixtureType } from "@langwatch/agent-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import {
  MAX_RUN_PARAMETER_BYTES,
  type SimulationService,
  type Scenario,
  type ScenarioParameterDefinition,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant, type Instant } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type {
  ScenarioClock,
  ScenarioTestSuiteId,
  ScenarioId,
  ScenarioSecretCipher,
} from "../../../app/scenario.app.ts";
import { ScenarioService } from "../../../services/scenario.service.ts";
import { PrismaScenarioRepository } from "../scenario.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

class ScenarioIds implements ScenarioId {
  next(): string {
    return `scenario_${randomUUID()}`;
  }
}

class TestSuiteIds implements ScenarioTestSuiteId {
  next(): string {
    return `test_suite_${randomUUID()}`;
  }
}

class TestClock implements ScenarioClock {
  now(): Instant {
    return nowInstant();
  }
}

class TestSecretCipher implements ScenarioSecretCipher {
  encrypt(plaintext: string): string {
    return plaintext;
  }

  decrypt(ciphertext: string): string {
    return ciphertext;
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("scenario-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (!connection) {
    throw new Error("DATABASE_URL is required for Scenario parameter persistence tests");
  }

  return connection.client;
}

const namespace = `scenario-parameters-${randomUUID()}`;
let organizationId = "";
let teamId = "";
let projectId = "";
let scenarios: ScenarioService;
/** The same service with a project connector whose "users" type needs an email. */
let guarded: ScenarioService;

const needsEmail: ConnectorFixtureType = {
  name: "users",
  list: true,
  schema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
};
const fittingDefaults = [{ name: "customers", defaultValue: [{ name: "Anna" }] }];
/** Two fixture defaults that each fit the cap alone and pass it together. */
const oversizedDefaults = ["customers", "orders"].map((name) => ({
  name,
  defaultValue: [{ notes: "x".repeat(MAX_RUN_PARAMETER_BYTES / 2) }],
}));

/** A scenario at version 2 whose version 1 holds `parameters`. */
async function scenarioWithFirstVersion(
  parameters: ScenarioParameterDefinition[],
): Promise<Scenario> {
  const scenario = await scenarios.create({
    projectId,
    name: "Refund flow",
    situation: "situation v1",
    criteria: ["The agent helps"],
    labels: [],
    parameters,
  });
  return scenarios.update({ id: scenario.id, projectId, situation: "situation v2" });
}

/** Rewrites version 1's stored parameters, as a version saved before the cap existed would hold. */
async function storeFirstVersionParameters({
  scenarioId,
  parameters,
}: {
  scenarioId: string;
  parameters: ScenarioParameterDefinition[];
}): Promise<void> {
  const where = { scenarioId, projectId, version: 1 };
  const { snapshot } = await database().scenarioVersion.findFirstOrThrow({ where });
  const envelope = snapshot as { fields: Record<string, unknown> };
  // Round-tripped so the patched envelope reads as Prisma's JSON input type.
  const patched = JSON.parse(
    JSON.stringify({ ...envelope, fields: { ...envelope.fields, parameters } }),
  );
  await database().scenarioVersion.updateMany({ where, data: { snapshot: patched } });
}

describe.skipIf(!databaseUrl)("Scenario parameter definition persistence", () => {
  beforeAll(async () => {
    const db = database();
    const organization = await db.organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await db.team.create({
      data: { name: namespace, slug: namespace, organizationId },
    });
    teamId = team.id;
    const project = await db.project.create({
      data: {
        name: namespace,
        slug: namespace,
        apiKey: namespace,
        teamId,
        language: "typescript",
        framework: "other",
      },
    });
    projectId = project.id;

    const mockSimulations = {
      getScenarioSetsData: async () => [],
      findScenarioRunData: async () => null,
      hasRemovedTrace: async () => false,
      getBatchHistoryForScenarioSet: async () => ({
        batches: [],
        hasMore: false,
        lastUpdatedAt: 0,
        totalCount: 0,
      }),
      findBatchSummary: async () => null,
      getRunDataForBatchRun: async () => ({ changed: false, lastUpdatedAt: 0 }),
      getRunDataForScenarioSet: async () => ({ runs: [], hasMore: false }),
      getAllRunDataForScenarioSet: async () => [],
      getBatchRunCountForScenarioSet: async () => 0,
      getExternalSetSummaries: async () => [],
      getInternalSuiteSummaries: async () => [],
      getLastResultSummaries: async () => [],
      getRunDataForAllSuites: async () => ({ changed: false, lastUpdatedAt: 0 }),
      getLastUpdatedAt: async () => 0,
      getRunIdsForSet: async () => ({ runIds: [], reachedCap: false }),
      countRunsForExport: async () => 0,
      countUsage: async () => 0,
      countOrganizationRuns: async () => 0,
      findRunCountsByProject: async () => [],
      listRunsForExport: async () => ({ runs: [], hasMore: false }),
      queueRun: async () => {},
      startRun: async () => {},
      messageSnapshot: async () => {},
      textMessageStart: async () => {},
      textMessageEnd: async () => {},
      finishRun: async () => {},
      recordEvaluations: async () => {},
      cancelRun: async () => {},
      deleteRun: async () => {},
      recordAgentInstance: async () => {},
      recordCutAtLimit: async () => {},
      refreshMetadata: async () => {},
      recordHooks: async () => {},
      recordRedTeamReport: async () => {},
    } satisfies SimulationService;

    const options = {
      repository: PrismaScenarioRepository.create(db, new TestSecretCipher()),
      simulations: mockSimulations,
      ids: new ScenarioIds(),
      testSuiteIds: new TestSuiteIds(),
      clock: new TestClock(),
    };
    scenarios = ScenarioService.create(options);
    const connector = { id: "agent_shop", name: "Shop connector", type: "connector" };
    guarded = ScenarioService.create({
      ...options,
      agents: createApiFixture<AgentApi>({
        getAll: async () => [{ ...connector, fixtureTypes: [needsEmail] } as AgentOverview],
      }),
    });
  });

  beforeEach(async () => {
    await cleanupTestRows(database(), [
      ["scenarioVersion", { projectId }],
      ["scenario", { projectId }],
    ]);
  });

  afterAll(async () => {
    try {
      if (projectId) {
        await cleanupTestRows(database(), [
          ["scenarioVersion", { projectId }],
          ["scenario", { projectId }],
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

  /** @scenario "Parameter definitions are persisted on a scenario" */
  it("reads the declarations back with their descriptions and defaults", async () => {
    const created: Scenario = await scenarios.create({
      projectId,
      name: "Refund Test",
      situation: "A {{ params.account_tier }} customer requests a refund",
      criteria: ["Acknowledges issue"],
      labels: ["support"],
      parameters: [
        {
          name: "account_tier",
          description: "Which plan the customer is on",
          defaultValue: "gold",
        },
        { name: "region" },
      ],
    });

    const readBack = await scenarios.getById({ id: created.id, projectId });

    expect(readBack.parameters).toEqual([
      {
        name: "account_tier",
        description: "Which plan the customer is on",
        defaultValue: "gold",
      },
      { name: "region" },
    ]);
  });

  /** @scenario "Parameter definitions are persisted on a scenario" */
  it("reads a secret declaration back as secret", async () => {
    const created: Scenario = await scenarios.create({
      projectId,
      name: "Secret Test",
      situation: "The agent calls the billing API",
      criteria: ["Calls the API"],
      labels: [],
      parameters: [{ name: "api_token", description: "The billing token", secret: true }],
    });

    const readBack = await scenarios.getById({ id: created.id, projectId });

    expect(readBack.parameters).toEqual([
      { name: "api_token", description: "The billing token", secret: true },
    ]);
  });

  describe("when a version is restored", () => {
    const restoreFirst = (service: ScenarioService, scenarioId: string) =>
      service.restoreVersion({
        projectId,
        scenarioId,
        version: 1,
        actor: { userId: null, label: "api" },
      });

    /** @scenario "Restoring a version whose fixture defaults pass 64 KiB together is refused" */
    it("refuses defaults past 64 KiB together and leaves the scenario as it was", async () => {
      const { id } = await scenarioWithFirstVersion(fittingDefaults);
      await storeFirstVersionParameters({ scenarioId: id, parameters: oversizedDefaults });

      await expect(restoreFirst(scenarios, id)).rejects.toMatchObject({
        code: "scenario_parameter_values_too_large",
      });
      await expect(scenarios.getById({ id, projectId })).resolves.toMatchObject({
        version: 2,
        situation: "situation v2",
        parameters: fittingDefaults,
      });
    });

    /** @scenario "Restoring a version whose fixture defaults pass 64 KiB together is refused" */
    it("restores a version whose defaults fit the cap", async () => {
      const { id } = await scenarioWithFirstVersion(fittingDefaults);

      await expect(restoreFirst(scenarios, id)).resolves.toMatchObject({
        version: 3,
        situation: "situation v1",
        parameters: fittingDefaults,
      });
    });

    /** @scenario "A scenario whose fixture default no declaring connector accepts is refused when saved" */
    it("refuses a users default no declaring connector accepts and restores nothing", async () => {
      const usersWithoutEmail = [{ name: "users", defaultValue: [{ role: "ADMIN" }] }];
      const { id } = await scenarioWithFirstVersion(usersWithoutEmail);

      await expect(restoreFirst(guarded, id)).rejects.toMatchObject({
        code: "scenario_parameter_fixture_schema_invalid",
        meta: { name: "users", path: "users[0].email", targetLabel: "Shop connector" },
      });
      await expect(scenarios.getById({ id, projectId })).resolves.toMatchObject({
        version: 2,
        situation: "situation v2",
      });
    });
  });
});
