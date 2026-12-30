import { randomUUID } from "node:crypto";

/**
 * How the SDK's batch log resolves its experiment against real Postgres when posts arrive in
 * parallel, as an SDK sends them.
 * @see ../../../../specs/experiment-batch-log.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { UnavailableExperimentExecution } from "../../features/run/services/experiment-run-command-dispatcher.service.ts";
import { NoopExperimentWorkbenchUpdates } from "../../features/workbench/services/experiment-workbench.service.ts";
import { ExperimentFindOrCreateService } from "../../services/experiment-find-or-create.service.ts";
import { ExperimentService } from "../../services/experiment.service.ts";
import type { ExperimentDspyRetentionRepository } from "../experiment-dspy-retention.repository.ts";
import type { ExperimentDspyRepository } from "../experiment-dspy.repository.ts";
import type { ExperimentRunRepository } from "../experiment-run.repository.ts";
import { PrismaExperimentRepository } from "../prisma/prisma.experiment.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("experiment-find-or-create-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const namespace = `experiment-find-or-create-${randomUUID()}`;
let teamId = "";
let organizationId = "";
let projectId = "";

const database = (): PrismaClient => {
  if (!connection) throw new Error("DATABASE_URL is required for these tests");
  return connection.client;
};

const notReached = (): never => {
  throw new Error("this test never reads runs or DSPy steps");
};

const unusedRunRepository: ExperimentRunRepository = {
  findAll: notReached,
  findAggregates: notReached,
  listPage: notReached,
  findRun: notReached,
  findWorkflowVersions: notReached,
  findCellsOfTraces: notReached,
  eraseVerdicts: notReached,
  eraseTraces: notReached,
  settleStateDeletes: notReached,
  findStoredCells: notReached,
  findCellOfTrace: notReached,
};

const unusedDspyRepository: ExperimentDspyRepository = {
  upsert: notReached,
  findAll: notReached,
  findStep: notReached,
};

const resolver = (): ExperimentFindOrCreateService =>
  ExperimentFindOrCreateService.create(
    ExperimentService.create({
      repository: PrismaExperimentRepository.create(database()),
      runRepository: unusedRunRepository,
      dspyRepository: unusedDspyRepository,
      dspyRetention: createApiFixture<ExperimentDspyRetentionRepository>(),
      slugify: (value) => value.toLowerCase(),
      newId: () => `experiment_${randomUUID()}`,
      references: {
        prompts: {} as PromptApi,
        agents: createApiFixture<AgentApi>(),
        evaluators: createApiFixture<EvaluatorApi>(),
        workflows: createApiFixture<WorkflowApi>(),
        dataset: {} as DatasetApi,
      },
      execution: UnavailableExperimentExecution.create(),
      traces: createApiFixture<TraceApi>(),
      updates: NoopExperimentWorkbenchUpdates.create(),
    }),
  );

describe.skipIf(!databaseUrl)("given the SDK's batch log resolving its experiment", () => {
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
        language: "python",
        framework: "other",
      },
    });
    projectId = project.id;
  });

  beforeEach(async () => {
    await cleanupTestRows(database(), [["experiment", { projectId }]]);
  });

  afterAll(async () => {
    try {
      if (projectId) {
        await cleanupTestRows(database(), [
          ["experiment", { projectId }],
          ["project", { id: projectId }],
          ["team", { id: teamId }],
          ["organization", { id: organizationId }],
        ]);
      }
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("when several posts for a new slug arrive in parallel", () => {
    /** @scenario "Parallel batch posts for a new experiment slug land in one experiment" */
    it("resolves them all to one experiment", async () => {
      const service = resolver();

      const resolved = await Promise.all(
        Array.from({ length: 6 }, () =>
          service.resolve({
            projectId,
            experimentSlug: "nightly-regression",
            experimentName: "Nightly regression",
            experimentType: "BATCH_EVALUATION_V2",
          }),
        ),
      );

      expect(new Set(resolved.map((experiment) => experiment.id)).size).toBe(1);
      const rows = await database().experiment.findMany({
        where: { projectId },
        select: { slug: true },
      });
      expect(rows).toEqual([{ slug: "nightly-regression" }]);
    });
  });

  describe("when a post repeats an older experiment's name", () => {
    /** @scenario "A batch post that repeats an experiment's name moves it to the top of the experiments list" */
    it("lists it first and leaves its fields as they were", async () => {
      const service = resolver();
      const input = {
        projectId,
        experimentSlug: "nightly-regression",
        experimentName: "Nightly regression",
        experimentType: "BATCH_EVALUATION_V2" as const,
      };
      const older = await service.resolve(input);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await service.resolve({ ...input, experimentSlug: "weekly", experimentName: "Weekly" });
      await new Promise((resolve) => setTimeout(resolve, 20));

      await service.resolve(input);

      const page = await PrismaExperimentRepository.create(database()).findPage({
        projectId,
        skip: 0,
        take: 1,
      });
      expect(page.map((experiment) => experiment.id)).toEqual([older.id]);
      expect(page[0]).toMatchObject({
        name: older.name,
        slug: older.slug,
        workflowId: older.workflowId,
      });
    });
  });
});
