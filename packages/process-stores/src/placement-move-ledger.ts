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
import { refusedToMove } from "./placement-group.ts";

const whereSchema = z.object({ id: z.string(), label: z.string().nullable() });
const switchedSchema = z.tuple([
  z.object({ count: z.number(), at: z.date().transform(fromDate).nullable() }),
]);
const rowSchema = recordSchema.omit({ recordedLabel: true, switchedAt: true }).extend({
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
}

export class PlacementMoveLedger {
  private readonly row: OrganizationMoveLedger;
  private readonly prisma: OrganizationMoveClient;
  private readonly placementId: string;
  private readonly members: readonly string[];

  private constructor(options: {
    prisma: OrganizationMoveClient;
    placementId: string;
    members: readonly string[];
    rosterTable: string;
  }) {
    const { prisma, placementId, members, rosterTable } = options;
    this.prisma = prisma;
    this.placementId = placementId;
    this.members = members;
    this.row = OrganizationMoveLedger.create({
      prisma,
      organizationId: placementId,
      label: placementId,
      rosterTable,
      members,
    });
  }

  static create(options: {
    prisma: OrganizationMoveClient;
    placementId: string;
    /** The organizations that move together; none, to read or undo what an earlier run left. */
    members: readonly string[];
    rosterTable: string;
  }): PlacementMoveLedger {
    return new PlacementMoveLedger(options);
  }

  /** The members of a group whose full copy to the placement ended and that did not switch. */
  async copiedMembers(): Promise<readonly string[]> {
    const { copiedSince, direction, members } = await this.readRow();
    return copiedSince !== null && direction === "out" ? members : [];
  }

  /**
   * The move of this group. A copy that an earlier run recorded serves it where every member was
   * in that run's group, which is how a part of a group builds on the copy of the whole.
   */
  async read(): Promise<OrganizationMoveRecord> {
    const { members, ...row } = await this.readRow();
    const copied = new Set(members);
    const isCopied = row.copiedSince !== null && this.members.every((id) => copied.has(id));
    const recordedLabel = await this.oneLabel();
    if (isCopied) return { ...row, recordedLabel, switchedAt: null };
    const switchedAt = await this.switchedAt();
    return { ...row, direction: null, copiedSince: null, recordedLabel, switchedAt };
  }

  private async readRow(): Promise<z.output<typeof rowSchema>> {
    const rows = await this.prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT "number", "phase", "writeDatabase", "writeRole", "direction", "copiedSince", "note",
             "members"
      FROM "ClickHouseServerMove" WHERE "organizationId" = ${this.placementId}
    `);
    return rows.length === 0 ? NEVER_MOVED : rowSchema.parse(rows[0]);
  }

  /** The server all members are on; a group on two servers cannot be one move. */
  private async oneLabel(): Promise<string | null> {
    if (this.members.length === 0) return null;
    const found = await this.labelsOf({ client: this.prisma });
    const [first = null, ...others] = new Set(found.map(({ label }) => label));
    if (others.length > 0 || found.length !== this.members.length) {
      const served = new Map(found.map(({ id, label }) => [id, label]));
      const apart = this.members.filter((id) => !served.has(id) || served.get(id) !== first);
      throw new PlacementGroupChangedError({
        reason: "these organizations are not on the server the others of their group are on",
        organizationIds: apart,
      });
    }
    return first;
  }

  private async labelsOf({ client, lock = false }: { client: OrganizationMoveRows; lock?: boolean }) {
    const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
      ${OWN_ROW}
      SELECT "id", "privateClickHouseLabel" AS "label" FROM "Organization"
      WHERE "id" = ANY (${[...this.members]}::text[]) ORDER BY "id"
      ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}
    `);
    return z.array(whereSchema).parse(rows);
  }

  /** When the first of the members switched; null unless each moved between these two servers. */
  private async switchedAt() {
    if (this.members.length === 0) return null;
    const rows = await this.prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT count(*)::int AS "count", min("updatedAt") AS "at" FROM "ClickHouseServerMove"
      WHERE "organizationId" = ANY (${[...this.members]}::text[])
        AND "label" = ${this.placementId} AND "note" = ${SWITCHED}
    `);
    const [{ count, at }] = switchedSchema.parse(rows);
    return count === this.members.length ? at : null;
  }

  now: OrganizationMoveLedger["now"] = () => this.row.now();
  prepare: OrganizationMoveLedger["prepare"] = (asked) => this.row.prepare(asked);
  recordCopied: OrganizationMoveLedger["recordCopied"] = (asked) => this.row.recordCopied(asked);
  hold: OrganizationMoveLedger["hold"] = (asked) => this.row.hold(asked);
  renew: OrganizationMoveLedger["renew"] = (asked) => this.row.renew(asked);
  undo: OrganizationMoveLedger["undo"] = (asked) => this.row.undo(asked);
  followers: OrganizationMoveLedger["followers"] = (asked) => this.row.followers(asked);

  /**
   * The switch of every member in one transaction. Each must still be on the server the move
   * began on and, to leave the shared server, still be allowed to: otherwise nothing changes.
   */
  flip({ label, ...asked }: FlipRequest): Promise<Flipped> {
    return this.row.flipWith({
      ...asked,
      othersKeepRole: true,
      recordLabel: async (client) => {
        const from = label === null ? this.placementId : null;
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
    const elsewhere = this.members.filter((id) => !there.has(id));
    if (elsewhere.length > 0) {
      throw new PlacementGroupChangedError({
        reason: "these organizations are no longer on the server they were on",
        organizationIds: elsewhere,
      });
    }
    if (from !== null) return;
    const refused = await refusedToMove({ client, organizationIds: this.members });
    if (refused.length === 0) return;
    throw new PlacementGroupChangedError({
      reason: "these organizations may not move to a placement",
      organizationIds: refused,
    });
  }

  /** Each member's label, and a row of its own with the time, which the way back starts from. */
  private async recordSwitch({
    client,
    label,
  }: {
    client: OrganizationMoveRows;
    label: string | null;
  }): Promise<void> {
    const members = Prisma.sql`${[...this.members]}::text[]`;
    await client.$executeRaw(Prisma.sql`
      ${OWN_ROW}
      UPDATE "Organization" SET "privateClickHouseLabel" = ${label} WHERE "id" = ANY (${members})
    `);
    await client.$executeRaw(Prisma.sql`
      INSERT INTO "ClickHouseServerMove"
        ("organizationId", "label", "number", "phase", "note", "createdAt", "updatedAt")
      SELECT member, ${this.placementId}, 1, 'open', ${SWITCHED}, ${DATABASE_NOW}, ${DATABASE_NOW}
      FROM unnest(${members}) AS moved(member)
      ON CONFLICT ("organizationId") DO UPDATE
      SET "label" = EXCLUDED."label", "number" = "ClickHouseServerMove"."number" + 1,
          "phase" = 'open', "note" = EXCLUDED."note", "copiedSince" = NULL, "direction" = NULL,
          "updatedAt" = EXCLUDED."updatedAt"
    `);
  }
}
