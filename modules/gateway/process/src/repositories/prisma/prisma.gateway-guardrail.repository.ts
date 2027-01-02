import {
  type ArchiveGatewayGuardrailInput,
  type GatewayAttachedGuardrail,
  GatewayGuardrailChangedError,
  type GatewayGuardrailResource,
  type GatewayGuardrailBundleEntry,
  type GatewayGuardrailDirection,
  type GatewayGuardrailDirectionCount,
  type GatewayGuardrailVariables,
  gatewayGuardrailVariablesSchema,
} from "@langwatch/gateway-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { GatewayGuardrail, Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, nowInstant, toDate } from "@langwatch/time";

import { guardrailReadsRequest } from "../../rules/gateway-guardrail-variables.rules.ts";
import { editedAt } from "../../rules/gateway-guardrails-version.rules.ts";
import {
  GatewayGuardrailRepository,
  type GatewayGuardrailCheckRow,
  type GatewayGuardrailCreateRow,
  type GatewayGuardrailUpdateRow,
} from "../gateway-guardrail.repository.ts";
import type { GatewayPersistenceTransaction } from "../gateway-transaction.repository.ts";

/**
 * The client slice the guardrail catalogue binds to, named here so the
 * composition adapter can state what it needs without importing it directly.
 */
export type GatewayGuardrailDatabase = Pick<PrismaClient, "gatewayGuardrail" | "$queryRaw"> & {
  $transaction<Result>(work: (client: GuardrailTransaction) => Promise<Result>): Promise<Result>;
};
type GuardrailTransaction = Pick<Prisma.TransactionClient, "gatewayGuardrail" | "$queryRaw">;

/** Private Prisma mapping for Gateway's project-scoped guardrail catalogue. */
export class PrismaGatewayGuardrailRepository extends GatewayGuardrailRepository {
  static create(database: GatewayGuardrailDatabase): PrismaGatewayGuardrailRepository {
    return new PrismaGatewayGuardrailRepository(database);
  }

  private constructor(private readonly database: GatewayGuardrailDatabase) {
    super();
  }

  async findRunnableForCheck({
    projectId,
    ids,
    direction,
  }: {
    projectId: string;
    ids: string[];
    direction: GatewayGuardrailDirection;
  }): Promise<GatewayGuardrailCheckRow[]> {
    const rows = await this.database.gatewayGuardrail.findMany({
      where: { id: { in: ids }, projectId, archivedAt: null, direction },
      select: {
        id: true,
        name: true,
        evaluatorId: true,
        evaluatorLabel: true,
        variables: true,
        usesMonitor: true,
        failureMode: true,
      },
    });
    return rows.map((row) => ({ ...row, ...storedVariables(row) }));
  }

  async findAll(projectId: string): Promise<GatewayGuardrailResource[]> {
    const rows = await this.database.gatewayGuardrail.findMany({
      where: { projectId, archivedAt: null },
      orderBy: [{ direction: "asc" }, { name: "asc" }],
    });
    return rows.map(toResource);
  }

  async findBundleEntries(projectId: string): Promise<GatewayGuardrailBundleEntry[]> {
    const rows = await this.database.gatewayGuardrail.findMany({
      where: { projectId, archivedAt: null },
      include: { evaluator: { select: { slug: true } } },
      orderBy: [{ direction: "asc" }, { name: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      evaluatorId: row.evaluatorId,
      evaluatorSlug: row.evaluator?.slug ?? null,
      direction: guardrailDirectionOf(row.direction),
      failureMode: row.failureMode === "FAIL_OPEN" ? "fail_open" : "fail_closed",
      readsRequest: guardrailReadsRequest({ ...row, ...storedVariables(row) }),
    }));
  }

  findAttached({
    evaluatorIds,
    now,
  }: {
    evaluatorIds: readonly string[];
    now: Instant;
  }): Promise<GatewayAttachedGuardrail[]> {
    return this.database.$queryRaw<GatewayAttachedGuardrail[]>`
      SELECT g."projectId", g."evaluatorId", g."evaluatorLabel", g."usesMonitor"
      FROM "GatewayGuardrail" g
      WHERE g."archivedAt" IS NULL
        AND g."evaluatorId" = ANY(${[...evaluatorIds]}::text[])
        AND (g."projectId", g."id") IN (
          SELECT k."traceProjectId", attached."id" #>> '{}'
          FROM "VirtualKey" k
          CROSS JOIN LATERAL jsonb_path_query(
            k."config", '$.guardrailAttachments[*].guardrailIds[*]'
          ) AS attached("id")
          WHERE k."status" = 'ACTIVE'
            AND (k."expiresAt" IS NULL OR k."expiresAt" > ${toDate(now)})
        )
      ${skipTenantCheck({
        // Staff read which projects run a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  findDirectionCounts({ now }: { now: Instant }): Promise<GatewayGuardrailDirectionCount[]> {
    return this.database.$queryRaw<GatewayGuardrailDirectionCount[]>`
      WITH attached AS (
        SELECT k."id" AS key_id,
               k."status" = 'ACTIVE'
                 AND (k."expiresAt" IS NULL OR k."expiresAt" > ${toDate(now)}) AS active,
               k."organizationId" AS organization_id,
               bool_or(stored.item ->> 'direction' = lower(g."direction"::text)) AS in_own_direction
        FROM "VirtualKey" k
        CROSS JOIN LATERAL jsonb_path_query(
          k."config", '$.guardrailAttachments[*]'
        ) AS stored(item)
        CROSS JOIN LATERAL jsonb_path_query(stored.item, '$.guardrailIds[*]') AS listed("id")
        JOIN "GatewayGuardrail" g
          ON g."id" = listed."id" #>> '{}'
         AND g."projectId" = k."traceProjectId"
         AND g."archivedAt" IS NULL
        WHERE k."status" <> 'REVOKED'
        GROUP BY k."id", k."status", k."expiresAt", k."organizationId", g."id"
      )
      SELECT organization_id AS "organizationId",
             (count(DISTINCT key_id) FILTER (WHERE active))::int AS "keysWithGuardrail",
             (count(DISTINCT key_id) FILTER (WHERE active AND NOT in_own_direction))::int
               AS "keysThatDiffer",
             (count(DISTINCT key_id) FILTER (WHERE NOT active AND NOT in_own_direction))::int
               AS "inactiveKeysThatDiffer"
      FROM attached
      GROUP BY organization_id
      ORDER BY organization_id
      ${skipTenantCheck({
        // Staff count the keys whose stored direction differs, over every organization (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async findById({
    id,
    projectId,
  }: {
    id: string;
    projectId: string;
  }): Promise<GatewayGuardrailResource | null> {
    const row = await this.database.gatewayGuardrail.findFirst({
      where: { id, projectId, archivedAt: null },
    });
    return row ? toResource(row) : null;
  }

  async create(input: GatewayGuardrailCreateRow): Promise<GatewayGuardrailResource> {
    const row = await this.database.gatewayGuardrail.create({
      data: {
        projectId: input.projectId,
        name: input.name,
        description: input.description ?? null,
        evaluatorId: input.evaluatorId,
        evaluatorLabel: input.evaluatorLabel,
        ...(input.variables ? { variables: input.variables } : {}),
        usesMonitor: input.usesMonitor,
        direction: input.direction,
        failureMode: input.failureMode ?? "FAIL_CLOSED",
        createdById: input.actorUserId,
        updatedById: input.actorUserId,
      },
    });
    return toResource(row);
  }

  async update(
    input: GatewayGuardrailUpdateRow,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayGuardrailResource> {
    if (!transaction) return this.database.$transaction((opened) => this.update(input, opened));

    const { id, projectId, readAt } = input;
    const client = transaction as Prisma.TransactionClient;
    // Locked first, so of two edits that read the same row the second sees the first one's write.
    await client.$queryRaw`
      SELECT "id" FROM "GatewayGuardrail"
       WHERE "projectId" = ${projectId} AND "id" = ${id} FOR UPDATE
    `;
    const unchanged = await client.gatewayGuardrail.findFirst({
      where: { id, projectId, archivedAt: null, updatedAt: toDate(readAt) },
      select: { id: true },
    });
    if (!unchanged) throw new GatewayGuardrailChangedError();

    const row = await client.gatewayGuardrail.update({
      where: { id, projectId },
      data: {
        name: input.name,
        description: input.description,
        evaluatorId: input.evaluatorId,
        evaluatorLabel: input.evaluatorLabel,
        variables: input.variables,
        direction: input.direction,
        failureMode: input.failureMode,
        updatedById: input.actorUserId,
        updatedAt: toDate(editedAt({ readAt })),
      },
    });
    return toResource(row);
  }

  async archive(
    input: ArchiveGatewayGuardrailInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<void> {
    const client = (transaction as Prisma.TransactionClient | undefined) ?? this.database;
    await client.gatewayGuardrail.update({
      where: { id: input.id, projectId: input.projectId },
      data: { archivedAt: toDate(nowInstant()), updatedById: input.actorUserId },
    });
  }
}

function toResource(row: GatewayGuardrail): GatewayGuardrailResource {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    evaluatorId: row.evaluatorId,
    evaluatorLabel: row.evaluatorLabel,
    ...storedVariables(row),
    usesMonitor: row.usesMonitor,
    direction: row.direction,
    failureMode: row.failureMode,
    createdById: row.createdById,
    updatedById: row.updatedById,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function storedVariables(row: Pick<GatewayGuardrail, "variables">): {
  variables: GatewayGuardrailVariables | null;
} {
  const parsed = gatewayGuardrailVariablesSchema.safeParse(row.variables);
  return { variables: parsed.success ? parsed.data : null };
}

function guardrailDirectionOf(direction: string) {
  if (direction === "PRE") return "pre";
  return direction === "POST" ? "post" : "stream_chunk";
}
