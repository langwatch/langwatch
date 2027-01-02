import { randomUUID } from "node:crypto";

import type { AgentApi } from "@langwatch/agent-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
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
import {
  ExperimentService,
  type ExperimentService as ExperimentServiceContract,
} from "../../services/experiment.service.ts";
import type { ExperimentDspyRetentionRepository } from "../experiment-dspy-retention.repository.ts";
import type { ExperimentDspyRepository } from "../experiment-dspy.repository.ts";
import type { ExperimentRunRepository } from "../experiment-run.repository.ts";
import { PrismaExperimentRepository } from "../prisma/prisma.experiment.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("experiment-archive-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const namespace = `experiment-archive-${randomUUID()}`;
let teamId = "";
let organizationId = "";
let projectId = "";
let otherProjectId = "";

const database = (): PrismaClient => {
  if (!connection) throw new Error("DATABASE_URL is required for Experiment archive tests");
  return connection.client;
};

const references = {
  prompts: {} as PromptApi,
  agents: createApiFixture<AgentApi>(),
  evaluators: createApiFixture<EvaluatorApi>(),
  workflows: createApiFixture<WorkflowApi>(),
  dataset: {} as DatasetApi,
};

const notReached = (): never => {
  throw new Error("this test never reads runs or DSPy steps");
};

const unusedRunRepository: ExperimentRunRepository = {
  findAll: notReached,
  findAggregates: notReached,
  findSummaries: notReached,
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

const service = (): ExperimentServiceContract =>
  ExperimentService.create({
    repository: PrismaExperimentRepository.create(database()),
    runRepository: unusedRunRepository,
    dspyRepository: unusedDspyRepository,
    dspyRetention: createApiFixture<ExperimentDspyRetentionRepository>(),
    slugify: (value) =>
      value
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/^-|-$/g, ""),
    newId: () => `experiment_${randomUUID()}`,
    references,
    execution: UnavailableExperimentExecution.create(),
    traces: createApiFixture<TraceApi>(),
    updates: NoopExperimentWorkbenchUpdates.create(),
  });

const state = (name: string) => ({
  name,
  datasets: [
    {
      id: "dataset_1",
      name: "Inline",
      type: "inline" as const,
      columns: [{ id: "input", name: "input", type: "string" }],
    },
  ],
  activeDatasetId: "dataset_1",
  targets: [],
  evaluators: [],
});

const handledCode = async (operation: Promise<unknown>): Promise<string | null> => {
  try {
    await operation;
    return null;
  } catch (error) {
    return HandledError.isHandled(error) ? error.code : null;
  }
};

describe.skipIf(!databaseUrl)("Experiment archive persistence", () => {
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
    const projects = await Promise.all(
      ["main", "other"].map((suffix) =>
        db.project.create({
          data: {
            name: `${namespace}-${suffix}`,
            slug: `${namespace}-${suffix}`,
            apiKey: `${namespace}-${suffix}`,
            teamId,
            language: "typescript",
            framework: "other",
          },
        }),
      ),
    );
    projectId = projects[0]!.id;
    otherProjectId = projects[1]!.id;
  });

  beforeEach(async () => {
    await cleanupTestRows(database(), [
      ["experimentVersion", { projectId: { in: [projectId, otherProjectId] } }],
      ["experiment", { projectId: { in: [projectId, otherProjectId] } }],
    ]);
  });

  afterAll(async () => {
    try {
      if (projectId) {
        await cleanupTestRows(database(), [
          ["experimentVersion", { projectId: { in: [projectId, otherProjectId] } }],
          ["experiment", { projectId: { in: [projectId, otherProjectId] } }],
          ["project", { id: { in: [projectId, otherProjectId] } }],
          ["team", { id: teamId }],
          ["organization", { id: organizationId }],
        ]);
      }
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("given an active experiment, an archived one and one of another project", () => {
    /** @scenario "Active experiments are listed by id and type alone" */
    it("lists only the active experiment of the project, by id and type", async () => {
      const experiments = service();
      const create = (input: { projectId: string; name: string }) =>
        experiments.createEvaluationsV3({
          projectId: input.projectId,
          state: state(input.name),
          actor: { label: "user" },
        });
      const active = await create({ projectId, name: "Active" });
      const archived = await create({ projectId, name: "Archived" });
      await create({ projectId: otherProjectId, name: "Other project" });
      await experiments.archive({ projectId, id: archived.experimentId });

      const kinds = await PrismaExperimentRepository.create(database()).findKinds({ projectId });

      expect(kinds).toEqual([{ id: active.experimentId, type: "EVALUATIONS_V3" }]);
      const named = (slug: string) =>
        PrismaExperimentRepository.create(database()).findKinds({ projectId, slug });
      expect(await named(active.slug)).toEqual(kinds);
      expect(await named(archived.slug)).toEqual([]);
      expect(await named("no-such-slug")).toEqual([]);
    });
  });

  describe("given an unarchived experiment", () => {
    describe("when the caller archives it", () => {
      /** @scenario Archiving an experiment sets archivedAt and preserves the row */
      it("preserves the row and stamps archivedAt", async () => {
        const experiments = service();
        const created = await experiments.createEvaluationsV3({
          projectId,
          state: state("Original"),
          actor: { label: "user" },
        });

        await experiments.archive({ projectId, id: created.experimentId });

        const row = await database().experiment.findFirst({
          where: { id: created.experimentId, projectId },
        });
        expect(row).not.toBeNull();
        expect(row?.archivedAt).not.toBeNull();
        expect(row!.archivedAt!.getTime()).toBeGreaterThan(Date.now() - 10_000);
        expect(row?.slug).toMatch(/-archived-/);
      });
    });
  });

  describe("given an archived experiment", () => {
    describe("when the caller archives it a second time", () => {
      /** @scenario A second click on the same already-archived experiment is a no-op */
      it("does not overwrite the original archivedAt timestamp", async () => {
        const experiments = service();
        const created = await experiments.createEvaluationsV3({
          projectId,
          state: state("Original"),
          actor: { label: "user" },
        });
        await experiments.archive({ projectId, id: created.experimentId });
        const first = await database().experiment.findFirstOrThrow({
          where: { id: created.experimentId, projectId },
        });

        await new Promise((resolve) => setTimeout(resolve, 20));
        await experiments.archive({ projectId, id: created.experimentId });

        const after = await database().experiment.findFirstOrThrow({
          where: { id: created.experimentId, projectId },
        });
        expect(after.archivedAt?.getTime()).toBe(first.archivedAt?.getTime());
      });
    });

    describe("when the caller reads it by id", () => {
      /** @scenario A single getExperiment by id returns archived experiments as not-found */
      it("answers not found", async () => {
        const experiments = service();
        const created = await experiments.createEvaluationsV3({
          projectId,
          state: state("Original"),
          actor: { label: "user" },
        });
        await experiments.archive({ projectId, id: created.experimentId });

        expect(
          await handledCode(experiments.getById({ projectId, id: created.experimentId })),
        ).toBe("experiment_not_found");
      });
    });
  });

  describe("given a project with one live and one archived experiment", () => {
    describe("when the caller lists experiments", () => {
      /** @scenario Archived experiments are hidden from the standard list query */
      it("returns only the live experiment", async () => {
        const experiments = service();
        const live = await experiments.createEvaluationsV3({
          projectId,
          state: state("Live"),
          actor: { label: "user" },
        });
        const archived = await experiments.createEvaluationsV3({
          projectId,
          state: state("Archived"),
          actor: { label: "user" },
        });
        await experiments.archive({ projectId, id: archived.experimentId });

        const list = await experiments.list({ projectId });

        expect(list.map((entry) => entry.id)).toContain(live.experimentId);
        expect(list.map((entry) => entry.id)).not.toContain(archived.experimentId);
      });
    });
  });

  describe("given an experiment that belongs to another project", () => {
    describe("when the caller archives it naming its own project", () => {
      /** @scenario An experiment from another project cannot be archived */
      it("refuses as not found and leaves the other project's row untouched", async () => {
        const experiments = service();
        const foreign = await experiments.createEvaluationsV3({
          projectId: otherProjectId,
          state: state("Foreign"),
          actor: { label: "user" },
        });

        expect(
          await handledCode(experiments.archive({ projectId, id: foreign.experimentId })),
        ).toBe("experiment_not_found");

        const row = await database().experiment.findFirst({
          where: { id: foreign.experimentId, projectId: otherProjectId },
        });
        expect(row?.archivedAt).toBeNull();
      });
    });
  });
});
