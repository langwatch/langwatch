/**
 * Batch-evaluation rows over Postgres keep an absent score or verdict empty and
 * accept evaluator data with undefined fields.
 * @see modules/dataset/specs/batch-evaluation-rows.feature
 * @vitest-environment node
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaBatchEvaluationRepository } from "../prisma.batch-evaluation.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaBatchEvaluationRepository", () => {
  const namespace = `batch-evaluation-${randomUUID()}`;
  const organizationId = `${namespace}-organization`;
  const teamId = `${namespace}-team`;
  const projectId = `${namespace}-project`;
  const datasetId = `${namespace}-dataset`;
  const experimentId = `${namespace}-experiment`;

  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:dataset:test:batch-evaluation"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaBatchEvaluationRepository.create({ prisma });

  const row = (overrides: { id: string; score: number | null; passed: boolean | null }) => ({
    experimentId,
    projectId,
    data: { input: "hi", output: "hello there", expected_output: undefined },
    status: "processed",
    label: null,
    details: "",
    cost: 0,
    evaluation: "langevals/llm_category",
    datasetSlug: "support-questions",
    datasetId,
    ...overrides,
  });

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: organizationId, name: namespace, slug: namespace },
    });
    await prisma.team.create({
      data: { id: teamId, organizationId, name: namespace, slug: namespace },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        teamId,
        name: projectId,
        slug: projectId,
        apiKey: projectId,
        language: "typescript",
        framework: "test",
      },
    });
    await prisma.dataset.create({
      data: {
        id: datasetId,
        projectId,
        name: "Support questions",
        slug: "support-questions",
        columnTypes: [],
        sizeBytes: 2048n,
      },
    });
    await prisma.experiment.create({
      data: { id: experimentId, projectId, slug: namespace, type: "BATCH_EVALUATION" },
    });
  });

  beforeEach(async () => {
    await prisma.batchEvaluation.deleteMany({ where: { projectId } });
  });

  afterAll(async () => {
    await prisma.batchEvaluation.deleteMany({ where: { projectId } });
    await prisma.experiment.deleteMany({ where: { projectId } });
    await prisma.dataset.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  describe("when a row's data carries a field the evaluator left undefined", () => {
    /** @scenario "A batch-evaluation row stores data fields the evaluator left undefined" */
    it("stores the row with that field absent", async () => {
      await repository.create(row({ id: `${namespace}-scored`, score: 0.8, passed: true }));

      const [stored] = await repository.findAllByExperiment({ projectId, experimentId });
      expect(stored?.data).toEqual({ input: "hi", output: "hello there" });
    });
  });

  describe("when a row has no score and no verdict", () => {
    /** @scenario "A batch-evaluation row with no score or verdict reads back empty" */
    it("reads back empty and leaves the average to the scored rows", async () => {
      await repository.create(row({ id: `${namespace}-scored`, score: 0.8, passed: true }));
      await repository.create(row({ id: `${namespace}-unscored`, score: null, passed: null }));

      const rows = await repository.findAllByExperiment({ projectId, experimentId });
      expect(rows.find((stored) => stored.id === `${namespace}-unscored`)).toMatchObject({
        score: null,
        passed: null,
      });
      await expect(repository.summariseByExperiment({ projectId })).resolves.toEqual([
        expect.objectContaining({
          experimentId,
          _avg: { score: 0.8 },
          _count: { experimentId: 2 },
        }),
      ]);
    });
  });

  describe("when the dataset has a stored size", () => {
    /** @scenario "An experiment's batch-evaluation rows read back over a dataset with a stored size" */
    it("reads rows that carry only the dataset's id, name and slug", async () => {
      await repository.create(row({ id: `${namespace}-scored`, score: 0.8, passed: true }));

      const rows = await repository.findAllByExperiment({ projectId, experimentId });

      expect(rows[0]?.dataset).toEqual({
        id: datasetId,
        name: "Support questions",
        slug: "support-questions",
      });
      expect(() => JSON.stringify(rows)).not.toThrow();
    });
  });
});
