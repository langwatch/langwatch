/**
 * Which organizations a group that moves to a placement may take: the approved ones, less those
 * that an operator holds and those that an agreement or a server of their own keeps.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import { OWN_ROW, SWITCHED } from "./organization-move-ledger.ts";
import type { OrganizationMoveRows } from "./organization-move-records.ts";

const idsSchema = z
  .array(z.object({ id: z.string() }))
  .transform((rows) => rows.map(({ id }) => id));
const refusedSchema = z.array(
  z.object({ id: z.string(), refusal: z.enum(["unknown", "held", "not_approved", "kept"]) }),
);
const countsSchema = z.tuple([
  z.object({ approved: z.number(), held: z.number(), both: z.number(), mayMove: z.number() }),
]);
const changeSchema = z.tuple([
  z.object({ known: z.number(), changed: z.number(), unchanged: z.number() }),
]);

/** What an operator decided of an organization: `held` wins over `approved`. */
export type PlacementDecision = "approved" | "held";

const REFUSALS = {
  unknown: "there is no such organization",
  held: "it is on the list of those that stay",
  not_approved: "it is not on the approved list",
  kept: "it has a plan, a licence, or a server or storage of its own",
} as const;

/** An organization that may not move, and why, in words for the operator. */
export interface RefusedOrganization {
  readonly id: string;
  readonly reason: string;
}

const decided = (decision: PlacementDecision) => Prisma.sql`EXISTS (
  SELECT 1 FROM "ClickHousePlacementDecision" d
  WHERE d."organizationId" = o."id" AND d."decision" = ${decision})`;

/**
 * An organization that no agreement and no server keeps where it is: a customer's own
 * organization, on the shared server, with no licence, no subscription but cancelled ones, and no
 * storage of its own.
 */
const IS_FREE = Prisma.sql`
  o."kind" = 'customer' AND o."privateClickHouseLabel" IS NULL AND o."privateS3Label" IS NULL
  AND COALESCE(o."license", '') = '' AND NOT o."selfHostedCustomer"
  AND NOT EXISTS (
    SELECT 1 FROM "Subscription" s WHERE s."organizationId" = o."id" AND s."status" <> 'CANCELLED')
  AND NOT EXISTS (SELECT 1 FROM "OrganizationLicense" l WHERE l."organizationId" = o."id")
`;

const MAY_MOVE = Prisma.sql`${IS_FREE} AND ${decided("approved")} AND NOT ${decided("held")}`;

/** The organizations of these that may not move out now; empty where every one may. */
export async function refusedToMove({
  client,
  organizationIds,
}: {
  client: OrganizationMoveRows;
  organizationIds: readonly string[];
}): Promise<readonly RefusedOrganization[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT asked."id", CASE
      WHEN o."id" IS NULL THEN 'unknown'
      WHEN ${decided("held")} THEN 'held'
      WHEN NOT ${decided("approved")} THEN 'not_approved'
      ELSE 'kept' END AS "refusal"
    FROM unnest(${[...organizationIds]}::text[]) AS asked("id")
    LEFT JOIN "Organization" o ON o."id" = asked."id"
    WHERE o."id" IS NULL OR NOT (${MAY_MOVE})
    ORDER BY asked."id"
  `);
  return refusedSchema.parse(rows).map(({ id, refusal }) => ({ id, reason: REFUSALS[refusal] }));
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

/** How many organizations are on each list, on both, and how many of them a group may take now. */
export async function countPlacementDecisions({
  client,
}: {
  client: OrganizationMoveRows;
}): Promise<{ approved: number; held: number; both: number; mayMove: number }> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT count(*) FILTER (WHERE l."isApproved")::int AS "approved",
           count(*) FILTER (WHERE l."isHeld")::int AS "held",
           count(*) FILTER (WHERE l."isApproved" AND l."isHeld")::int AS "both",
           (SELECT count(*)::int FROM "Organization" o WHERE ${MAY_MOVE}) AS "mayMove"
    FROM (SELECT bool_or("decision" = 'approved') AS "isApproved",
                 bool_or("decision" = 'held') AS "isHeld"
          FROM "ClickHousePlacementDecision" GROUP BY "organizationId") l
  `);
  return countsSchema.parse(rows)[0];
}

/** A change of one list; `isPlan` counts what it would do and writes nothing. */
export interface PlacementDecisionRequest {
  readonly organizationIds: readonly string[];
  readonly decision: PlacementDecision;
  readonly action: "add" | "remove";
  readonly reason: string;
  readonly isPlan: boolean;
}

/** What a change of a list did, in numbers of organizations. */
export interface PlacementDecisionChange {
  /** Those of the ids that are organizations; no other id is written. */
  readonly known: number;
  readonly changed: number;
  /** Already as asked. */
  readonly unchanged: number;
}

/** Puts organizations on one list or takes them off it: every id asked for, or none. */
export async function changePlacementDecisions({
  client,
  request: { organizationIds, decision, action, reason, isPlan },
}: {
  client: OrganizationMoveRows;
  request: PlacementDecisionRequest;
}): Promise<PlacementDecisionChange> {
  const isAdded = action === "add";
  const written = isAdded
    ? Prisma.sql`
      INSERT INTO "ClickHousePlacementDecision" ("organizationId", "decision", "reason")
      SELECT "id", ${decision}, ${reason} FROM known WHERE NOT ${isPlan} ON CONFLICT DO NOTHING`
    : Prisma.sql`
      DELETE FROM "ClickHousePlacementDecision" d USING known
      WHERE d."organizationId" = known."id" AND d."decision" = ${decision} AND NOT ${isPlan}`;
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    WITH known AS (
      SELECT o."id", ${decided(decision)} AS "isOn"
      FROM unnest(${[...organizationIds]}::text[]) AS asked("id")
      JOIN "Organization" o ON o."id" = asked."id"
    ), written AS (${written})
    SELECT count(*)::int AS "known",
           count(*) FILTER (WHERE "isOn" <> ${isAdded})::int AS "changed",
           count(*) FILTER (WHERE "isOn" = ${isAdded})::int AS "unchanged"
    FROM known
  `);
  return changeSchema.parse(rows)[0];
}
