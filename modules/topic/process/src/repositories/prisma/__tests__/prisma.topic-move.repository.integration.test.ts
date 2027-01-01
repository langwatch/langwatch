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

import {
  assigned,
  harness,
  moveObjectId,
  NOW,
} from "../../../services/__tests__/topic-move.fixture.ts";
import type { TopicDefaultEvaluationRepository } from "../../topic-default-evaluation.repository.ts";
import { PrismaTopicClusteringRepository } from "../prisma.topic-clustering.repository.ts";
import { PrismaTopicDefaultEvaluationRepository } from "../prisma.topic-default-evaluation.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-topic-move-${randomUUID()}`;
const organizationId = `${namespace}-org`;
const teamId = `${namespace}-team`;
const projectId = `${namespace}-project`;
const DAY = 24 * 60 * 60 * 1000;
const draft = {
  projectId,
  evaluatorId: "evaluator_1",
  monitorId: null,
  monitorCreated: false,
  backfillAfter: null,
  movedAtMs: null,
};

/** Holds each arriving party until every party still running has arrived, then lets all go. */
function barrier(parties: number) {
  let waiting: (() => void)[] = [];
  let running = parties;
  const release = () => {
    if (waiting.length < running) return;
    const go = waiting;
    waiting = [];
    for (const resolve of go) resolve();
  };
  return {
    arrive: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        release();
      }),
    leave: () => {
      running--;
      release();
    },
  };
}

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

    await expect(defaults.create({ ...draft, monitorId: null })).resolves.toBe(true);
    await expect(defaults.create({ ...draft, monitorId: null })).resolves.toBe(false);
    const read = await defaults.find({ projectId });
    await defaults.save({
      ...read!,
      monitorId: "monitor_1",
      backfillAfter: "1765000000000:trace_b",
      movedAtMs: 1_765_000_100_000,
    });

    await expect(defaults.find({ projectId })).resolves.toEqual({
      ...draft,
      monitorId: "monitor_1",
      backfillAfter: "1765000000000:trace_b",
      movedAtMs: 1_765_000_100_000,
      version: 1,
    });
    await expect(
      connection.client.topicDefaultEvaluation.count({ where: { projectId } }),
    ).resolves.toBe(1);
  });

  /** @scenario "Every write to the move's row lands only on the version its pass last read" */
  it("lands a write only on the version it read, and one of two writes on the same version", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    await defaults.create(draft);
    const read = (await defaults.find({ projectId }))!;

    const landed = await Promise.all([
      defaults.save({ ...read, backfillAfter: "1..2|" }),
      defaults.save({ ...read, backfillAfter: "3..4|" }),
    ]);

    expect(landed.filter((result) => result.saved)).toHaveLength(1);
    const saved = await defaults.find({ projectId });
    expect(saved).toMatchObject({
      version: 1,
      backfillAfter: landed[0]!.saved ? "1..2|" : "3..4|",
    });
    await expect(defaults.save({ ...read, movedAtMs: 1 })).resolves.toEqual({ saved: false });
    await expect(defaults.find({ projectId })).resolves.toEqual(saved);
  });

  /** @scenario "Two passes moving one project at once leave one schedule, one window and the full history" */
  it("ends two passes interleaved at every save with one schedule, one window and all results", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const gate = barrier(2);
    const interleaved: TopicDefaultEvaluationRepository = {
      find: (input) => defaults.find(input),
      create: async (row) => (await gate.arrive(), defaults.create(row)),
      save: async (row) => (await gate.arrive(), defaults.save(row)),
      findProjectIdsPage: (input) => defaults.findProjectIdsPage(input),
    };
    let tick = NOW;
    const traces = Array.from({ length: 5 }, (_, index) =>
      assigned(`trace_${index}`, "topic_billing", index + 1),
    );
    const h = harness({
      project: projectId,
      defaults: interleaved,
      pageSize: 2,
      traces,
      clock: () => (tick += 1000),
    });

    await Promise.all([h.move().finally(gate.leave), h.move().finally(gate.leave)]);

    expect(h.monitors).toHaveLength(1);
    expect(h.liveMonitorIds).toHaveLength(1);
    const [live] = h.liveMonitorIds;
    const saved = await defaults.find({ projectId });
    expect(saved).toMatchObject({ monitorId: live });
    expect(saved?.movedAtMs).not.toBeNull();
    const windows = new Set(
      h.pageReads.map((read) => `${read.occurredSinceMs}..${read.occurredBeforeMs}`),
    );
    expect(windows.size).toBe(1);
    expect(new Set(h.reported.map((result) => result.evaluatorId))).toEqual(new Set([live]));
    expect(new Set(h.reported.map((result) => result.traceId))).toEqual(
      new Set(traces.map((trace) => trace.traceId)),
    );
  });

  /** @scenario "Two passes moving one project at once leave one schedule, one window and the full history" */
  it("deletes nothing when a paused creator resumes after an adopt, a finish and an edit", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const h = harness({
      project: projectId,
      defaults,
      traces: [assigned("trace_a", "topic_billing", 1)],
    });
    const moved = moveObjectId("monitor", projectId);
    let adopted: Awaited<ReturnType<typeof h.move>> | undefined;
    h.state.afterMonitorCreate = async () => {
      adopted = await h.move();
      h.updateMonitor(moved, { checkType: "custom/edited" });
    };

    const resumed = await h.move();

    expect(adopted).toMatchObject({ status: "finalized", report: { monitorId: moved } });
    expect(resumed).toMatchObject({ status: "migrated", report: { reason: "move_taken_over" } });
    expect(h.liveMonitorIds).toEqual([moved]);
    expect(h.monitors).toMatchObject([{ checkType: "custom/edited" }]);
    await expect(defaults.find({ projectId })).resolves.toMatchObject({
      monitorId: moved,
      monitorCreated: true,
    });
    await expect(h.move()).resolves.toMatchObject({ report: { alreadyMoved: true } });
    expect(h.liveMonitorIds).toEqual([moved]);
  });

  /** @scenario "The clean-up walks the projects the move wrote a row for" */
  it("pages the projects that have a row, ascending, and no other", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const ids = [1, 2, 3].map((index) => `${namespace}-row-${index}`);
    for (const id of ids) await defaults.create({ ...draft, projectId: id });
    try {
      const first = await defaults.findProjectIdsPage({ afterId: namespace, take: 2 });
      const second = await defaults.findProjectIdsPage({ afterId: first.at(-1)!, take: 2 });
      const fromStart = await defaults.findProjectIdsPage({ afterId: null, take: 1 });

      expect(first).toEqual(ids.slice(0, 2));
      expect(second[0]).toBe(ids[2]);
      expect(second).not.toContain(projectId);
      expect(fromStart).toHaveLength(1);
    } finally {
      await connection.client.topicDefaultEvaluation.deleteMany({
        where: { projectId: { in: ids } },
      });
    }
  });

  /** @scenario "A removed evaluation and the one that takes its place are kept on the project's one row" */
  it("keeps the removal and the new evaluation on the project's row", async () => {
    await connection.client.topicDefaultEvaluation.deleteMany({ where: { projectId } });
    const traces: ReturnType<typeof assigned>[] = [assigned("trace_a", "topic_billing", 1)];
    const h = harness({ project: projectId, defaults, traces });
    await h.pass();
    const first = (await defaults.find({ projectId }))!;
    traces.length = 0;

    await expect(h.cleanUp()).resolves.toMatchObject({ status: "migrated" });
    expect(h.liveMonitorIds).toEqual([]);
    await expect(defaults.find({ projectId })).resolves.toMatchObject({
      monitorCreated: false,
      backfillAfter: "removed",
    });

    traces.push(assigned("trace_b", "topic_billing", 1));
    await h.cleanUp();
    await expect(h.cleanUp()).resolves.toMatchObject({ status: "finalized" });
    const second = (await defaults.find({ projectId }))!;
    expect(second.monitorId).toBe(h.liveMonitorIds[0]);
    expect(second.monitorId).not.toBe(first.monitorId);
    expect(second.evaluatorId).not.toBe(first.evaluatorId);
    expect(second.movedAtMs).not.toBeNull();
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
