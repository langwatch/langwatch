/**
 * The ledger of a group that moves to a placement or back: one row, by the placement's reserved
 * id, that names its members, so every process reads who moves and how in one moment.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { Prisma } from "@langwatch/prisma-client/generated";
import { fromDate } from "@langwatch/time";
import { z } from "zod";

import {
  type Flipped,
  type FlipRequest,
  OrganizationMoveLedger,
  type OrganizationMoveClient,
  type OrganizationMoveRecord,
  OWN_ROW,
  recordSchema,
  SWITCHED,
} from "./organization-move-ledger.ts";
import { DATABASE_NOW, type OrganizationMoveRows } from "./organization-move-records.ts";
import { type RefusedOrganization, refusedToMove } from "./placement-group.ts";

const servedSchema = z.array(z.object({ id: z.string(), label: z.string().nullable() }));
const switchedSchema = z.tuple([
  z.object({
    count: z.number(),
    times: z.number(),
    at: z.date().transform(fromDate).nullable(),
  }),
]);
const idsSchema = z
  .array(z.object({ id: z.string() }))
  .transform((rows) => rows.map(({ id }) => id));
const rowSchema = z.object({
  ...recordSchema.omit({ recordedLabel: true, switchedAt: true }).shape,
  members: z.array(z.string()),
});

const NEVER_MOVED: z.output<typeof rowSchema> = {
  number: 0,
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  direction: null,
  copiedSince: null,
  note: null,
  members: [],
};

/** Members of a group may not move, or are not where the move began: nothing was switched. */
export class PlacementGroupChangedError extends Error {
  readonly code = "placement_group_changed";

  constructor({ reason, organizationIds }: { reason: string; organizationIds: readonly string[] }) {
    super(`${reason}: ${organizationIds.join(", ")}`);
    this.name = "PlacementGroupChangedError";
  }

  /** Each organization that may not leave the shared server, with the reason beside its id. */
  static refused({
    organizations,
  }: {
    organizations: readonly RefusedOrganization[];
  }): PlacementGroupChangedError {
    return new PlacementGroupChangedError({
      reason: "these organizations may not move to a placement",
      organizationIds: organizations.map(({ id, reason }) => `${id} (${reason})`),
    });
  }
}

export class PlacementMoveLedger extends OrganizationMoveLedger {
  /** The ledger of the organizations that move together; none, to read or undo an earlier run. */
  static forGroup({
    placementId,
    ...options
  }: {
    prisma: OrganizationMoveClient;
    placementId: string;
    members: readonly string[];
    rosterTable: string;
    /** The run of the task that moves the group, which each member's switch is recorded with. */
    run?: string | null;
  }): PlacementMoveLedger {
    return new PlacementMoveLedger({
      ...options,
      organizationId: placementId,
      label: placementId,
    });
  }

  /** The members of a group whose full copy to the placement ended and that did not switch. */
  async copiedMembers(): Promise<readonly string[]> {
    const { copiedSince, direction, members } = await this.readRow();
    return copiedSince !== null && direction === "out" ? members : [];
  }

  /** Every organization that switched in the last run that switched any, in all its groups. */
  async switchedInLastRun(): Promise<readonly string[]> {
    const { organizationId } = this.options;
    const switched = Prisma.sql`"label" = ${organizationId} AND "note" = ${SWITCHED}
      AND "switchedInRun" IS NOT NULL AND "organizationId" <> ${organizationId}`;
    return idsSchema.parse(
      await this.options.prisma.$queryRaw<unknown[]>(Prisma.sql`
        ${OWN_ROW}
        SELECT "organizationId" AS "id" FROM "ClickHouseServerMove"
        WHERE ${switched} AND "switchedInRun" = (
          SELECT "switchedInRun" FROM "ClickHouseServerMove" WHERE ${switched}
          ORDER BY "updatedAt" DESC LIMIT 1)
        ORDER BY "organizationId"
      `),
    );
  }

  /**
   * The move of this group. A copy that an earlier run recorded serves it where every member was
   * in that run's group: the first part of a group that failed builds on the copy of the whole.
   * Its own move takes the place of that record, so a later part is copied in full again.
   */
  override async read(): Promise<OrganizationMoveRecord> {
    const { members, ...row } = await this.readRow();
    const copied = new Set(members);
    const isCopied = row.copiedSince !== null && this.options.members.every((id) => copied.has(id));
    const recordedLabel = await this.oneLabel();
    // Also beside a copy: one of a way back that stopped takes nothing from the switch before it.
    const switches = await this.switches();
    if (isCopied) return { ...row, recordedLabel, ...switches };
    return { ...row, direction: null, copiedSince: null, recordedLabel, ...switches };
  }

  /**
   * Whether a way back took the rights that the placement's own writers have, which only the
   * placement can give back. The record names the role they write with until it did.
   */
  async isPlacementClosed(): Promise<boolean> {
    return (await this.readRow()).writeRole !== null;
  }

  /** Says that the placement's tables have the shape of the shared server's: sign-ups may start. */
  async recordPrepared(): Promise<void> {
    const { organizationId } = this.options;
    await this.options.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "ClickHouseServerMove"
        ("organizationId", "label", "number", "phase", "preparedAt", "createdAt", "updatedAt")
      VALUES (${organizationId}, ${organizationId}, 0, 'open', ${DATABASE_NOW}, ${DATABASE_NOW},
              ${DATABASE_NOW})
      ON CONFLICT ("organizationId") DO UPDATE SET "preparedAt" = EXCLUDED."preparedAt"
    `);
  }

  private async readRow(): Promise<z.output<typeof rowSchema>> {
    const rows = await this.options.prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT "number", "phase", "writeDatabase", "writeRole", "direction", "copiedSince", "note",
             "members"
      FROM "ClickHouseServerMove" WHERE "organizationId" = ${this.options.organizationId}
    `);
    return rows.length === 0 ? NEVER_MOVED : rowSchema.parse(rows[0]);
  }

  /** The server all members are on; a group on two servers cannot be one move. */
  private async oneLabel(): Promise<string | null> {
    if (this.options.members.length === 0) return null;
    const found = await this.labelsOf({ client: this.options.prisma });
    const [first = null, ...others] = new Set(found.map(({ label }) => label));
    if (others.length > 0 || found.length !== this.options.members.length) {
      const served = new Map(found.map(({ id, label }) => [id, label]));
      const apart = this.options.members.filter(
        (id) => !served.has(id) || served.get(id) !== first,
      );
      throw new PlacementGroupChangedError({
        reason: "these organizations are not on the server the others of their group are on",
        organizationIds: apart,
      });
    }
    return first;
  }

  private async labelsOf({
    client,
    lock = false,
  }: {
    client: OrganizationMoveRows;
    lock?: boolean;
  }) {
    const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
      ${OWN_ROW}
      SELECT "id", "privateClickHouseLabel" AS "label" FROM "Organization"
      WHERE "id" = ANY (${[...this.options.members]}::text[]) ORDER BY "id"
      ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}
    `);
    return servedSchema.parse(rows);
  }

  /**
   * When the first of the members switched; null unless each moved between these two servers. A
   * copy may begin there. What was deleted since is known only where all switched at one time.
   */
  private async switches() {
    if (this.options.members.length === 0) return { switchedAt: null };
    const rows = await this.options.prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT count(*)::int AS "count", count(DISTINCT "updatedAt")::int AS "times",
             min("updatedAt") AS "at"
      FROM "ClickHouseServerMove"
      WHERE "organizationId" IN (${Prisma.join([...this.options.members])})
        AND "label" = ${this.options.organizationId} AND "note" = ${SWITCHED}
    `);
    const [{ count, times, at }] = switchedSchema.parse(rows);
    const switchedAt = count === this.options.members.length ? at : null;
    return { switchedAt, switchedApart: times > 1 };
  }

  /**
   * The switch of every member in one transaction. Each must still be on the server the move
   * began on and, to leave the shared server, still be allowed to: otherwise nothing changes.
   */
  override flip({ label, ...asked }: FlipRequest): Promise<Flipped> {
    return this.flipWith({
      ...asked,
      othersKeepRole: true,
      recordLabel: async (client) => {
        const from = label === null ? this.options.organizationId : null;
        await this.assertMayMove({ client, from });
        await this.recordSwitch({ client, label });
      },
    });
  }

  private async assertMayMove({
    client,
    from,
  }: {
    client: OrganizationMoveRows;
    from: string | null;
  }): Promise<void> {
    const found = await this.labelsOf({ client, lock: true });
    const there = new Set(found.filter(({ label }) => label === from).map(({ id }) => id));
    const elsewhere = this.options.members.filter((id) => !there.has(id));
    if (elsewhere.length > 0) {
      throw new PlacementGroupChangedError({
        reason: "these organizations are no longer on the server they were on",
        organizationIds: elsewhere,
      });
    }
    if (from !== null) return;
    const refused = await refusedToMove({ client, organizationIds: this.options.members });
    if (refused.length > 0) throw PlacementGroupChangedError.refused({ organizations: refused });
  }

  /** Each member's label, and a row of its own with the time, which the way back starts from. */
  private async recordSwitch({
    client,
    label,
  }: {
    client: OrganizationMoveRows;
    label: string | null;
  }): Promise<void> {
    const members = Prisma.sql`${[...this.options.members]}::text[]`;
    await client.$executeRaw(Prisma.sql`
      ${OWN_ROW}
      UPDATE "Organization" SET "privateClickHouseLabel" = ${label} WHERE "id" = ANY (${members})
    `);
    // One row for each member, by its own id.
    await client.$executeRaw(Prisma.sql`
      ${OWN_ROW}
      INSERT INTO "ClickHouseServerMove"
        ("organizationId", "label", "number", "phase", "note", "switchedInRun", "createdAt",
         "updatedAt")
      SELECT member, ${this.options.organizationId}, 1, 'open', ${SWITCHED}, ${this.options.run ?? null},
             ${DATABASE_NOW}, ${DATABASE_NOW}
      FROM unnest(${members}) AS moved(member)
      ON CONFLICT ("organizationId") DO UPDATE
      SET "label" = EXCLUDED."label", "number" = "ClickHouseServerMove"."number" + 1,
          "phase" = 'open', "note" = EXCLUDED."note", "copiedSince" = NULL, "direction" = NULL,
          "switchedInRun" = EXCLUDED."switchedInRun", "updatedAt" = EXCLUDED."updatedAt"
    `);
  }
}
