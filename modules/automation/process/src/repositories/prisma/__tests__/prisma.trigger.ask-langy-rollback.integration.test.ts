/**
 * @vitest-environment node
 * An ASK_LANGY row as the previous release reads it, against `LANGWATCH_TEST_DATABASE_URL`:
 * its own Prisma enum, mapper, plan schema, match path and follow-up block, frozen in
 * src/__tests__/fixtures/previous-release. Spec: modules/automation/specs/trigger-ask-langy.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { $Enums, type PrismaClient } from "@langwatch/prisma-client/generated";
import { frozenAt } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseFollowUpBlock } from "../../../__tests__/fixtures/previous-release/follow-up-block.ts";
import { printFailStatement } from "../../../__tests__/fixtures/previous-release/follow-up-statement.ts";
import { mapTriggerRow as previousMapTriggerRow } from "../../../__tests__/fixtures/previous-release/prisma.trigger.mapper.ts";
import { triggerMatchPathFor as previousMatchPathFor } from "../../../__tests__/fixtures/previous-release/trigger-match-path.rules.ts";
import { triggerMatchPlanSchema as previousPlanSchema } from "../../../__tests__/fixtures/previous-release/trigger-match-plan.ts";
import { failingResultsPlan } from "../../../__tests__/testing.ts";
import { PrismaTriggerRepository } from "../prisma.trigger.repository.ts";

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

const MONITOR_ID = "monitor_ask_langy";

describe.skipIf(!databaseUrl)("given an ASK_LANGY trigger saved by this release", () => {
  const namespace = `automation-ask-langy-rollback-${randomUUID()}`;
  let organizationId = "";
  let projectId = "";
  let triggerId = "";

  const triggers = () =>
    PrismaTriggerRepository.create(database(), frozenAt(nowInstant()), refusingCipher);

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
    const created = await triggers().create({
      projectId,
      name: "Failing answers: ask Langy",
      action: "ASK_LANGY",
      actionParams: { ownerUserId: "user_1", maxPerDay: 3, stopAfterIgnored: 10 },
      filters: {},
      filterQuery: null,
      query: printFailStatement(MONITOR_ID),
      monitorId: MONITOR_ID,
      matchPlan: failingResultsPlan(MONITOR_ID),
      notificationCadence: "15min_digest",
    });
    triggerId = created.id;
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["trigger", { projectId }],
      ["project", { id: projectId }],
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  const storedRow = async () => {
    const rows = await database().trigger.findMany({ where: { projectId } });
    const row = rows.find((candidate) => candidate.id === triggerId);
    if (!row) throw new Error("the stored row is missing");
    return row;
  };

  describe("when the previous release's Prisma client reads the project's triggers", () => {
    /** @scenario "The stored row reads on the previous schema and matches nothing there" */
    it("reads a known enum action, cannot read the plan, and matches nothing by it", async () => {
      const row = await storedRow();
      expect(Object.values($Enums.TriggerAction)).toContain(row.action);
      expect(row.action).toBe("SEND_EMAIL");
      expect(previousPlanSchema.validate(row.matchPlan)).toBe(false);

      const previous = previousMapTriggerRow(row);
      expect(previous.matchPlan).toBeNull();
      expect(previousMatchPathFor({ trigger: previous, queryFlagOn: true })).toEqual({
        kind: "skip",
      });
    });

    /** @scenario "The previous release's follow-up block leaves the stored row as it is" */
    it("keeps the row undrawn in the previous follow-up block, so no empty email blocks Save", async () => {
      const previous = previousMapTriggerRow(await storedRow());
      const block = parseFollowUpBlock({
        triggers: [previous],
        monitorId: MONITOR_ID,
        email: undefined,
      });
      expect(block.alert.triggerId).toBeUndefined();
      expect(block.alert.on).toBe(false);
      expect(block.undrawn.map((trigger) => trigger.id)).toEqual([triggerId]);
    });

    it("would draw the same row as a ticked email to nobody without the template marker", async () => {
      const previous = previousMapTriggerRow({
        ...(await storedRow()),
        emailSubjectTemplate: null,
      });
      const block = parseFollowUpBlock({
        triggers: [previous],
        monitorId: MONITOR_ID,
        email: undefined,
      });
      expect(block.alert.triggerId).toBe(triggerId);
      expect(block.alert.on).toBe(true);
    });
  });

  describe("when this release reads it back", () => {
    it("answers ASK_LANGY with its plan and no templates", async () => {
      const read = await triggers().findById({ triggerId, projectId });
      expect(read?.action).toBe("ASK_LANGY");
      expect(read?.matchPlan?.requires).toEqual(["ASK_LANGY"]);
      expect(read?.templates.emailSubjectTemplate).toBeNull();
    });

    /** @scenario "A row the previous release rewrote reads as what that release saved" */
    it("reads it as the email the previous release saved once that release rewrote the plan", async () => {
      const row = await storedRow();
      const plan = failingResultsPlan(MONITOR_ID);
      await database().trigger.update({
        where: { id: triggerId, projectId },
        data: { matchPlan: plan },
      });
      const read = await triggers().findById({ triggerId, projectId });
      expect(read?.action).toBe("SEND_EMAIL");
      await database().trigger.update({
        where: { id: triggerId, projectId },
        data: { matchPlan: row.matchPlan ?? undefined },
      });
    });
  });
});
