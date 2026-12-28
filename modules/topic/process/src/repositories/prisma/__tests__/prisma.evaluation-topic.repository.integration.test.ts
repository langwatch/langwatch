/**
 * An online evaluation's topic set against Postgres: stored topics round-trip, a first window
 * replaces the set, later windows add to it, and another evaluation's set stays apart.
 * Spec: modules/topic/specs/topic-window-clustering.feature.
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

import { PrismaEvaluationTopicRepository } from "../prisma.evaluation-topic.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-evaluation-topic-${randomUUID()}`;
const projectId = `${namespace}-project`;

const topic = (name: string) => ({
  name,
  centroid: [0.125, -0.5, 0.75],
  p95Distance: 0.25,
  embeddingsModel: "openai/text-embedding-3-small",
});

describe.skipIf(!databaseUrl)("Prisma evaluation topic store", () => {
  let connection: PrismaConnection;
  let repository: PrismaEvaluationTopicRepository;

  beforeAll(() => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:topic:test:evaluation-topics"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    repository = PrismaEvaluationTopicRepository.create({ database: connection.client });
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.client.evaluationTopic.deleteMany({ where: { projectId } });
    await connection.closeOnce();
  });

  it("replaces an evaluation's topics on a first window and adds to them later", async () => {
    const monitorId = `${namespace}-monitor`;
    await repository.replaceForEvaluation({
      projectId,
      monitorId,
      topics: [topic("Refunds"), topic("Billing")],
    });
    await repository.replaceForEvaluation({
      projectId,
      monitorId,
      topics: [topic("Refund requests"), topic("Invoices")],
    });
    await repository.addForEvaluation({ projectId, monitorId, topics: [topic("Shipping")] });

    const stored = await repository.findForEvaluation({ projectId, monitorId });

    expect(stored.map((row) => row.name).toSorted()).toEqual([
      "Invoices",
      "Refund requests",
      "Shipping",
    ]);
    expect(stored[0]).toMatchObject({
      centroid: [0.125, -0.5, 0.75],
      p95Distance: 0.25,
      embeddingsModel: "openai/text-embedding-3-small",
    });
  });

  it("keeps each evaluation's topics apart", async () => {
    await repository.replaceForEvaluation({
      projectId,
      monitorId: `${namespace}-first`,
      topics: [topic("Refunds")],
    });
    await repository.replaceForEvaluation({
      projectId,
      monitorId: `${namespace}-second`,
      topics: [],
    });

    const first = await repository.findForEvaluation({
      projectId,
      monitorId: `${namespace}-first`,
    });
    const second = await repository.findForEvaluation({
      projectId,
      monitorId: `${namespace}-second`,
    });

    expect(first.map((row) => row.name)).toEqual(["Refunds"]);
    expect(second).toEqual([]);
  });

  /** @scenario "Seeding keeps the topics a first window writes at the same time" */
  it("seeds only an empty set, and never beside a first window written at the same time", async () => {
    const seeded = `${namespace}-seeded`;
    const kept = await repository.seedIfEmpty({
      projectId,
      monitorId: seeded,
      topics: [topic("Billing")],
    });
    const again = await repository.seedIfEmpty({
      projectId,
      monitorId: seeded,
      topics: [topic("Shipping")],
    });
    const raced = await Promise.all(
      Array.from({ length: 5 }, async (_, index) => {
        const monitorId = `${namespace}-race-${index}`;
        await Promise.all([
          repository.seedIfEmpty({ projectId, monitorId, topics: [topic("Legacy")] }),
          repository.replaceForEvaluation({ projectId, monitorId, topics: [topic("Window")] }),
        ]);
        return (await repository.findForEvaluation({ projectId, monitorId })).map(
          (row) => row.name,
        );
      }),
    );

    expect([kept, again]).toEqual([1, 0]);
    expect(
      (await repository.findForEvaluation({ projectId, monitorId: seeded })).map((row) => row.name),
    ).toEqual(["Billing"]);
    for (const names of raced) expect(names).toEqual(["Window"]);
  });
});
