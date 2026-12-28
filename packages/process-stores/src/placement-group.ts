/**
 * Which organizations a group that moves to a placement may take: the approved ones, less those
 * that an operator holds and those that an agreement or a server of their own keeps.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { PLACEMENT_ID_PREFIX } from "@langwatch/clickhouse-client";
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
const switchesSchema = z
  .array(z.object({ members: z.array(z.string()) }))
  .transform((rows) => rows.map(({ members }) => members));
const countsSchema = z.tuple([
  z.object({
    approved: z.number(),
    held: z.number(),
    both: z.number(),
    heldThere: z.number(),
    mayMove: z.number(),
  }),
]);
type PlacementDecisionCounts = z.output<typeof countsSchema>[0];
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

/** Those of these organizations without a record of a switch to or from this placement. */
export async function organizationsWithoutSwitch({
  client,
  placementId,
  organizationIds,
}: {
  client: OrganizationMoveRows;
  placementId: string;
  organizationIds: readonly string[];
}): Promise<readonly string[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT asked."id" FROM unnest(${[...organizationIds]}::text[]) AS asked("id")
    WHERE NOT EXISTS (
      SELECT 1 FROM "ClickHouseServerMove" m WHERE m."organizationId" = asked."id"
        AND m."label" = ${placementId} AND m."note" = ${SWITCHED})
    ORDER BY asked."id"
  `);
  return idsSchema.parse(rows);
}

/**
 * These organizations by the switch that each last moved with, the earliest first. A delete of the
 * app is known by the time of a switch, so each switch is handled by itself.
 */
export async function membersOfEachSwitch({
  client,
  placementId,
  organizationIds,
}: {
  client: OrganizationMoveRows;
  placementId: string;
  organizationIds: readonly string[];
}): Promise<readonly (readonly string[])[]> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT array_agg(m."organizationId" ORDER BY m."organizationId") AS "members"
    FROM "ClickHouseServerMove" m
    WHERE m."organizationId" = ANY (${[...organizationIds]}::text[])
      AND m."label" = ${placementId} AND m."note" = ${SWITCHED}
    GROUP BY m."updatedAt" ORDER BY m."updatedAt"
  `);
  return switchesSchema.parse(rows);
}

/** Organizations on each list and on both, held ones a placement serves, and those free to move. */
export async function countPlacementDecisions({
  client,
}: {
  client: OrganizationMoveRows;
}): Promise<PlacementDecisionCounts> {
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    SELECT count(*) FILTER (WHERE l."isApproved")::int AS "approved",
           count(*) FILTER (WHERE l."isHeld")::int AS "held",
           count(*) FILTER (WHERE l."isApproved" AND l."isHeld")::int AS "both",
           (SELECT count(*)::int FROM "Organization" o WHERE ${decided("held")}
              AND starts_with(o."privateClickHouseLabel", ${PLACEMENT_ID_PREFIX})) AS "heldThere",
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

/**
 * Puts organizations on one list or takes them off it: every id asked for, or none. It locks them
 * as a group's switch does, so a hold is there before the switch reads the lists, or waits for it.
 * What changed is what this statement wrote, whatever another one wrote while it waited.
 */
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
      SELECT "id", ${decision}, ${reason} FROM known WHERE NOT ${isPlan}
      ON CONFLICT DO NOTHING RETURNING "organizationId"`
    : Prisma.sql`
      DELETE FROM "ClickHousePlacementDecision" d USING known
      WHERE d."organizationId" = known."id" AND d."decision" = ${decision} AND NOT ${isPlan}
      RETURNING d."organizationId"`;
  const changed = isPlan
    ? Prisma.sql`(count(*) FILTER (WHERE "isOn" <> ${isAdded}))::int`
    : Prisma.sql`(SELECT count(*) FROM written)::int`;
  const rows = await client.$queryRaw<unknown[]>(Prisma.sql`
    ${OWN_ROW}
    WITH known AS (
      SELECT o."id", ${decided(decision)} AS "isOn"
      FROM unnest(${[...organizationIds]}::text[]) AS asked("id")
      JOIN "Organization" o ON o."id" = asked."id"
      ORDER BY o."id" ${isPlan ? Prisma.empty : Prisma.sql`FOR NO KEY UPDATE OF o`}
    ), written AS (${written})
    SELECT count(*)::int AS "known",
           ${changed} AS "changed",
           count(*)::int - ${changed} AS "unchanged"
    FROM known
  `);
  return changeSchema.parse(rows)[0];
}
