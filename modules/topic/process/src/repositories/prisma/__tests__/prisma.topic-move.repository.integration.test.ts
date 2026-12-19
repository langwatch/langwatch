/**
 * What the move to a topic clustering online evaluation keeps in Postgres: the project's default
 * topic evaluation with its progress, and the daily clustering's spend it sets the cap from.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaTopicClusteringRepository } from "../prisma.topic-clustering.repository.ts";
import { PrismaTopicDefaultEvaluationRepository } from "../prisma.topic-default-evaluation.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-topic-move-${randomUUID()}`;
const organizationId = `${namespace}-org`;
const teamId = `${namespace}-team`;
const projectId = `${namespace}-project`;
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!databaseUrl)("Prisma topic move store", () => {
  let connection: PrismaConnection;
  let defaults: PrismaTopicDefaultEvaluationRepository;
  let clustering: PrismaTopicClusteringRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:topic:test:move"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const prisma = connection.client;
    defaults = PrismaTopicDefaultEvaluationRepository.create({ database: prisma });
    clustering = PrismaTopicClusteringRepository.create({ database: prisma });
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
  });

  afterAll(async () => {
    if (!connection) return;
    const prisma = connection.client;
    await prisma.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    await prisma.cost.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  /** @scenario "The default topic evaluation and the move's progress are kept per project" */
  it("keeps one row per project with the evaluation and the backfill progress", async () => {
    await expect(defaults.find({ projectId })).resolves.toBeNull();

    await defaults.save({
      projectId,
      evaluatorId: "evaluator_1",
      monitorId: null,
      backfillAfter: null,
      movedAtMs: null,
    });
    await defaults.save({
      projectId,
      evaluatorId: "evaluator_1",
      monitorId: "monitor_1",
      backfillAfter: "1765000000000:trace_b",
      movedAtMs: 1_765_000_100_000,
    });

    await expect(defaults.find({ projectId })).resolves.toEqual({
      projectId,
      evaluatorId: "evaluator_1",
      monitorId: "monitor_1",
      backfillAfter: "1765000000000:trace_b",
      movedAtMs: 1_765_000_100_000,
    });
    await expect(
      connection.client.topicDefaultEvaluation.count({ where: { projectId } }),
    ).resolves.toBe(1);
  });

  /** @scenario "A pass that lost its claim cannot overwrite the move's saved row" */
  it("drops a write that would replace the saved evaluation or undo a finished move", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const row = {
      projectId,
      evaluatorId: "evaluator_1",
      monitorId: "monitor_1",
      backfillAfter: null,
      movedAtMs: null,
    };
    await expect(defaults.save(row)).resolves.toBe(true);

    await expect(defaults.save({ ...row, monitorId: "monitor_2" })).resolves.toBe(false);
    await expect(defaults.save({ ...row, monitorId: null })).resolves.toBe(false);
    await expect(defaults.save({ ...row, evaluatorId: "evaluator_2" })).resolves.toBe(false);
    await expect(defaults.save({ ...row, backfillAfter: "1:trace_a" })).resolves.toBe(true);
    await expect(defaults.find({ projectId })).resolves.toEqual({
      ...row,
      backfillAfter: "1:trace_a",
    });

    const finished = {
      ...row,
      backfillAfter: "1765000000000:trace_b",
      movedAtMs: 1_765_000_100_000,
    };
    await expect(defaults.save(finished)).resolves.toBe(true);
    await expect(defaults.save({ ...row, monitorId: null })).resolves.toBe(false);
    await expect(defaults.find({ projectId })).resolves.toEqual(finished);
  });

  /** @scenario "A pass that lost its claim cannot overwrite the move's saved row" */
  it("lands only one of two passes saving different evaluations at once", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const row = {
      projectId,
      evaluatorId: "evaluator_1",
      monitorId: null,
      backfillAfter: null,
      movedAtMs: null,
    };
    await Promise.all([defaults.save(row), defaults.save(row)]);

    const landed = await Promise.all([
      defaults.save({ ...row, monitorId: "monitor_a" }),
      defaults.save({ ...row, monitorId: "monitor_b" }),
    ]);

    expect(landed.filter(Boolean)).toHaveLength(1);
    const saved = await defaults.find({ projectId });
    expect(saved?.monitorId).toBe(landed[0] ? "monitor_a" : "monitor_b");
  });

  /** @scenario "The most the daily clustering spent in a day is read from its cost rows" */
  it("reads the most spent in one UTC day over the window only", async () => {
    const now = Date.UTC(2026, 11, 19, 12);
    const rows = [
      { amount: 0.2, at: now - 2 * DAY },
      { amount: 0.3, at: now - 2 * DAY + 60_000 },
      { amount: 0.4, at: now - 20 * DAY },
      { amount: 0.1, at: now - 80 * DAY },
      { amount: 9, at: now - 120 * DAY },
    ];
    for (const [index, row] of rows.entries()) {
      await connection.client.cost.create({
        data: {
          id: `${namespace}-cost-${index}`,
          projectId,
          costType: "CLUSTERING",
          costName: "Topics Clustering",
          referenceType: "PROJECT",
          referenceId: projectId,
          amount: row.amount,
          currency: "USD",
          createdAt: new Date(row.at),
        },
      });
    }

    await expect(
      clustering.findMaxDailyClusteringSpend({ projectId, sinceMs: now - 90 * DAY }),
    ).resolves.toBeCloseTo(0.5, 10);
  });
});
