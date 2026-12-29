/**
 * The record of a group that moves to a placement, on a real Postgres, as its driver writes it and
 * as the processes read it. Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prismaOrganizationMoveRecords } from "../organization-move-records.ts";
import {
  organizationsThatMayMove,
  type PlacementDecision,
  refusedToMove,
} from "../placement-group.ts";
import { PlacementMoveLedger } from "../placement-move-ledger.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PLACEMENT = `placement_l${RUN}`;
const GONE_AFTER_MS = 20 * 60_000;
const EVERY = 1_000_000;

describe.skipIf(!DB_URL)("given a group of organizations that moves to a placement", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:process-stores:test:placement-move"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const roster = `"placement_roster_${RUN}"`;
  // The roster is this run's own table, and the run deletes only the rows it made.
  const unguarded = skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql;
  const execute = (statement: string, ...values: readonly string[]) =>
    prisma.$executeRawUnsafe(`${statement} ${unguarded}`, ...values);
  const added: string[] = [];

  const decide = (decision: { organizationId: string; decision: PlacementDecision }) =>
    prisma.clickHousePlacementDecision.create({ data: { ...decision, reason: "a test" } });
  const add = async (data: Partial<Prisma.OrganizationCreateInput> = {}) => {
    const id = `org-group-${RUN}-${String(added.length).padStart(3, "0")}`;
    added.push(id);
    await prisma.organization.create({ data: { id, name: "ACME", slug: id, ...data } });
    await decide({ organizationId: id, decision: "approved" });
    return id;
  };
  const ledgerOf = (members: readonly string[]) =>
    PlacementMoveLedger.forGroup({
      prisma,
      placementId: PLACEMENT,
      members,
      rosterTable: roster,
    });
  const stateRead = async () =>
    (await prismaOrganizationMoveRecords(prisma).read({ organizationIds: [PLACEMENT] }))[0];
  const labelsOf = async (ids: readonly string[]) => {
    const found = await prisma.organization.findMany({
      where: { id: { in: [...ids] } },
      select: { privateClickHouseLabel: true },
      orderBy: { id: "asc" },
    });
    return found.map(({ privateClickHouseLabel }) => privateClickHouseLabel);
  };

  /** Prepares, holds and switches a group, as its driver does. */
  const switchOf = async ({
    members,
    direction,
  }: {
    members: readonly string[];
    direction: "out" | "back";
  }) => {
    const ledger = ledgerOf(members);
    const way =
      direction === "out"
        ? { writeDatabase: "langwatch_move_free1_1", writeRole: null, returnRole: null }
        : { writeDatabase: null, writeRole: "move_role", returnRole: "move_role_return" };
    const prepared = await ledger.prepare({ from: await ledger.read(), direction, way });
    const held = await ledger.hold({ number: prepared, forMs: 10_000 });
    return ledger.flip({
      number: held,
      preparedNumber: prepared,
      label: direction === "out" ? PLACEMENT : null,
      goneAfterMs: GONE_AFTER_MS,
    });
  };

  beforeAll(async () => {
    await execute(
      `CREATE TABLE ${roster} ("process_id" TEXT PRIMARY KEY, "role" TEXT NOT NULL,
         "image" TEXT NOT NULL, "heartbeat_at" TIMESTAMP(3) NOT NULL)`,
    );
  });

  beforeEach(async () => {
    await prisma.clickHouseServerMove.deleteMany({ where: { organizationId: PLACEMENT } });
  });

  afterAll(async () => {
    const mine = { organizationId: { in: added } };
    await execute(`DROP TABLE IF EXISTS ${roster}`);
    await prisma.clickHouseServerMove.deleteMany({ where: { organizationId: PLACEMENT } });
    await prisma.clickHouseServerMove.deleteMany({ where: mine });
    await prisma.clickHousePlacementDecision.deleteMany({ where: mine });
    await prisma.organizationLicense.deleteMany({ where: mine });
    await prisma.subscription.deleteMany({ where: mine });
    await prisma.organization.deleteMany({ where: { id: { in: added } } });
    await connection.closeOnce();
  });

  /** @scenario "Only organizations that nothing keeps on the shared server are in a group" */
  it("takes only approved organizations with no agreement, no server of their own and no hold", async () => {
    const free = await add();
    const cancelled = await add();
    const kept = {
      subscribed: await add(),
      pastDue: await add(),
      licensed: await add({ license: "a licence" }),
      licensedByRecord: await add(),
      ownStorage: await add({ privateS3Label: "acme" }),
      ownServer: await add({ privateClickHouseLabel: "acme" }),
      ofTheInstall: await add({ kind: "system" }),
      selfHosted: await add({ selfHostedCustomer: true }),
      held: await add(),
      notApproved: await add(),
    };
    for (const [organizationId, status] of [
      [cancelled, "CANCELLED"],
      [kept.subscribed, "ACTIVE"],
      [kept.pastDue, "FAILED"],
    ] as const) {
      await prisma.subscription.create({
        data: { organizationId, plan: "GROWTH_SEAT_EUR_MONTHLY", status },
      });
    }
    await prisma.organizationLicense.create({ data: { organizationId: kept.licensedByRecord } });
    await decide({ organizationId: kept.held, decision: "held" });
    await prisma.clickHousePlacementDecision.deleteMany({
      where: { organizationId: kept.notApproved },
    });

    const may = await organizationsThatMayMove({ client: prisma, limit: EVERY, except: [] });
    const all = [free, cancelled, ...Object.values(kept), "org-group-none"];
    const refused = await refusedToMove({ client: prisma, organizationIds: all });
    const reasons = new Map(refused.map(({ id, reason }) => [id, reason]));

    expect(all.filter((id) => may.includes(id))).toEqual([free, cancelled]);
    expect([...reasons.keys()]).toEqual([...Object.values(kept), "org-group-none"].toSorted());
    expect(reasons.get(kept.held)).toBe("it is on the list of those that stay");
    expect(reasons.get(kept.notApproved)).toBe("it is not on the approved list");
    expect(reasons.get(kept.subscribed)).toContain("it has a plan");
    expect(reasons.get("org-group-none")).toBe("there is no such organization");
  });

  /** @scenario "A part of a group builds on the copy of the whole" */
  it("answers the copy of the whole group to a part of it, and to no other group", async () => {
    const members = [await add(), await add(), await add()];
    const other = await add();
    const whole = ledgerOf(members);
    const since = await whole.now();
    await whole.recordCopied({ direction: "out", since });

    const part = await ledgerOf(members.slice(0, 1)).read();
    const mixed = await ledgerOf([...members.slice(0, 1), other]).read();

    expect(part.copiedSince?.epochMilliseconds).toBe(since.epochMilliseconds);
    expect(part.direction).toBe("out");
    expect(mixed).toMatchObject({ copiedSince: null, direction: null });
    expect(await whole.copiedMembers()).toEqual(members);

    await switchOf({ members: members.slice(0, 1), direction: "out" });
    const rest = await ledgerOf(members.slice(1)).read();

    expect(rest, "the next part begins with a copy of its own").toMatchObject({
      copiedSince: null,
      direction: null,
      switchedAt: null,
    });
  });

  /** @scenario "A group moves to a placement and the old server keeps its rows" */
  it("switches every member at once, and keeps the time for the way back of each", async () => {
    const [first, second, third] = [await add(), await add(), await add()];
    const before = await ledgerOf([first]).now();

    await switchOf({ members: [first, second], direction: "out" });
    const switched = await ledgerOf([second]).read();

    expect(await labelsOf([first, second, third])).toEqual([PLACEMENT, PLACEMENT, null]);
    expect(switched.switchedAt?.epochMilliseconds).toBeGreaterThanOrEqual(before.epochMilliseconds);
    await expect(ledgerOf([first, third]).read()).rejects.toMatchObject({
      code: "placement_group_changed",
    });
  });

  /** @scenario "A way back that stopped after its copy leaves the move before it as it was" */
  it("still tells when the group moved out once a way back recorded its copy", async () => {
    const members = [await add(), await add()];
    await switchOf({ members, direction: "out" });
    const { switchedAt } = await ledgerOf(members).read();
    const since = await ledgerOf(members).now();
    await ledgerOf(members).recordCopied({ direction: "back", since });

    const stopped = await ledgerOf(members).read();

    expect(switchedAt).not.toBeNull();
    expect(stopped).toMatchObject({ direction: "back", recordedLabel: PLACEMENT });
    expect(stopped.switchedAt).toEqual(switchedAt);
    expect(stopped.copiedSince?.epochMilliseconds).toBe(since.epochMilliseconds);
  });

  /** @scenario "A way back opens the placement for the others at the switch" */
  it("leaves the others the role they write with until the placement is open again", async () => {
    const [leaves, stays] = [await add(), await add()];
    await switchOf({ members: [leaves, stays], direction: "out" });
    await switchOf({ members: [leaves], direction: "back" });
    const atTheSwitch = await stateRead();
    await ledgerOf([leaves]).undo({ note: "Opened for the others on the placement" });

    expect(await labelsOf([leaves, stays])).toEqual([null, PLACEMENT]);
    expect(atTheSwitch).toMatchObject({
      phase: "open",
      members: [leaves],
      writeRole: "move_role_return",
      returnRole: null,
    });
    expect(await stateRead()).toMatchObject({ phase: "open", writeRole: null });
  });
});
