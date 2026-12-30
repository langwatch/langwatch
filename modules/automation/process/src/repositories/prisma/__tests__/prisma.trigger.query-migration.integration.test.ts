/**
 * @vitest-environment node
 * The trigger query migration's page and guarded write against Postgres
 * (`LANGWATCH_TEST_DATABASE_URL`). Spec: modules/automation/specs/trigger-query-migration.feature.
 */
import { randomUUID } from "node:crypto";

import {
  triggerConditionSource,
  type Trigger,
  type TriggerQueryMigration,
} from "@langwatch/automation-contract";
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

import { tracesRowsPlan } from "../../../__tests__/testing.ts";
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

const STATEMENT = "SELECT TraceId FROM traces WHERE TotalCost > 0.5";

const adopted = (filterQuery: string): TriggerQueryMigration => ({
  version: 1,
  status: "adopted",
  reason: null,
  field: null,
  checkedAt: 1_766_016_000_000,
  source: triggerConditionSource({ filterQuery, filters: {} }),
});

describe.skipIf(!databaseUrl)("given automations waiting for the trigger query migration", () => {
  const namespace = `automation-query-migration-${randomUUID()}`;
  let organizationId = "";
  const projectIds: string[] = [];

  const triggers = () =>
    PrismaTriggerRepository.create(database(), frozenAt(nowInstant()), refusingCipher);

  const createProject = async (suffix: string, teamId: string) => {
    const slug = `${namespace}-${suffix}`;
    const project = await database().project.create({
      data: {
        name: slug,
        slug,
        apiKey: slug,
        teamId,
        language: "typescript",
        framework: "other",
      },
      select: { id: true },
    });
    projectIds.push(project.id);
    return project.id;
  };

  const automation = (projectId: string, columns: Record<string, unknown> = {}) =>
    triggers().create({
      projectId,
      name: "Costly traces",
      action: "SEND_EMAIL",
      actionParams: { members: ["ada@example.com"] },
      filters: {},
      filterQuery: "cost:>0.5",
      ...columns,
    });

  /** Every page the repository yields, kept to this suite's projects (the database is shared). */
  const pagedIds = async () => {
    const ids: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await triggers().findQueryMigrationPage({ after, limit: 500 });
      ids.push(...page.filter((row) => projectIds.includes(row.projectId)).map((row) => row.id));
      if (page.length < 500) return ids;
      after = page.at(-1)?.id;
    }
  };

  let live: Trigger[] = [];
  let excluded: Trigger[] = [];

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
    });
    const first = await createProject("a", team.id);
    const second = await createProject("b", team.id);
    live = [await automation(first), await automation(second, { filterQuery: "cost:>1" })];
    const deleted = await automation(first);
    await triggers().update({ id: deleted.id, projectId: first, deleted: true });
    excluded = [
      deleted,
      await automation(first, { triggerKind: "REPORT" }),
      await automation(first, { filterQuery: null, query: STATEMENT }),
    ];
  });

  afterAll(async () => {
    for (const projectId of projectIds) {
      await cleanupTestRows(database(), [
        ["trigger", { projectId }],
        ["project", { id: projectId }],
      ]);
    }
    await cleanupTestRows(database(), [
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  /** @scenario "The Postgres repository pages undecided automations and writes a decision only while it holds" */
  it("pages live automations by id and lands a decision only while the condition holds", async () => {
    const ids = await pagedIds();
    expect(ids.toSorted()).toEqual(live.map((row) => row.id).toSorted());
    expect(ids).not.toEqual(expect.arrayContaining(excluded.map((row) => row.id)));

    const [target] = live;
    const before = await triggers().findById({
      triggerId: target!.id,
      projectId: target!.projectId,
    });
    const write = {
      query: STATEMENT,
      matchPlan: tracesRowsPlan("cost:>0.5"),
      queryMigration: adopted("cost:>0.5"),
    };
    const landed = await triggers().recordQueryMigration({
      triggerId: target!.id,
      projectId: target!.projectId,
      expected: { filterQuery: "cost:>0.5", filters: {}, query: null },
      write,
    });
    const after = await triggers().findById({
      triggerId: target!.id,
      projectId: target!.projectId,
    });

    expect(landed).toBe(true);
    expect(after).toMatchObject({ ...write, filterQuery: "cost:>0.5" });
    expect(after?.updatedAt).toEqual(before?.updatedAt);
    expect(await pagedIds()).toContain(target!.id);

    const [, other] = live;
    const stale = await triggers().recordQueryMigration({
      triggerId: other!.id,
      projectId: other!.projectId,
      expected: { filterQuery: "cost:>0.5", filters: {}, query: null },
      write,
    });
    expect(stale).toBe(false);
    expect(
      await triggers().findById({ triggerId: other!.id, projectId: other!.projectId }),
    ).toMatchObject({ filterQuery: "cost:>1", query: null, queryMigration: null });
  });
});
