/**
 * @vitest-environment node
 * The TriggerSent retention prune against Postgres (`LANGWATCH_TEST_DATABASE_URL`).
 * Spec: modules/automation/specs/trigger-sent-retention.feature.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant, Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TRIGGER_SENT_RETENTION_MS } from "../../../eventing/trigger-sent-retention.process.ts";
import { PrismaTriggerSentRetentionRepository } from "../prisma.trigger-sent-retention.repository.ts";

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

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(nowInstant().epochMilliseconds - days * DAY_MS);

describe.skipIf(!databaseUrl)("given TriggerSent rows of every age and state", () => {
  const namespace = `automation-trigger-sent-retention-${randomUUID()}`;
  const rowId = (name: string) => `${namespace}-${name}`;
  let organizationId = "";
  let projectId = "";
  let triggerId = "";
  let customGraphId = "";

  const seed = async (
    name: string,
    row: {
      traceId: string | null;
      createdAt: Date;
      resolvedAt: Date | null;
      openIncidentKey: string | null;
      trigger?: string;
      graph?: string | null;
      groupKey?: string;
    },
  ) => {
    const graph = row.graph === undefined ? customGraphId : row.graph;
    await database().$executeRaw`
      INSERT INTO "TriggerSent" ("id", "triggerId", "traceId", "customGraphId", "projectId",
        "resolvedAt", "openIncidentKey", "groupKey", "createdAt", "updatedAt")
      VALUES (${rowId(name)}, ${row.trigger ?? triggerId}, ${row.traceId},
        ${row.traceId === null ? graph : null}, ${projectId}, ${row.resolvedAt},
        ${row.openIncidentKey}, ${row.groupKey ?? null}, ${row.createdAt}, ${row.createdAt})
    `;
  };

  const remaining = async (): Promise<string[]> => {
    const rows = await database().triggerSent.findMany({
      where: { projectId },
      select: { id: true },
    });
    return rows.map(({ id }) => id.slice(namespace.length + 1)).toSorted();
  };

  /** Runs batches until a short one, as the daily prune does, over a shared test database. */
  const prune = async () => {
    const repository = PrismaTriggerSentRetentionRepository.create(database());
    const before = Temporal.Instant.fromEpochMilliseconds(
      nowInstant().epochMilliseconds - TRIGGER_SENT_RETENTION_MS,
    );
    while ((await repository.deleteExpiredBatch({ before, limit: 5_000 })) === 5_000) {
      // keep going until a short batch
    }
  };

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId },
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
    const graph = await database().customGraph.create({
      data: { id: rowId("graph"), projectId, name: namespace, graph: {}, filters: {} },
      select: { id: true },
    });
    customGraphId = graph.id;
    const trigger = await database().trigger.create({
      data: {
        id: rowId("trigger"),
        projectId,
        name: namespace,
        action: "SEND_EMAIL",
        actionParams: {},
        filters: {},
        lastRunAt: 0,
        customGraphId,
      },
      select: { id: true },
    });
    triggerId = trigger.id;
    await database().customGraph.create({
      data: { id: rowId("quiet-graph"), projectId, name: namespace, graph: {}, filters: {} },
      select: { id: true },
    });
    await database().trigger.create({
      data: {
        id: rowId("quiet-trigger"),
        projectId,
        name: `${namespace}-quiet`,
        action: "SEND_EMAIL",
        actionParams: {},
        filters: {},
        lastRunAt: 0,
        customGraphId: rowId("quiet-graph"),
      },
      select: { id: true },
    });
    await database().customGraph.create({
      data: { id: rowId("claimed-graph"), projectId, name: namespace, graph: {}, filters: {} },
      select: { id: true },
    });
    await database().trigger.create({
      data: {
        id: rowId("claimed-trigger"),
        projectId,
        name: `${namespace}-claimed`,
        action: "SEND_EMAIL",
        actionParams: {},
        filters: {},
        lastRunAt: 0,
        customGraphId: rowId("claimed-graph"),
      },
      select: { id: true },
    });
    await seed("claimed-resolved", {
      traceId: null,
      createdAt: daysAgo(120),
      resolvedAt: daysAgo(110),
      openIncidentKey: null,
      trigger: rowId("claimed-trigger"),
      graph: rowId("claimed-graph"),
    });
    await seed("claimed-open", {
      traceId: null,
      createdAt: daysAgo(5),
      resolvedAt: null,
      openIncidentKey: `graph-alert:${rowId("claimed-trigger")}`,
      trigger: rowId("claimed-trigger"),
      graph: rowId("claimed-graph"),
    });
    for (const [name, created, resolved] of [
      ["quiet-oldest", 150, 140],
      ["quiet-older", 130, 125],
      ["quiet-latest", 110, 100],
    ] as const) {
      await seed(name, {
        traceId: null,
        createdAt: daysAgo(created),
        resolvedAt: daysAgo(resolved),
        openIncidentKey: null,
        trigger: rowId("quiet-trigger"),
        graph: rowId("quiet-graph"),
      });
    }

    await database().trigger.create({
      data: {
        id: rowId("value-trigger"),
        projectId,
        name: `${namespace}-value`,
        action: "SEND_EMAIL",
        actionParams: {},
        filters: {},
        lastRunAt: 0,
      },
      select: { id: true },
    });
    for (const [name, groupKey, created, resolved] of [
      ["value-gpt-older", "gpt-5", 130, 125],
      ["value-gpt-latest", "gpt-5", 110, 100],
      ["value-claude-latest", "claude", 140, 120],
    ] as const) {
      await seed(name, {
        traceId: null,
        graph: null,
        groupKey,
        createdAt: daysAgo(created),
        resolvedAt: daysAgo(resolved),
        openIncidentKey: null,
        trigger: rowId("value-trigger"),
      });
    }

    await seed("trace-old", {
      traceId: "trace-old",
      createdAt: daysAgo(100),
      resolvedAt: null,
      openIncidentKey: null,
    });
    await seed("trace-recent", {
      traceId: "trace-recent",
      createdAt: daysAgo(10),
      resolvedAt: null,
      openIncidentKey: null,
    });
    await seed("graph-open", {
      traceId: null,
      createdAt: daysAgo(100),
      resolvedAt: null,
      openIncidentKey: `graph-alert:${rowId("open")}`,
    });
    await seed("report-old", {
      traceId: null,
      graph: null,
      createdAt: daysAgo(100),
      resolvedAt: null,
      openIncidentKey: null,
    });
    await seed("report-recent", {
      traceId: null,
      graph: null,
      createdAt: daysAgo(10),
      resolvedAt: null,
      openIncidentKey: null,
    });
    await seed("graphless-claim", {
      traceId: null,
      graph: null,
      createdAt: daysAgo(200),
      resolvedAt: null,
      openIncidentKey: `graph-alert:${rowId("graphless")}`,
    });
    await seed("graph-legacy-open", {
      traceId: null,
      createdAt: daysAgo(200),
      resolvedAt: null,
      openIncidentKey: null,
    });
    await seed("graph-resolved-old", {
      traceId: null,
      createdAt: daysAgo(120),
      resolvedAt: daysAgo(95),
      openIncidentKey: null,
    });
    await seed("graph-resolved-recently", {
      traceId: null,
      createdAt: daysAgo(100),
      resolvedAt: daysAgo(10),
      openIncidentKey: null,
    });

    await prune();
  });

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [
        ["triggerSent", { projectId }],
        ["trigger", { projectId }],
        ["customGraph", { projectId }],
        ["project", { id: projectId }],
        ["team", { organizationId }],
        ["organization", { id: organizationId }],
      ]);
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  });

  /** @scenario "A trace fire older than ninety days is pruned and a younger one is kept" */
  it("deletes the trace fire past retention and keeps the recent one", async () => {
    const left = await remaining();

    expect(left).not.toContain("trace-old");
    expect(left).toContain("trace-recent");
  });

  /** @scenario "An open graph-alert incident is kept however old it is" */
  it("keeps an open incident and a legacy unresolved graph row", async () => {
    const left = await remaining();

    expect(left).toContain("graph-open");
    expect(left).toContain("graph-legacy-open");
    expect(left).toContain("graphless-claim");
  });

  /** @scenario "A report fire older than ninety days is pruned and a younger one is kept" */
  it("deletes the report fire past retention and keeps the recent one", async () => {
    const left = await remaining();

    expect(left).not.toContain("report-old");
    expect(left).toContain("report-recent");
  });

  /** @scenario "A resolved graph-alert incident goes once its resolution is past retention" */
  it("deletes the incident resolved past retention and keeps the recently resolved one", async () => {
    const left = await remaining();

    expect(left).not.toContain("graph-resolved-old");
    expect(left).toContain("graph-resolved-recently");
  });

  /** @scenario "A resolved incident stays while the only newer row is an open claim" */
  it("keeps the old resolved incident when the only newer row is an open claim", async () => {
    const left = await remaining();

    expect(left).toContain("claimed-resolved");
    expect(left).toContain("claimed-open");
  });

  /** @scenario "A trigger whose incidents are all past retention keeps its latest one" */
  it("keeps the latest incident of a trigger whose incidents all resolved long ago", async () => {
    const left = await remaining();

    expect(left).toContain("quiet-latest");
    expect(left).not.toContain("quiet-older");
    expect(left).not.toContain("quiet-oldest");
  });

  /** @scenario "A value alert keeps the latest resolved incident of each group" */
  it("keeps the latest resolved incident of each value group and prunes the older ones", async () => {
    const left = await remaining();

    expect(left).toContain("value-gpt-latest");
    expect(left).toContain("value-claude-latest");
    expect(left).not.toContain("value-gpt-older");
  });
});
