/**
 * @vitest-environment node
 * Which finished step records an organization's new project opens again, asked of a real Postgres.
 * @see specs/migration/system-migrations-runner.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  type PrismaConnection,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { PROJECT_KIND } from "@langwatch/project-contract";
import { ledgerTables, ledgerTablesDdl, type UpgradePostgres } from "@langwatch/upgrade";
import { TenantStepStateRepository } from "@langwatch/upgrade/step/tenant-state";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaOrganizationTenantSourceRepository } from "../prisma.organization-tenant-source.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// The fixture's own writes to the step state table, which describes the installation.
const LEDGER_TENANCY = `${skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql}\n`;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

describe.skipIf(!DB_URL)("the finished records a new project opens again, on Postgres", () => {
  let connection: PrismaConnection;
  let prisma: PrismaClient;
  let ledger: UpgradePostgres;
  const ns = `reopen-${randomUUID().slice(0, 8)}`;
  const STEP = `${ns}-step`;
  const OTHER_STEP = `${ns}-other`;
  const ORGANIZATION = `${ns}-org_acme`;
  const TEAM = `${ns}-team`;

  const source = () => PrismaOrganizationTenantSourceRepository.create({ prisma });
  const reopen = () => source().reopenForNewProjects({ migrationNames: [STEP] });
  const isVisited = async () => {
    const walk = source().pendingFor({ migrationNames: [STEP] });
    const ids = await walk.findTenantIdsAfter({ cursor: null, limit: 10_000 });
    return ids.includes(ORGANIZATION);
  };
  const state = () => TenantStepStateRepository.create({ postgres: ledger });
  const recordOf = (migrationName = STEP) =>
    state().getRecord({ migrationName, tenantId: ORGANIZATION });

  /** The step's record as a pass left it `agoMs` ago. */
  const finished = async ({
    report,
    agoMs,
    migrationName = STEP,
    status = "finalized",
  }: {
    report: unknown;
    agoMs: number;
    migrationName?: string;
    status?: "finalized" | "rolled_back" | "migrated";
  }) => {
    const held = status === "migrated" ? { heldReason: "person" as const } : {};
    await state().upsertRecord({
      migrationName,
      tenantId: ORGANIZATION,
      status,
      report,
      ...held,
    });
    const { tenantState } = await ledgerTables({ postgres: ledger });
    await ledger.query(
      `UPDATE ${tenantState} SET "updated_at" = now() - $3::int * interval '1 millisecond'
        WHERE "step_id" = $1 AND "tenant_id" = $2`,
      [migrationName, ORGANIZATION, agoMs],
    );
  };
  const updatedAt = async () => {
    const { tenantState } = await ledgerTables({ postgres: ledger });
    const { rows } = await ledger.query<{ at: string }>(
      `SELECT "updated_at"::text AS "at" FROM ${tenantState}
        WHERE "step_id" = $1 AND "tenant_id" = $2`,
      [STEP, ORGANIZATION],
    );
    return rows[0]?.at;
  };
  const project = (input: { agoMs: number; archived?: boolean; kind?: string }) => {
    const id = `${ns}-${randomUUID().slice(0, 8)}`;
    return prisma.project.create({
      data: {
        id,
        name: id,
        slug: id,
        apiKey: id,
        teamId: TEAM,
        language: "other",
        framework: "other",
        createdAt: new Date(Date.now() - input.agoMs),
        archivedAt: input.archived ? new Date() : null,
        kind: input.kind ?? PROJECT_KIND.APPLICATION,
      },
    });
  };
  const clear = async () => {
    const { tenantState } = await ledgerTables({ postgres: ledger });
    await ledger.query(`DELETE FROM ${tenantState} WHERE "tenant_id" = $1`, [ORGANIZATION]);
    await prisma.project.deleteMany({ where: { teamId: TEAM } });
  };

  beforeAll(async () => {
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:ops:test:reopen-tenant-source"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
    prisma = connection.client;
    ledger = {
      query: async <Row extends object>(text: string, values: unknown[] = []) => ({
        rows: await prisma.$queryRawUnsafe<Row[]>(`${LEDGER_TENANCY}${text}`, ...values),
      }),
    };
    const tables = await ledgerTables({ postgres: ledger });
    await ledger.query(`CREATE SCHEMA IF NOT EXISTS "${tables.schema}"`);
    for (const statement of ledgerTablesDdl({ tables })) await ledger.query(statement);
    await prisma.organization.create({
      data: { id: ORGANIZATION, name: ORGANIZATION, slug: ORGANIZATION },
    });
    await prisma.team.create({
      data: { id: TEAM, name: TEAM, slug: TEAM, organizationId: ORGANIZATION },
    });
  });
  beforeEach(clear);
  afterAll(async () => {
    try {
      await clear();
      await prisma.team.deleteMany({ where: { id: TEAM, organizationId: ORGANIZATION } });
      await prisma.organization.deleteMany({ where: { id: ORGANIZATION } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "An organization that finished before its first project is opened again" */
  it.each([
    ["counts no project", { projects: 0, items: [], held: [] }],
    ["was stored before reports counted them", { items: [], held: [] }],
    ["was stored without a report", null],
  ])("opens a record of weeks ago that %s", async (_case, report) => {
    await finished({ report, agoMs: 24 * DAY_MS });
    await expect(reopen()).resolves.toBe(0);
    await expect(isVisited()).resolves.toBe(false);

    await project({ agoMs: 3 * DAY_MS });

    await expect(reopen()).resolves.toBe(1);
    await expect(recordOf()).resolves.toMatchObject({ status: "migrated", heldReason: "pending" });
    await expect(isVisited()).resolves.toBe(true);
  });

  /** @scenario "A pass between creating an organization and its first project does not finish it for good" */
  it.each([
    ["counts no project", { projects: 0 }],
    ["was stored before reports counted them", { held: [] }],
  ])("opens a record of seconds ago that %s", async (_case, report) => {
    await project({ agoMs: 2_000 });
    await finished({ report, agoMs: 1_000 });

    await expect(reopen()).resolves.toBe(1);
    await expect(isVisited()).resolves.toBe(true);
  });

  /** @scenario "An organization is opened again once" */
  it("leaves a record that looked at a project as it is, pass after pass", async () => {
    await finished({ report: { projects: 0 }, agoMs: DAY_MS });
    await project({ agoMs: 1_000 });
    await expect(reopen()).resolves.toBe(1);
    await finished({ report: { projects: 1, items: [], held: [] }, agoMs: 500 });
    const before = await updatedAt();

    await expect(reopen()).resolves.toBe(0);
    await project({ agoMs: 0 });
    await expect(reopen()).resolves.toBe(0);

    await expect(updatedAt()).resolves.toBe(before);
    await expect(recordOf()).resolves.toMatchObject({ status: "finalized" });
  });

  /** @scenario "An organization with only archived projects is never opened again" */
  it.each([
    ["counts no project", { projects: 0 }],
    ["was stored before reports counted them", { held: [] }],
  ])("leaves a record that %s, pass after pass", async (_case, report) => {
    await finished({ report, agoMs: 7 * DAY_MS });
    await project({ agoMs: DAY_MS, archived: true });
    await project({ agoMs: DAY_MS, kind: PROJECT_KIND.INTERNAL_GOVERNANCE });
    const before = await updatedAt();

    await expect(reopen()).resolves.toBe(0);
    await expect(reopen()).resolves.toBe(0);

    await expect(updatedAt()).resolves.toBe(before);
    await expect(isVisited()).resolves.toBe(false);
  });

  /** @scenario "A project archived after the move does not open its organization again" */
  it.each([
    ["it was moved", { projects: 1 }],
    ["its record was opened, before the step ran", { projects: 0 }],
  ])("leaves a record whose only project was archived after %s", async (_case, report) => {
    await finished({ report: { held: [] }, agoMs: DAY_MS });
    const { id } = await project({ agoMs: 5_000 });
    await expect(reopen()).resolves.toBe(1);
    await prisma.project.update({ where: { id }, data: { archivedAt: new Date() } });
    await finished({ report, agoMs: 1_000 });

    await expect(reopen()).resolves.toBe(0);
    await expect(reopen()).resolves.toBe(0);
    await expect(recordOf()).resolves.toMatchObject({ status: "finalized" });
  });

  /** @scenario "A record stored before reports counted projects is opened by a project created since" */
  it("leaves an uncounted record whose projects are all older", async () => {
    await project({ agoMs: 30 * DAY_MS });
    await finished({ report: { items: [], held: [] }, agoMs: 7 * DAY_MS });

    await expect(reopen()).resolves.toBe(0);

    await project({ agoMs: DAY_MS });
    await expect(reopen()).resolves.toBe(1);
  });

  /** @scenario "Only finished records of the steps that ask for it are opened again" */
  it("leaves other steps, a rolled-back record and a hold on a person", async () => {
    await project({ agoMs: 1_000 });
    const report = { projects: 0 };
    await finished({ migrationName: OTHER_STEP, report, agoMs: DAY_MS });

    await finished({ report, agoMs: DAY_MS, status: "rolled_back" });
    await expect(reopen()).resolves.toBe(0);
    await finished({ report, agoMs: DAY_MS, status: "migrated" });
    await expect(reopen()).resolves.toBe(0);
    await expect(source().reopenForNewProjects({ migrationNames: [] })).resolves.toBe(0);

    await expect(recordOf()).resolves.toMatchObject({ heldReason: "person" });
    await expect(recordOf(OTHER_STEP)).resolves.toMatchObject({ status: "finalized" });
  });
});
