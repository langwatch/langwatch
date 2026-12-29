/**
 * The record of a move on a real Postgres, as its driver writes it and as the processes read it.
 * Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { OrganizationMoveLedger } from "../organization-move-ledger.ts";
import { prismaOrganizationMoveRecords } from "../organization-move-records.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const GONE_AFTER_MS = 20 * 60_000;

describe.skipIf(!DB_URL)("given an organization whose writes go through a move", () => {
  const run = randomUUID().slice(0, 8);
  const roster = `"move_roster_${run}"`;
  const mine = `org-move-${run}-`;
  const { client: prisma } = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:process-stores:test:organization-move"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  // The roster is this run's own table, and the run deletes only the rows it made.
  const unguarded = skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql;
  const execute = (statement: string, ...values: readonly (string | number)[]) =>
    prisma.$executeRawUnsafe(`${statement} ${unguarded}`, ...values);
  const records = prismaOrganizationMoveRecords(prisma);
  let organizationId: string;
  let ledger: OrganizationMoveLedger;
  let prepared: number;

  const stateOf = async () => (await records.read({ organizationIds: [organizationId] }))[0];

  /** A process of the serving roster, heard of `silentForMs` ago. */
  const serve = ({
    processId,
    image = "new",
    silentForMs = 0,
  }: {
    processId: string;
    image?: string;
    silentForMs?: number;
  }) =>
    execute(
      `INSERT INTO ${roster} VALUES ($1, 'api', $2,
         (clock_timestamp() AT TIME ZONE 'UTC') - ($3::double precision * interval '1 millisecond'))`,
      processId,
      image,
      silentForMs,
    );

  const report = ({
    processId,
    number,
    earlierWrites = 0,
  }: {
    processId: string;
    number: number;
    earlierWrites?: number;
  }) => records.report({ processId, report: { organizationId, number, earlierWrites } });

  const flip = ({ number }: { number: number }) =>
    ledger.flip({ number, preparedNumber: prepared, label: "acme", goneAfterMs: GONE_AFTER_MS });

  beforeAll(async () => {
    await execute(
      `CREATE TABLE ${roster} ("process_id" TEXT PRIMARY KEY, "role" TEXT NOT NULL,
         "image" TEXT NOT NULL, "heartbeat_at" TIMESTAMP(3) NOT NULL)`,
    );
  });

  beforeEach(async () => {
    organizationId = `${mine}${randomUUID()}`;
    await prisma.organization.create({
      data: { id: organizationId, name: "ACME", slug: organizationId },
    });
    await execute(`TRUNCATE ${roster}`);
    ledger = OrganizationMoveLedger.create({
      prisma,
      organizationId,
      label: "acme",
      rosterTable: roster,
    });
    prepared = await ledger.prepare({
      from: await ledger.read(),
      direction: "out",
      way: { writeDatabase: "langwatch_move_acme_1", writeRole: null, returnRole: null },
    });
  });

  afterAll(async () => {
    await execute(`DROP TABLE IF EXISTS ${roster}`);
    for (const table of ["ClickHouseServerMoveReport", "ClickHouseServerMove"]) {
      await execute(`DELETE FROM "${table}" WHERE "organizationId" LIKE $1`, `${mine}%`);
    }
    await prisma.organization.deleteMany({ where: { id: { startsWith: mine } } });
    await prisma.$disconnect();
  });

  describe("when another transaction has the organization's row", () => {
    /** @scenario "A switch that waits for another transaction does not outlast the hold" */
    it.each([
      { lockedForMs: 1_500, holdForMs: 800 },
      { lockedForMs: 4_500, holdForMs: 10_000 },
    ])(
      "switches nothing after $lockedForMs ms of a hold of $holdForMs ms",
      async (times) => {
        await serve({ processId: "api-1" });
        await report({ processId: "api-1", number: prepared });
        let isLocked: () => void = () => undefined;
        const locked = new Promise<void>((resolve) => (isLocked = resolve));
        const other = prisma.$transaction(async (client) => {
          await client.$executeRawUnsafe(
            `SELECT 1 FROM "Organization" WHERE "id" = $1 FOR UPDATE ${unguarded}`,
            organizationId,
          );
          isLocked();
          await new Promise((resolve) => setTimeout(resolve, times.lockedForMs));
        });
        await locked;
        const held = await ledger.hold({ number: prepared, forMs: times.holdForMs });

        await expect(flip({ number: held })).rejects.toThrow(/Nothing was switched|lock timeout/);
        await other;
        expect(await stateOf()).toMatchObject({ recordedLabel: null });
        expect(await ledger.read()).toMatchObject({ recordedLabel: null });
      },
      20_000,
    );
  });

  describe("when it is held and every process follows", () => {
    /** @scenario "The switch records the label and opens the writes in one step" */
    it("records the label and opens the writes in one step", async () => {
      await serve({ processId: "api-1" });
      await report({ processId: "api-1", number: prepared });
      const held = await ledger.hold({ number: prepared, forMs: 10_000 });
      const during = await stateOf();
      const { heldForMs, notFollowing } = await flip({ number: held });

      expect(during).toMatchObject({ phase: "held", number: held, recordedLabel: null });
      expect(notFollowing).toEqual([]);
      expect(heldForMs).toBeGreaterThanOrEqual(0);
      expect(await stateOf()).toMatchObject({
        phase: "open",
        number: held + 1,
        writeDatabase: null,
        recordedLabel: "acme",
      });
    });

    /** @scenario "The record keeps the time of a switch for the move back" */
    it("says when it switched until a move back recorded its own copy", async () => {
      await serve({ processId: "api-1" });
      await report({ processId: "api-1", number: prepared });
      const before = await ledger.now();
      await flip({ number: await ledger.hold({ number: prepared, forMs: 10_000 }) });
      const options = { prisma, organizationId, rosterTable: roster };
      const ofAnotherLabel = OrganizationMoveLedger.create({ ...options, label: "globex" });
      const { switchedAt } = await ledger.read();
      const elsewhere = await ofAnotherLabel.read();
      await ledger.recordCopied({ direction: "back", since: before });

      expect(switchedAt?.epochMilliseconds).toBeGreaterThanOrEqual(before.epochMilliseconds);
      expect(elsewhere.switchedAt).toBeNull();
      expect(await ledger.read()).toMatchObject({ switchedAt: null, direction: "back" });
    });

    /** @scenario "A process that begins to serve during the hold is waited for" */
    it("switches nothing while a process of the same image did not say that it follows", async () => {
      await serve({ processId: "api-1" });
      await report({ processId: "api-1", number: prepared });
      const number = await ledger.hold({ number: prepared, forMs: 10_000 });
      await serve({ processId: "api-2" });
      const early = await flip({ number });
      const meanwhile = await stateOf();
      await report({ processId: "api-2", number: prepared });

      expect(early.notFollowing).toEqual([
        expect.objectContaining({ processId: "api-2", image: "new", state: "behind" }),
      ]);
      expect(meanwhile).toMatchObject({ phase: "held", recordedLabel: null });
      expect((await flip({ number })).notFollowing).toEqual([]);
    });
  });

  describe("when a process of an earlier release starts to serve during the hold", () => {
    /** @scenario "A process of an earlier release that starts during the hold stops the flip" */
    it("switches nothing and names the process", async () => {
      await serve({ processId: "api-1" });
      await report({ processId: "api-1", number: prepared });
      const number = await ledger.hold({ number: prepared, forMs: 10_000 });
      await serve({ processId: "old-1", image: "old" });

      expect((await flip({ number })).notFollowing).toEqual([
        expect.objectContaining({ processId: "old-1", image: "old", state: "behind" }),
      ]);
      expect(await stateOf()).toMatchObject({ phase: "held", recordedLabel: null });
    });
  });

  describe("when the hold runs past its time", () => {
    /** @scenario "A hold past its time opens the organization again by itself" */
    it("is opened by the next process that reads it, and no late driver can switch", async () => {
      const number = await ledger.hold({ number: prepared, forMs: 50 });
      await expect.poll(stateOf, { timeout: 5_000 }).toMatchObject({
        phase: "open",
        writeDatabase: null,
        recordedLabel: null,
      });

      await expect(flip({ number })).rejects.toMatchObject({ code: "organization_move_lost" });
      await expect(ledger.renew({ number, forMs: 10_000, maxMs: 15_000 })).rejects.toMatchObject({
        code: "organization_move_lost",
      });
    });

    /** @scenario "A hold has a longest time that no renewal extends" */
    it("ends at its longest time however often it is renewed", async () => {
      const number = await ledger.hold({ number: prepared, forMs: 1_000 });
      const began = nowEpochMs();
      const renewal = () =>
        ledger.renew({ number, forMs: 1_000, maxMs: 1_500 }).then(
          () => null,
          (error: unknown) => error,
        );
      await expect
        .poll(renewal, { timeout: 10_000, interval: 100 })
        .toMatchObject({ code: "organization_move_lost" });

      expect(nowEpochMs() - began).toBeGreaterThanOrEqual(1_400);
    });
  });

  describe("when the driver asks who follows", () => {
    /** @scenario "A silent process is waited for until it must have died" */
    it("tells the ones that follow from the ones behind and the ones that fell silent", async () => {
      await serve({ processId: "a-follows" });
      await report({ processId: "a-follows", number: prepared });
      await serve({ processId: "b-still-writes" });
      await report({ processId: "b-still-writes", number: prepared, earlierWrites: 1 });
      await serve({ processId: "c-silent", silentForMs: 5 * 60_000 });
      await serve({ processId: "d-gone", silentForMs: GONE_AFTER_MS + 60_000 });
      const followers = await ledger.followers({ number: prepared, goneAfterMs: GONE_AFTER_MS });

      expect(followers.map(({ processId, state }) => `${processId} ${state}`)).toEqual([
        "a-follows follows",
        "b-still-writes behind",
        "c-silent silent",
      ]);
    });
  });
});
