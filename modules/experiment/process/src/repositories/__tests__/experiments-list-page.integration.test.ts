import { randomUUID } from "node:crypto";

/**
 * The evaluations list page query against real Postgres: kind labels, a search
 * that treats `%` and `_` literally, legacy-row exclusion, and a count that
 * matches the page it cuts.
 */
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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
      logger: createLogger("experiments-list-page-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const namespace = `experiments-list-page-${randomUUID()}`;
let teamId = "";
let organizationId = "";
let projectId = "";

const database = (): PrismaClient => {
  if (!connection) throw new Error("DATABASE_URL is required for these tests");
  return connection.client;
};

const repository = (): PrismaExperimentRepository => PrismaExperimentRepository.create(database());

let slugCounter = 0;
async function createExperiment(input: {
  name?: string;
  type: "DSPY" | "BATCH_EVALUATION" | "BATCH_EVALUATION_V2" | "EVALUATIONS_V3";
  workbenchState?: Record<string, unknown>;
}): Promise<string> {
  slugCounter += 1;
  const experiment = await database().experiment.create({
    data: {
      name: input.name ?? `Experiment ${slugCounter}`,
      type: input.type,
      slug: `${namespace}-${slugCounter}`,
      projectId,
      workbenchState: input.workbenchState,
    },
  });
  return experiment.id;
}

describe.skipIf(!databaseUrl)("the evaluations list page against Postgres", () => {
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

  it("treats a percent sign in the search as a literal, not a wildcard", async () => {
    await createExperiment({ name: "100% coverage", type: "BATCH_EVALUATION_V2" });
    await createExperiment({ name: "plain coverage", type: "BATCH_EVALUATION_V2" });

    const page = await repository().listEvaluationsListPage({
      projectId,
      skip: 0,
      take: 10,
      search: "%",
    });

    expect(page.totalHits).toBe(1);
    expect(page.experiments.map((experiment) => experiment.name)).toEqual(["100% coverage"]);
  });

  it("treats an underscore in the search as a literal, not a wildcard", async () => {
    await createExperiment({ name: "A_B report", type: "BATCH_EVALUATION_V2" });
    await createExperiment({ name: "AXB report", type: "BATCH_EVALUATION_V2" });

    const page = await repository().listEvaluationsListPage({
      projectId,
      skip: 0,
      take: 10,
      search: "a_b",
    });

    expect(page.totalHits).toBe(1);
    expect(page.experiments.map((experiment) => experiment.name)).toEqual(["A_B report"]);
  });

  it("filters by the kind label the list shows", async () => {
    await createExperiment({ name: "sdk one", type: "BATCH_EVALUATION_V2" });
    await createExperiment({ name: "batch one", type: "BATCH_EVALUATION" });
    await createExperiment({ name: "workbench one", type: "EVALUATIONS_V3" });
    await createExperiment({
      name: "scan one",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "scan" },
    });

    const sdk = await repository().listEvaluationsListPage({
      projectId,
      skip: 0,
      take: 10,
      kinds: ["SDK"],
    });
    expect(sdk.experiments.map((experiment) => experiment.name)).toEqual(["sdk one"]);

    const workbench = await repository().listEvaluationsListPage({
      projectId,
      skip: 0,
      take: 10,
      kinds: ["Workbench"],
    });
    expect(workbench.experiments.map((experiment) => experiment.name)).toEqual(["workbench one"]);

    const scan = await repository().listEvaluationsListPage({
      projectId,
      skip: 0,
      take: 10,
      kinds: ["Vulnerability scan"],
    });
    expect(scan.experiments.map((experiment) => experiment.name)).toEqual(["scan one"]);
  });

  it("keeps a legacy live workflow out of the list", async () => {
    await createExperiment({ name: "sdk one", type: "BATCH_EVALUATION_V2" });
    await createExperiment({
      name: "legacy live",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "real_time" },
    });

    const page = await repository().listEvaluationsListPage({ projectId, skip: 0, take: 10 });

    expect(page.experiments.map((experiment) => experiment.name)).toEqual(["sdk one"]);
  });

  it("reports a total that matches the page it cuts", async () => {
    for (let index = 0; index < 5; index += 1) {
      await createExperiment({ name: `experiment ${index}`, type: "BATCH_EVALUATION_V2" });
    }

    const first = await repository().listEvaluationsListPage({ projectId, skip: 0, take: 2 });
    const second = await repository().listEvaluationsListPage({ projectId, skip: 2, take: 2 });

    expect(first.totalHits).toBe(5);
    expect(second.totalHits).toBe(5);
    expect(first.experiments).toHaveLength(2);
    expect(second.experiments).toHaveLength(2);
    expect(
      new Set([...first.experiments, ...second.experiments].map((experiment) => experiment.id))
        .size,
    ).toBe(4);
  });

  it("keys the status path to the same filters as the page", async () => {
    const sdk = await createExperiment({ name: "sdk one", type: "BATCH_EVALUATION_V2" });
    await createExperiment({ name: "batch one", type: "BATCH_EVALUATION" });

    const ids = await repository().findEvaluationsListCandidateIds({
      projectId,
      search: "sdk",
      kinds: ["SDK"],
    });
    expect(ids).toEqual([sdk]);
  });
});
