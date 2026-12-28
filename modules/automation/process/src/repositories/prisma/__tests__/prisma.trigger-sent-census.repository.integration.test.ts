/**
 * @vitest-environment node
 * The staff census over TriggerSent against Postgres (`LANGWATCH_TEST_DATABASE_URL`). The table is
 * shared with suites running beside this one, so each count is read in one rolled-back snapshot.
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
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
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

type Writer = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;

class RolledBack extends Error {}

/** Runs `work` in one REPEATABLE READ snapshot and rolls it back: other suites' rows never show. */
async function inSnapshot(work: (tx: Writer) => Promise<void>): Promise<void> {
  try {
    await database().$transaction(
      async (tx) => {
        await work(tx);
        throw new RolledBack();
      },
      { isolationLevel: "RepeatableRead" },
    );
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
}

describe.skipIf(!databaseUrl)(
  "given TriggerSent rows of an evaluation alert and a trace alert",
  () => {
    const namespace = `automation-trigger-sent-census-${randomUUID()}`;
    const rowId = (name: string) => `${namespace}-${name}`;
    const repository = () => PrismaTriggerSentCensusRepository.create(database());
    const before = instant(now - TRIGGER_SENT_RETENTION_MS);
    let organizationId = "";
    let projectId = "";

    const seed = async (
      name: string,
      row: { trigger: string; traceId: string | null; createdAt: Date; openIncidentKey?: string },
      writer: Writer = database(),
    ) => {
      await writer.$executeRaw`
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
      writer: Writer,
    ) => {
      await writer.$executeRaw`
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
      let added: TriggerSentRetentionCount | undefined;
      await inSnapshot(async (tx) => {
        const census = PrismaTriggerSentCensusRepository.create(tx);
        const baseline = await census.countRetention({ before });
        const rows = [
          { name: "new", trigger: "evaluation", createdAt: new Date(now - HOUR_MS) },
          { name: "older", trigger: "evaluation", createdAt: new Date(now - 2 * HOUR_MS) },
          { name: "expired", trigger: "evaluation", createdAt: daysAgo(120) },
          { name: "trace", trigger: "trace", createdAt: new Date(now - HOUR_MS) },
        ];
        for (const row of rows) {
          await seed(`counted-${row.name}`, { ...row, traceId: `counted-${row.name}` }, tx);
        }
        await seed(
          "counted-report-open",
          {
            trigger: "trace",
            traceId: null,
            createdAt: daysAgo(200),
            openIncidentKey: `graph-alert:${rowId("counted-open")}`,
          },
          tx,
        );
        const count = await census.countRetention({ before });
        added = {
          rows: count.rows - baseline.rows,
          expiredRows: count.expiredRows - baseline.expiredRows,
          prunableRows: count.prunableRows - baseline.prunableRows,
          oldestCreatedAt: count.oldestCreatedAt,
        };
      });

      expect(added).toMatchObject({ rows: 5, expiredRows: 2, prunableRows: 1 });
      expect(added?.oldestCreatedAt?.epochMilliseconds).toBeLessThanOrEqual(daysAgo(200).getTime());
    });

    /** @scenario "automation.trigger_sent_retention counts rows past ninety days by the prune's own rule" */
    it("counts one more prunable graph incident: the older resolved one, not the newest or the open one", async () => {
      const added = { rows: 0, prunableRows: 0 };
      await inSnapshot(async (tx) => {
        const census = PrismaTriggerSentCensusRepository.create(tx);
        const countBefore = await census.countRetention({ before });
        await seedGraphIncident(
          "graph-older-resolved",
          { createdAt: daysAgo(120), resolvedAt: daysAgo(119) },
          tx,
        );
        await seedGraphIncident(
          "graph-newest-resolved",
          { createdAt: daysAgo(100), resolvedAt: daysAgo(99) },
          tx,
        );
        await seedGraphIncident(
          "graph-unresolved",
          { createdAt: daysAgo(110), resolvedAt: null },
          tx,
        );
        const countAfter = await census.countRetention({ before });
        added.rows = countAfter.rows - countBefore.rows;
        added.prunableRows = countAfter.prunableRows - countBefore.prunableRows;
      });

      expect(added).toEqual({ rows: 3, prunableRows: 1 });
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
