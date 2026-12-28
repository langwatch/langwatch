/**
 * @vitest-environment node
 * A value alert's incidents on TriggerSent against Postgres (`LANGWATCH_TEST_DATABASE_URL`).
 * Spec: modules/automation/specs/trigger-query-value-alerts.feature.
 */
import { randomUUID } from "node:crypto";

import { TRIGGER_MATCH_PLAN_VERSION, type TriggerMatchPlan } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { frozenAt } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";
import { PrismaValueAlertIncidentRepository } from "../prisma.value-alert-incident.repository.ts";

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

const refusingCipher = {
  encrypt: () => {
    throw new Error("unused");
  },
  decrypt: () => {
    throw new Error("unused");
  },
};

const QUERY =
  "SELECT Model, avg(Score) AS value FROM evaluations WHERE EvaluatorId = 'monitor_1' " +
  "AND ScheduledAt >= {dashboard_context_period_start:DateTime64(3)} GROUP BY Model";

const PLAN: TriggerMatchPlan = {
  version: TRIGGER_MATCH_PLAN_VERSION,
  subject: "evaluations",
  shape: "value",
  conditions: [],
  traceFilter: null,
  evaluationRow: [],
  needsClickHouse: false,
  usesPeriod: true,
  value: { groupBy: ["Model"], counts: false },
};

describe.skipIf(!databaseUrl)("given a value alert's incidents on the fire ledger", () => {
  const namespace = `automation-value-alert-${randomUUID()}`;
  let organizationId = "";
  let projectId = "";
  let triggerId = "";

  const incidents = () => PrismaValueAlertIncidentRepository.create(database());

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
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
    const trigger = await PrismaTriggerRepository.create(
      database(),
      frozenAt(nowInstant()),
      refusingCipher,
    ).create({
      projectId,
      name: "Score by model",
      action: "SEND_EMAIL",
      actionParams: {
        members: ["ada@example.com"],
        operator: "lt",
        threshold: 0.5,
        timePeriod: 60,
      },
      filters: {},
      filterQuery: null,
      query: QUERY,
      matchPlan: PLAN,
      triggerKind: "ALERT",
    });
    triggerId = trigger.id;
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["triggerSent", { projectId }],
      ["trigger", { projectId }],
      ["project", { id: projectId }],
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  describe("when a group's incident is claimed twice, resolved and claimed again", () => {
    /** @scenario "A group's incident is claimed once, read back open and resolved in Postgres" */
    it("holds one open incident per group, lists its resolution and allows a new claim", async () => {
      const gpt = JSON.stringify([["Model", "gpt-5"]]);
      const claude = JSON.stringify([["Model", "claude"]]);

      const first = await incidents().claimOpen({ projectId, triggerId, groupKey: gpt });
      const again = await incidents().claimOpen({ projectId, triggerId, groupKey: gpt });
      const other = await incidents().claimOpen({ projectId, triggerId, groupKey: claude });
      const ungrouped = await incidents().claimOpen({ projectId, triggerId, groupKey: "" });

      expect(first).not.toBe("already-claimed");
      expect(again).toBe("already-claimed");
      expect(other).not.toBe("already-claimed");
      expect(ungrouped).not.toBe("already-claimed");
      const open = await incidents().findOpen({ projectId, triggerId });
      expect(open.map((row) => row.groupKey).toSorted()).toEqual(["", claude, gpt].toSorted());
      expect(await incidents().findProjectsWithValueAlerts()).toContain(projectId);

      if (first === "already-claimed") throw new Error("the first claim was refused");
      const resolvedAt = nowInstant();
      await incidents().markResolved({ id: first.id, projectId, now: resolvedAt });

      const since = resolvedAt.subtract({ minutes: 1 });
      const resolved = await incidents().findResolvedSince({ projectId, triggerId, since });
      expect(resolved).toEqual([{ groupKey: gpt, resolvedAt: expect.anything() }]);
      expect(resolved[0]?.resolvedAt.epochMilliseconds).toBe(resolvedAt.epochMilliseconds);
      expect(await incidents().findLastResolvedId({ projectId, triggerId, groupKey: gpt })).toBe(
        first.id,
      );
      expect(
        await incidents().findLastResolvedId({ projectId, triggerId, groupKey: claude }),
      ).toBeNull();
      const reopened = await incidents().claimOpen({ projectId, triggerId, groupKey: gpt });
      expect(reopened).not.toBe("already-claimed");
      expect(PrismaValueAlertIncidentRepository.incidentKey({ triggerId, groupKey: "" })).toBe(
        `graph-alert:${triggerId}`,
      );
    });
  });

  describe("when a claim's send stays pending past its lease", () => {
    /** @scenario "A check whose claim was taken over never frees or marks its successor's claim" */
    it("lets one later check take the stale claim over, and none once it is sent", async () => {
      const groupKey = JSON.stringify([["Model", "pending"]]);
      const claimedAt = nowInstant().subtract({ minutes: 10 });
      const claim = await incidents().claimOpen({
        projectId,
        triggerId,
        groupKey,
        sendPendingAt: claimedAt,
      });
      if (claim === "already-claimed") throw new Error("the claim was refused");
      const reclaim = (staleBefore: typeof claimedAt) =>
        incidents().reclaimStale({
          projectId,
          triggerId,
          groupKey,
          staleBefore,
          now: nowInstant(),
        });

      expect(await reclaim(claimedAt.subtract({ minutes: 1 }))).toBe("pending");
      const taken = await reclaim(claimedAt.add({ minutes: 1 }));
      expect(taken).toMatchObject({ id: claim.id, groupKey });
      if (typeof taken === "string" || taken.sendPendingAt === null) {
        throw new Error("the stale claim was not taken over");
      }
      expect(await reclaim(claimedAt.add({ minutes: 1 }))).toBe("pending");

      // The first sender's late release no longer reaches the claim it lost.
      await incidents().deleteOpenClaim({ id: claim.id, projectId, claimedAt });
      await incidents().markSent({ id: claim.id, projectId, claimedAt });
      expect(await reclaim(claimedAt.add({ minutes: 1 }))).toBe("pending");

      await incidents().markSent({ id: claim.id, projectId, claimedAt: taken.sendPendingAt });
      expect(await reclaim(nowInstant().add({ minutes: 1 }))).toBe("sent");
      const open = await incidents().findOpen({ projectId, triggerId });
      expect(open.find((row) => row.id === claim.id)?.sendPendingAt).toBeNull();
    });
  });
});
