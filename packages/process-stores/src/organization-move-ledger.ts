/**
 * What the driver of a move writes to Postgres: each step is one conditional statement on the
 * move's number, so a driver that was replaced or came too late changes nothing.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import { DATABASE_NOW, type OrganizationMoveRows } from "./organization-move-records.ts";

export type OrganizationMoveDirection = "out" | "back";

/** One organization's move as Postgres has it; number 0 where it never moved. */
export interface OrganizationMoveRecord {
  readonly number: number;
  readonly phase: "open" | "held";
  readonly writeDatabase: string | null;
  readonly writeRole: string | null;
  readonly direction: OrganizationMoveDirection | null;
  readonly recordedLabel: string | null;
  /** When the copy the move builds on began; null where no full copy ended for its direction. */
  readonly copiedSince: Instant | null;
  /** When it last switched under this label, until a move the other way records its own copy. */
  readonly switchedAt: Instant | null;
  readonly note: string | null;
}

/**
 * A process of the serving roster, against the move it should follow. `follows`: it wrote the
 * number asked for, or a later one, with no earlier write left. `behind`: it is alive and has not.
 * `silent`: it stopped reporting so lately that it may still run and write.
 */
export interface MoveFollower {
  readonly processId: string;
  readonly role: string;
  readonly image: string;
  readonly state: "follows" | "behind" | "silent";
  readonly silentForMs: number;
}

/** A process that reports each 15 s and missed this much is silent; the driver waits it out. */
const SILENT_AFTER_MS = 60_000;

/** The longest the switch waits for a row that another transaction has: writes wait meanwhile. */
const FLIP_LOCK_WITHIN_MS = 3_000;

/** What the organization's writes go through while a move is prepared. */
export interface OrganizationMoveWay {
  readonly writeDatabase: string | null;
  readonly writeRole: string | null;
  /** The role its writes name once a hold ran out without its driver. */
  readonly returnRole: string | null;
}

export type OrganizationMoveClient = OrganizationMoveRows & {
  $transaction<Result>(run: (client: OrganizationMoveRows) => Promise<Result>): Promise<Result>;
};

/** What the driver asks of the switch: the hold's number, and the one every process must follow. */
export interface FlipRequest {
  readonly number: number;
  readonly preparedNumber: number;
  readonly label: string | null;
  readonly goneAfterMs: number;
}

export interface Flipped {
  readonly heldForMs: number;
  readonly notFollowing: readonly MoveFollower[];
}

/** The note of a move that ended, whose row nothing changes until the next one. */
export const SWITCHED = "Switched";

export const recordSchema = z.object({
  number: z.number().int(),
  phase: z.enum(["open", "held"]),
  writeDatabase: z.string().nullable(),
  writeRole: z.string().nullable(),
  direction: z.enum(["out", "back"]).nullable(),
  recordedLabel: z.string().nullable(),
  copiedSince: z.date().transform(fromDate).nullable(),
  switchedAt: z.date().transform(fromDate).nullable(),
  note: z.string().nullable(),
});

const nowSchema = z.object({ now: z.date().transform(fromDate) });
const heldSchema = z.object({ heldForMs: z.number() });

const followerSchema = z.object({
  processId: z.string(),
  role: z.string(),
  image: z.string(),
  isFollowing: z.boolean(),
  silentForMs: z.number(),
});

/** The move changed under this driver: another run, or the end of its hold, took it over. */
export class OrganizationMoveLostError extends Error {
  readonly code = "organization_move_lost";

  constructor({ organizationId, number }: { organizationId: string; number: number }) {
    super(
      `The move of "${organizationId}" is no longer number ${number} in time: its hold ran out or another run took it over. Nothing was switched`,
    );
    this.name = "OrganizationMoveLostError";
  }
}

export class OrganizationMoveLedger {
  protected constructor(
    protected readonly options: {
      prisma: OrganizationMoveClient;
      organizationId: string;
      label: string;
      rosterTable: string;
      members: readonly string[];
    },
  ) {}

  static create(options: {
    prisma: OrganizationMoveClient;
    organizationId: string;
    /** The label of the staged route the organization moves to or back from. */
    label: string;
    /** The serving roster's qualified, quoted name: it is in the upgrade ledger's own schema. */
    rosterTable: string;
    /** Of a placement, whose id `organizationId` then is: the group that moves. */
    members?: readonly string[];
  }): OrganizationMoveLedger {
    return new OrganizationMoveLedger({ ...options, members: options.members ?? [] });
  }

  async read(): Promise<OrganizationMoveRecord> {
    const rows = await this.options.prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT COALESCE(m."number", 0) AS "number", COALESCE(m."phase", 'open') AS "phase",
             m."writeDatabase", m."writeRole", m."direction", m."copiedSince", m."note",
             CASE WHEN m."note" = ${SWITCHED} AND m."copiedSince" IS NULL
               AND m."label" = ${this.options.label} THEN m."updatedAt" END AS "switchedAt",
             o."privateClickHouseLabel" AS "recordedLabel"
      FROM "Organization" o
      LEFT JOIN "ClickHouseServerMove" m ON m."organizationId" = ${this.options.organizationId}
      WHERE o."id" = ${this.options.organizationId}
    `);
    return recordSchema.parse(rows[0]);
  }

  /** The database's own time, which `copiedSince` and every deadline are compared with. */
  async now(): Promise<Instant> {
    const rows = await this.options.prisma.$queryRaw<unknown[]>(
      Prisma.sql`${OWN_ROW} SELECT ${DATABASE_NOW} AS "now"`,
    );
    return nowSchema.parse(rows[0]).now;
  }

  /** Sends the organization's writes through the move's own way from the next number on. */
  async prepare({
    from,
    direction,
    way: { writeDatabase, writeRole, returnRole },
  }: {
    from: OrganizationMoveRecord;
    direction: OrganizationMoveDirection;
    way: OrganizationMoveWay;
  }): Promise<number> {
    const { organizationId, label, members } = this.options;
    const number = from.number + 1;
    // A full copy serves one direction: the way back begins with a copy of its own.
    const continued = from.direction === direction ? from.copiedSince : null;
    const copiedSince = continued === null ? null : toDate(continued);
    const changed = await this.options.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "ClickHouseServerMove"
        ("organizationId", "label", "number", "phase", "writeDatabase", "writeRole", "returnRole",
         "direction", "copiedSince", "members", "createdAt", "updatedAt")
      VALUES (${organizationId}, ${label}, ${number}, 'open', ${writeDatabase}, ${writeRole},
              ${returnRole}, ${direction}, ${copiedSince}, ${[...members]}::text[], ${DATABASE_NOW},
              ${DATABASE_NOW})
      ON CONFLICT ("organizationId") DO UPDATE
      SET "label" = EXCLUDED."label", "number" = EXCLUDED."number", "phase" = 'open',
          "writeDatabase" = EXCLUDED."writeDatabase", "writeRole" = EXCLUDED."writeRole",
          "returnRole" = EXCLUDED."returnRole", "direction" = EXCLUDED."direction",
          "copiedSince" = EXCLUDED."copiedSince", "members" = EXCLUDED."members",
          "heldSince" = NULL, "heldUntil" = NULL, "note" = NULL, "updatedAt" = ${DATABASE_NOW}
      WHERE "ClickHouseServerMove"."number" = ${from.number}
        AND "ClickHouseServerMove"."phase" = 'open'
    `);
    if (changed === 0) throw new OrganizationMoveLostError({ organizationId, number: from.number });
    return number;
  }

  /** Records that every row written before `since` is on the other server. */
  async recordCopied({
    direction,
    since,
  }: {
    direction: OrganizationMoveDirection;
    since: Instant;
  }): Promise<void> {
    const { organizationId, label, members } = this.options;
    await this.options.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "ClickHouseServerMove"
        ("organizationId", "label", "number", "phase", "direction", "copiedSince", "members",
         "createdAt", "updatedAt")
      VALUES (${organizationId}, ${label}, 0, 'open', ${direction}, ${toDate(since)},
              ${[...members]}::text[], ${DATABASE_NOW}, ${DATABASE_NOW})
      ON CONFLICT ("organizationId") DO UPDATE
      SET "copiedSince" = EXCLUDED."copiedSince", "direction" = EXCLUDED."direction",
          "members" = EXCLUDED."members", "updatedAt" = ${DATABASE_NOW}
    `);
  }

  /** Holds the organization's writes for `forMs`, unless the driver renews it in time. */
  async hold({ number, forMs }: { number: number; forMs: number }): Promise<number> {
    const changed = await this.options.prisma.$executeRaw(Prisma.sql`
      UPDATE "ClickHouseServerMove"
      SET "number" = "number" + 1, "phase" = 'held', "heldSince" = ${DATABASE_NOW},
          "heldUntil" = ${after({ ms: forMs })}, "updatedAt" = ${DATABASE_NOW}
      WHERE "organizationId" = ${this.options.organizationId} AND "number" = ${number}
        AND "phase" = 'open' AND COALESCE("writeDatabase", "returnRole") IS NOT NULL
    `);
    if (changed === 0) throw this.lost({ number });
    return number + 1;
  }

  /** Renews a hold that has not run out, never past `maxMs` from when it began. */
  async renew({
    number,
    forMs,
    maxMs,
  }: {
    number: number;
    forMs: number;
    maxMs: number;
  }): Promise<void> {
    const changed = await this.options.prisma.$executeRaw(Prisma.sql`
      UPDATE "ClickHouseServerMove"
      SET "heldUntil" = LEAST(${after({ ms: forMs })},
                              "heldSince" + (${maxMs}::double precision * interval '1 millisecond'))
      WHERE "organizationId" = ${this.options.organizationId} AND "number" = ${number}
        AND "phase" = 'held' AND "heldUntil" > ${DATABASE_NOW}
    `);
    if (changed === 0) throw this.lost({ number });
  }

  /**
   * The switch: one transaction that holds the move's row, sees every process follow it and the
   * hold still in time, records the label and opens the writes, or changes nothing. A process
   * that starts later reads the switched record; one that only starts to serve is seen here.
   */
  flip({ label, ...asked }: FlipRequest): Promise<Flipped> {
    const { organizationId } = this.options;
    return this.flipWith({
      ...asked,
      othersKeepRole: false,
      recordLabel: async (client) => {
        await client.$executeRaw(Prisma.sql`
          ${OWN_ROW}
          UPDATE "Organization" SET "privateClickHouseLabel" = ${label} WHERE "id" = ${organizationId}
        `);
      },
    });
  }

  /**
   * The switch with labels of the caller's own. `othersKeepRole` leaves the role that organizations
   * outside the move write with, until the server takes writes without one again.
   */
  async flipWith({
    number,
    preparedNumber,
    goneAfterMs,
    othersKeepRole,
    recordLabel,
  }: Omit<FlipRequest, "label"> & {
    othersKeepRole: boolean;
    recordLabel: (client: OrganizationMoveRows) => Promise<void>;
  }): Promise<Flipped> {
    const { organizationId, rosterTable } = this.options;
    return this.options.prisma.$transaction(async (client) => {
      await client.$executeRaw(
        Prisma.sql`${OWN_ROW} SELECT set_config('lock_timeout', ${String(FLIP_LOCK_WITHIN_MS)}, true)`,
      );
      const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
        SELECT (EXTRACT(EPOCH FROM (${DATABASE_CLOCK} - "heldSince")) * 1000)::double precision
                 AS "heldForMs"
        FROM "ClickHouseServerMove"
        WHERE "organizationId" = ${organizationId} AND "number" = ${number}
          AND "phase" = 'held' AND "heldUntil" > ${DATABASE_CLOCK}
        FOR UPDATE
      `);
      if (rows.length === 0) throw this.lost({ number });
      const { heldForMs } = heldSchema.parse(rows[0]);
      const followers = await followersOf({
        client,
        rosterTable,
        organizationId,
        number: preparedNumber,
        goneAfterMs,
      });
      const notFollowing = unableToFollow({ followers });
      if (notFollowing.length > 0) return { heldForMs, notFollowing };
      await recordLabel(client);
      const changed = await client.$executeRaw(Prisma.sql`
        UPDATE "ClickHouseServerMove"
        SET "number" = "number" + 1, "phase" = 'open', "writeDatabase" = NULL,
            "writeRole" = CASE WHEN ${othersKeepRole} THEN "returnRole" END,
            "returnRole" = NULL, "direction" = NULL, "copiedSince" = NULL, "heldSince" = NULL,
            "heldUntil" = NULL, "note" = ${SWITCHED}, "updatedAt" = ${DATABASE_NOW}
        WHERE "organizationId" = ${organizationId} AND "number" = ${number}
          AND "phase" = 'held' AND "heldUntil" > ${DATABASE_CLOCK}
      `);
      // The label's row can be waited for until the hold ran out: this takes the label back too.
      if (changed === 0) throw this.lost({ number });
      return { heldForMs, notFollowing: [] };
    });
  }

  /** Opens the organization again where it is served now; a switched move stays switched. */
  async undo({ note }: { note: string }): Promise<boolean> {
    const changed = await this.options.prisma.$executeRaw(Prisma.sql`
      UPDATE "ClickHouseServerMove"
      SET "number" = "number" + 1, "phase" = 'open', "writeDatabase" = NULL, "writeRole" = NULL,
          "returnRole" = NULL, "heldSince" = NULL, "heldUntil" = NULL, "note" = ${note},
          "updatedAt" = ${DATABASE_NOW}
      WHERE "organizationId" = ${this.options.organizationId}
        AND ("phase" = 'held' OR COALESCE("writeDatabase", "writeRole") IS NOT NULL)
    `);
    return changed > 0;
  }

  /** Every process of the roster that may still write, against the number it should follow. */
  followers({
    number,
    goneAfterMs,
  }: {
    number: number;
    goneAfterMs: number;
  }): Promise<readonly MoveFollower[]> {
    const { prisma: client, organizationId, rosterTable } = this.options;
    return followersOf({ client, rosterTable, organizationId, number, goneAfterMs });
  }

  private lost({ number }: { number: number }): OrganizationMoveLostError {
    return new OrganizationMoveLostError({ organizationId: this.options.organizationId, number });
  }
}

/**
 * The processes that may write to the old server. One that started after the move was prepared,
 * from an image and a role that others follow with, reads the record before its first write.
 */
function unableToFollow({
  followers,
}: {
  followers: readonly MoveFollower[];
}): readonly MoveFollower[] {
  const kindOf = ({ image, role }: MoveFollower) => `${role} ${image}`;
  const able = new Set(followers.filter(({ state }) => state === "follows").map(kindOf));
  return followers.filter((each) => each.state !== "follows" && !able.has(kindOf(each)));
}

/** The database's clock is no tenant's, and an organization's own row is found by its `id`. */
export const OWN_ROW = skipTenantCheck({ SKIP_TENANT_CHECK: true });

/** The time a statement runs at, where a transaction's own `now()` is when it began. */
const DATABASE_CLOCK = Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')`;

function after({ ms }: { ms: number }) {
  return Prisma.sql`${DATABASE_NOW} + (${ms}::double precision * interval '1 millisecond')`;
}

/**
 * The roster's processes heard of within `goneAfterMs`. One silent for longer is dead: it could
 * neither pass a liveness probe nor keep a write open for that time.
 */
async function followersOf({
  client,
  rosterTable,
  organizationId,
  number,
  goneAfterMs,
}: {
  client: OrganizationMoveRows;
  rosterTable: string;
  organizationId: string;
  number: number;
  goneAfterMs: number;
}): Promise<readonly MoveFollower[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    SELECT s."process_id" AS "processId", s."role", s."image",
           COALESCE(r."number" >= ${number} AND r."earlierWrites" = 0, FALSE) AS "isFollowing",
           (EXTRACT(EPOCH FROM (${DATABASE_CLOCK} - s."heartbeat_at")) * 1000)::double precision
             AS "silentForMs"
    FROM ${Prisma.raw(rosterTable)} s
    LEFT JOIN "ClickHouseServerMoveReport" r
      ON r."processId" = s."process_id" AND r."organizationId" = ${organizationId}
    WHERE s."heartbeat_at" >= ${DATABASE_CLOCK}
            - (${goneAfterMs}::double precision * interval '1 millisecond')
    ORDER BY s."process_id"
  `);
  return z
    .array(followerSchema)
    .parse(rows)
    .map(({ isFollowing, silentForMs, ...process }) => {
      const quiet = silentForMs > SILENT_AFTER_MS ? "silent" : "behind";
      return { ...process, silentForMs, state: isFollowing ? "follows" : quiet };
    });
}
