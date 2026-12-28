/**
 * Which organizations a group that moves to a placement may take, and the list of those that stay.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import { OWN_ROW, SWITCHED } from "./organization-move-ledger.ts";
import type { OrganizationMoveRows } from "./organization-move-records.ts";

const idsSchema = z
  .array(z.object({ id: z.string() }))
  .transform((rows) => rows.map(({ id }) => id));
const countSchema = z.tuple([z.object({ count: z.number() })]);

/**
 * An organization that no agreement, no server and no hold keeps where it is: a customer's own
 * organization, on the shared server, with no licence, no subscription but cancelled ones, and no
 * storage of its own.
 */
const MAY_MOVE = Prisma.sql`
  o."kind" = 'customer' AND o."privateClickHouseLabel" IS NULL AND o."privateS3Label" IS NULL
  AND COALESCE(o."license", '') = '' AND NOT o."selfHostedCustomer"
  AND NOT EXISTS (
    SELECT 1 FROM "Subscription" s WHERE s."organizationId" = o."id" AND s."status" <> 'CANCELLED')
  AND NOT EXISTS (SELECT 1 FROM "OrganizationLicense" l WHERE l."organizationId" = o."id")
  AND NOT EXISTS (SELECT 1 FROM "ClickHousePlacementHold" h WHERE h."organizationId" = o."id")
`;

/** The organizations of these that may not move out now; empty where every one may. */
export async function refusedToMove({
  client,
  organizationIds,
}: {
  client: OrganizationMoveRows;
  organizationIds: readonly string[];
}): Promise<readonly string[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT asked."id" FROM unnest(${[...organizationIds]}::text[]) AS asked("id")
    LEFT JOIN "Organization" o ON o."id" = asked."id"
    WHERE o."id" IS NULL OR NOT (${MAY_MOVE})
    ORDER BY asked."id"
  `);
  return idsSchema.parse(rows);
}

/** The next organizations that may move out, read from Postgres as it is now. */
export async function organizationsThatMayMove({
  client,
  limit,
  except,
}: {
  client: OrganizationMoveRows;
  limit: number;
  /** Those with a route of their own, and those a run gave up. */
  except: readonly string[];
}): Promise<readonly string[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT o."id" FROM "Organization" o
    WHERE ${MAY_MOVE} AND o."id" <> ALL (${[...except]}::text[])
    ORDER BY o."id" LIMIT ${limit}
  `);
  return idsSchema.parse(rows);
}

/** The organizations that moved to a placement and are still on it, the last one to move first. */
export async function organizationsThatMovedTo({
  client,
  placementId,
  limit,
  except,
}: {
  client: OrganizationMoveRows;
  placementId: string;
  limit: number;
  except: readonly string[];
}): Promise<readonly string[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT o."id" FROM "Organization" o
    JOIN "ClickHouseServerMove" m ON m."organizationId" = o."id"
    WHERE o."privateClickHouseLabel" = ${placementId} AND m."label" = ${placementId}
      AND m."note" = ${SWITCHED} AND o."id" <> ALL (${[...except]}::text[])
    ORDER BY m."updatedAt" DESC, o."id" LIMIT ${limit}
  `);
  return idsSchema.parse(rows);
}

/** How many organizations are on the list of those that stay. */
export async function countHeldOrganizations({
  client,
}: {
  client: OrganizationMoveRows;
}): Promise<number> {
  const rows = await client.$queryRaw<unknown[]>(
    Prisma.sql`${OWN_ROW} SELECT count(*)::int AS "count" FROM "ClickHousePlacementHold"`,
  );
  return countSchema.parse(rows)[0].count;
}
