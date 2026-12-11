/**
 * @vitest-environment node
 * The staff census over TriggerSent against Postgres (`LANGWATCH_TEST_DATABASE_URL`). The table is
 * shared with every other suite, so the platform-wide counts are asserted as what this suite added.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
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
import type { TriggerSentRetentionCount } from "../../trigger-sent-census.repository.ts";
import { PrismaTriggerSentCensusRepository } from "../prisma.trigger-sent-census.repository.ts";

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
const HOUR_MS = 60 * 60 * 1000;
const now = nowInstant().epochMilliseconds;
const daysAgo = (days: number) => new Date(now - days * DAY_MS);
const instant = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms);

describe.skipIf(!databaseUrl)(
  "given TriggerSent rows of an evaluation alert and a trace alert",
  () => {
    const namespace = `automation-trigger-sent-census-${randomUUID()}`;
    const rowId = (name: string) => `${namespace}-${name}`;
    const repository = () => PrismaTriggerSentCensusRepository.create(database());
    const before = instant(now - TRIGGER_SENT_RETENTION_MS);
    let organizationId = "";
    let projectId = "";
    let baseline: TriggerSentRetentionCount;

    const seed = async (
      name: string,
      row: { trigger: string; traceId: string | null; createdAt: Date; openIncidentKey?: string },
    ) => {
      await database().$executeRaw`
      INSERT INTO "TriggerSent" ("id", "triggerId", "traceId", "customGraphId", "projectId",
        "resolvedAt", "openIncidentKey", "createdAt", "updatedAt")
      VALUES (${rowId(name)}, ${rowId(row.trigger)}, ${row.traceId}, NULL, ${projectId}, NULL,
        ${row.openIncidentKey ?? null}, ${row.createdAt}, ${row.createdAt})
    `;
    };

    /** Seeds a graph incident of the one custom graph; a resolved one carries its resolvedAt. */
    const seedGraphIncident = async (
      name: string,
      row: { createdAt: Date; resolvedAt: Date | null },
    ) => {
      await database().$executeRaw`
      INSERT INTO "TriggerSent" ("id", "triggerId", "traceId", "customGraphId", "projectId",
        "resolvedAt", "openIncidentKey", "createdAt", "updatedAt")
      VALUES (${rowId(name)}, ${rowId("graph-trigger")}, NULL, ${rowId("graph")}, ${projectId},
        ${row.resolvedAt}, NULL, ${row.createdAt}, ${row.createdAt})
    `;
    };

    const trigger = async (name: string, filters: Record<string, unknown>) =>
      database().trigger.create({
        data: {
          id: rowId(name),
          projectId,
          name: `${namespace}-${name}`,
          action: "SEND_EMAIL",
          actionParams: {},
          filters: filters as object,
          lastRunAt: 0,
        },
        select: { id: true },
      });

    beforeAll(async () => {
      baseline = await repository().countRetention({ before });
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
      await trigger("evaluation", { "evaluations.passed": ["false"] });
      await trigger("trace", { "metadata.user_id": ["u1"] });
      await database().customGraph.create({
        data: { id: rowId("graph"), projectId, name: namespace, graph: {}, filters: {} },
        select: { id: true },
      });
      await database().trigger.create({
        data: {
          id: rowId("graph-trigger"),
          projectId,
          name: `${namespace}-graph`,
          action: "SEND_EMAIL",
          actionParams: {},
          filters: {},
          lastRunAt: 0,
          customGraphId: rowId("graph"),
        },
        select: { id: true },
      });
      await seed("evaluation-new", {
        trigger: "evaluation",
        traceId: "trace-new",
        createdAt: new Date(now - HOUR_MS),
      });
      await seed("evaluation-older", {
        trigger: "evaluation",
        traceId: "trace-older",
        createdAt: new Date(now - 2 * HOUR_MS),
      });
      await seed("evaluation-expired", {
        trigger: "evaluation",
        traceId: "trace-expired",
        createdAt: daysAgo(120),
      });
      await seed("trace-new", {
        trigger: "trace",
        traceId: "trace-x",
        createdAt: new Date(now - HOUR_MS),
      });
      await seed("report-expired-open", {
        trigger: "trace",
        traceId: null,
        createdAt: daysAgo(200),
        openIncidentKey: `graph-alert:${rowId("open")}`,
      });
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

    /** @scenario "automation.trigger_sent_retention counts rows past ninety days by the prune's own rule" */
    it("adds every seeded row, both expired ones, and only the prunable expired one", async () => {
      const count = await repository().countRetention({ before });

      expect(count.rows - baseline.rows).toBe(5);
      expect(count.expiredRows - baseline.expiredRows).toBe(2);
      expect(count.prunableRows - baseline.prunableRows).toBe(1);
      expect(count.oldestCreatedAt?.epochMilliseconds).toBeLessThanOrEqual(daysAgo(200).getTime());
    });

    /** @scenario "automation.trigger_sent_retention counts rows past ninety days by the prune's own rule" */
    it("counts one more prunable graph incident: the older resolved one, not the newest or the open one", async () => {
      const countBefore = await repository().countRetention({
        before: instant(now - TRIGGER_SENT_RETENTION_MS),
      });
      await seedGraphIncident("graph-older-resolved", {
        createdAt: daysAgo(120),
        resolvedAt: daysAgo(119),
      });
      await seedGraphIncident("graph-newest-resolved", {
        createdAt: daysAgo(100),
        resolvedAt: daysAgo(99),
      });
      await seedGraphIncident("graph-unresolved", { createdAt: daysAgo(110), resolvedAt: null });
      const countAfter = await repository().countRetention({
        before: instant(now - TRIGGER_SENT_RETENTION_MS),
      });

      expect(countAfter.rows - countBefore.rows).toBe(3);
      expect(countAfter.prunableRows - countBefore.prunableRows).toBe(1);
    });

    /** @scenario "automation.alert_fire_lag reads the sent alerts of triggers that read evaluations" */
    it("names each trigger that fired on a trace in the range with its filters", async () => {
      const fired = await repository().findTraceFiredTriggers({
        since: instant(now - DAY_MS),
        until: instant(now),
      });

      expect(fired.filter((row) => row.projectId === projectId)).toEqual([
        {
          projectId,
          triggerId: rowId("evaluation"),
          filters: { "evaluations.passed": ["false"] },
          filterQuery: null,
        },
        {
          projectId,
          triggerId: rowId("trace"),
          filters: { "metadata.user_id": ["u1"] },
          filterQuery: null,
        },
      ]);
    });

    /** @scenario "automation.alert_fire_lag reads the sent alerts of triggers that read evaluations" */
    it("answers the named trigger's trace fires in the range, newest first, up to the limit", async () => {
      const fires = await repository().findTraceFires({
        triggerIds: [rowId("evaluation")],
        since: instant(now - DAY_MS),
        until: instant(now),
        limit: 1,
      });

      expect(fires).toEqual([
        {
          projectId,
          triggerId: rowId("evaluation"),
          traceId: "trace-new",
          firedAt: now - HOUR_MS,
        },
      ]);
    });
  },
);
