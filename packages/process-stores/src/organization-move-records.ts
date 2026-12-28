/**
 * Postgres's record of the organizations that move between ClickHouse servers, as a serving
 * process reads it and reports to it. Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import {
  type OrganizationMoveReport,
  type OrganizationMoveState,
  PLACEMENT_ID_PREFIX,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";
import { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

export interface OrganizationMoveRecords {
  /**
   * One answer for all, read in one statement, so a label and its move are of one moment. A hold
   * past its time is opened again first: its driver is gone, and any reader may end it.
   */
  read(input: { organizationIds: readonly string[] }): Promise<readonly OrganizationMoveState[]>;
  report(input: { processId: string; report: OrganizationMoveReport }): Promise<void>;
}

/** The two raw statements the records need, which a `PrismaClient` answers as it is. */
export type OrganizationMoveRows = {
  $queryRaw<Row>(query: Prisma.Sql): PromiseLike<Row>;
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
};

/** Every time a move's rows hold or compare is the database's, in UTC, never a process's own. */
export const DATABASE_NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

const moveRowSchema = z.object({
  organizationId: z.string(),
  number: z.number().int(),
  phase: z.enum(["open", "held"]),
  writeDatabase: z.string().nullable(),
  writeRole: z.string().nullable(),
  returnRole: z.string().nullable(),
  recordedLabel: z.string().nullable(),
  members: z.array(z.string()),
  isExpired: z.boolean(),
});
type MoveRow = z.infer<typeof moveRowSchema>;

const logger = createLogger("langwatch:clickhouse:organization-moves");

async function readMoves({
  prisma,
  organizationIds,
}: {
  prisma: OrganizationMoveRows;
  organizationIds: readonly string[];
}): Promise<MoveRow[]> {
  const rows = await prisma.$queryRaw<unknown[]>(Prisma.sql`
    SELECT asked."id" AS "organizationId",
           COALESCE(m."number", 0) AS "number",
           COALESCE(m."phase", 'open') AS "phase",
           m."writeDatabase" AS "writeDatabase", m."writeRole" AS "writeRole",
           m."returnRole" AS "returnRole",
           o."privateClickHouseLabel" AS "recordedLabel",
           COALESCE(m."members", '{}') AS "members",
           COALESCE(m."phase" = 'held' AND m."heldUntil" < ${DATABASE_NOW}, FALSE) AS "isExpired"
    FROM unnest(ARRAY[${Prisma.join([...organizationIds])}]::text[]) AS asked("id")
    LEFT JOIN "Organization" o ON o."id" = asked."id"
    LEFT JOIN "ClickHouseServerMove" m
      ON m."organizationId" = asked."id"
        AND m."organizationId" IN (${Prisma.join([...organizationIds])})
    WHERE o."id" IS NOT NULL OR starts_with(asked."id", ${PLACEMENT_ID_PREFIX})
  `);
  return z.array(moveRowSchema).parse(rows);
}

/**
 * Opens an organization again on the server that serves it, once its hold ran out: on a managed
 * one with the role kept for this. The switch needs the same row held and in time, so of the two
 * exactly one happens.
 */
async function reopenExpired({
  prisma,
  move,
}: {
  prisma: OrganizationMoveRows;
  move: MoveRow;
}): Promise<void> {
  const reopened = await prisma.$executeRaw(Prisma.sql`
    UPDATE "ClickHouseServerMove"
    SET "phase" = 'open', "writeDatabase" = NULL, "writeRole" = "returnRole",
        "returnRole" = NULL, "number" = "number" + 1,
        "heldSince" = NULL, "heldUntil" = NULL, "updatedAt" = ${DATABASE_NOW},
        "note" = 'The hold ran out before the switch: opened again where it was'
    WHERE "organizationId" = ${move.organizationId} AND "number" = ${move.number}
      AND "phase" = 'held' AND "heldUntil" < ${DATABASE_NOW}
  `);
  if (reopened === 0) return;
  logger.warn(
    { organizationId: move.organizationId, number: move.number },
    "The driver of a ClickHouse move stopped during its hold; writes run again on the old server",
  );
}

function stateOf({ isExpired: _isExpired, ...state }: MoveRow): OrganizationMoveState {
  return state;
}

export function prismaOrganizationMoveRecords(prisma: OrganizationMoveRows) {
  const records: OrganizationMoveRecords = {
    async read({ organizationIds }) {
      if (organizationIds.length === 0) return [];
      const moves = await readMoves({ prisma, organizationIds });
      const expired = moves.filter((move) => move.isExpired);
      if (expired.length === 0) return moves.map(stateOf);
      for (const move of expired) await reopenExpired({ prisma, move });
      return (await readMoves({ prisma, organizationIds })).map(stateOf);
    },

    async report({ processId, report }) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "ClickHouseServerMoveReport"
          ("organizationId", "processId", "number", "earlierWrites", "reportedAt")
        VALUES (${report.organizationId}, ${processId}, ${report.number}, ${report.earlierWrites},
          ${DATABASE_NOW})
        ON CONFLICT ("organizationId", "processId") DO UPDATE
        SET "number" = EXCLUDED."number",
            "earlierWrites" = EXCLUDED."earlierWrites",
            "reportedAt" = EXCLUDED."reportedAt"
      `);
    },
  };
  return records;
}
