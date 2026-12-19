import {
  TriggerNotFoundError,
  type CreateTriggerCommand,
  type Trigger,
  type TriggerAction,
  type TriggerMatchPlan,
  type TriggerQueryMigration,
  type TriggerSummary,
  type UpdateTriggerCommand,
  type AutomationUsageCount,
} from "@langwatch/automation-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import type { AutomationClock } from "../automation.repositories.ts";
import {
  TriggerRepository,
  type ReportScheduleTarget,
  type TriggerJsonColumn,
  type TriggerJsonText,
  type TriggerJsonTextOutcome,
  type TriggerQueryMigrationExpected,
  type TriggerQueryMigrationWrite,
  type TriggerSecretCipher,
} from "../trigger.repository.ts";
import {
  ACTION_KIND_TEMPLATE_MARKER,
  mapTriggerRow,
  mapTriggerRows,
  isReadableTriggerRow,
  toStoredActionColumns,
  type StoredActionColumns,
} from "./prisma.trigger.mapper.ts";

function toPrismaJsonValue(value: unknown): Prisma.InputJsonValue | null {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => toPrismaJsonValue(entry));
  if (typeof value === "object") {
    const result: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) result[key] = toPrismaJsonValue(entry);
    }
    return result;
  }
  throw new Error("Automation action parameters must contain JSON values");
}

/** A plan is stored as jsonb; no plan is SQL NULL, never the JSON `null`. */
function toPrismaMatchPlan(
  plan: TriggerMatchPlan | null,
): Prisma.InputJsonObject | typeof Prisma.DbNull {
  return plan === null ? Prisma.DbNull : toPrismaJsonObject(plan);
}

/** No decision is SQL NULL, so the step's level check reads it as never checked. */
function toPrismaQueryMigration(
  migration: TriggerQueryMigration | null,
): Prisma.InputJsonObject | typeof Prisma.DbNull {
  return migration === null ? Prisma.DbNull : toPrismaJsonObject(migration);
}

function toPrismaJsonObject(value: Record<string, unknown>): Prisma.InputJsonObject {
  const result: Record<string, Prisma.InputJsonValue | null> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = toPrismaJsonValue(entry);
  }
  return result;
}

/**
 * Postgres's data-exception class (SQLSTATE 22xxx), which Prisma 7 raises for raw SQL as P2010
 * with the SQLSTATE on the driver adapter's cause: here, text the jsonb parser refuses.
 */
const dataExceptionSchema = z.object({
  meta: z.object({
    driverAdapterError: z.object({
      cause: z.object({ originalCode: z.string().regex(/^22[0-9A-Z]{3}$/) }),
    }),
  }),
});

function isDataException(error: unknown): boolean {
  return dataExceptionSchema.validate(error);
}

/**
 * Only what this repository touches, so composition names the slice it needs
 * rather than the whole generated client.
 */
type TriggerDatabase = Pick<PrismaClient, "trigger" | "triggerSent" | "$queryRaw" | "$executeRaw">;

export class PrismaTriggerRepository extends TriggerRepository {
  private constructor(
    private readonly database: TriggerDatabase,
    private readonly clock: AutomationClock,
    private readonly cipher: TriggerSecretCipher,
  ) {
    super();
  }
  static create(
    database: TriggerDatabase,
    clock: AutomationClock,
    cipher: TriggerSecretCipher,
  ): PrismaTriggerRepository {
    return new PrismaTriggerRepository(database, clock, cipher);
  }
  /** A process without the key holds a refusing cipher, so only this use refuses. */
  openSecret({ sealed }: { sealed: string }): string {
    return this.cipher.decrypt(sealed);
  }
  sealSecret({ plain }: { plain: string }): string {
    return this.cipher.encrypt(plain);
  }
  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AutomationUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [triggers, first] = await Promise.all([
      this.database.trigger.count({
        where: since === undefined ? scope : { ...scope, createdAt: { gte: new Date(since) } },
      }),
      this.database.trigger.findFirst({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    return { triggers, ...(first ? { firstTriggerAt: first.createdAt.getTime() } : {}) };
  }
  async findActiveForProject(projectId: string): Promise<TriggerSummary[]> {
    const rows = await this.database.trigger.findMany({
      where: { projectId, active: true, deleted: false },
    });
    return mapTriggerRows(rows);
  }
  async findActiveReportTargets(): Promise<ReportScheduleTarget[]> {
    return this.database.$queryRaw<ReportScheduleTarget[]>`
			SELECT "id", "projectId", "actionParams"
			FROM "Trigger"
			WHERE "triggerKind" = 'REPORT'
			  AND "active" = true
			  AND "deleted" = false
			${skipTenantCheck({
        // Report-schedule reconciliation cross-tenant sweep (worker boot)
        SKIP_TENANT_CHECK: true,
      })}
		`;
  }
  async findAllReportTargets(): Promise<ReportScheduleTarget[]> {
    return this.database.$queryRaw<ReportScheduleTarget[]>`
			SELECT "id", "projectId", "actionParams"
			FROM "Trigger"
			WHERE "triggerKind" = 'REPORT'
			  AND "deleted" = false
			${skipTenantCheck({
        // Operator scheduler cross-tenant listing (ops)
        SKIP_TENANT_CHECK: true,
      })}
		`;
  }
  async claimSend(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean> {
    const result = await this.database.triggerSent.createMany({
      data: [input],
      skipDuplicates: true,
    });
    return result.count === 1;
  }
  async isSendClaimed(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean> {
    return (
      (await this.database.triggerSent.findFirst({
        where: input,
        select: { id: true },
      })) !== null
    );
  }
  async eraseSendsOfTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<number> {
    if (traceIds.length === 0) return 0;
    const result = await this.database.triggerSent.deleteMany({
      where: { projectId, traceId: { in: [...traceIds] } },
    });
    return result.count;
  }
  async findClaimedTraceIds(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Set<string>> {
    if (input.traceIds.length === 0) return new Set();
    const rows = await this.database.triggerSent.findMany({
      where: {
        triggerId: input.triggerId,
        projectId: input.projectId,
        traceId: { in: input.traceIds },
      },
      select: { traceId: true },
    });
    return new Set(
      rows.flatMap((row: unknown) => {
        const id = (row as { traceId?: unknown }).traceId;
        return typeof id === "string" ? [id] : [];
      }),
    );
  }
  async updateLastRunAt(input: { triggerId: string; projectId: string }): Promise<void> {
    await this.database.trigger.update({
      where: { id: input.triggerId, projectId: input.projectId },
      data: { lastRunAt: this.clock.now().epochMilliseconds },
    });
  }
  async findByIdOrThrow(input: { triggerId: string; projectId: string }): Promise<Trigger> {
    const row = await this.database.trigger.findFirst({
      where: { id: input.triggerId, projectId: input.projectId },
    });
    if (row === null) throw new TriggerNotFoundError();
    return mapTriggerRow(row);
  }
  async findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null> {
    const row = await this.database.trigger.findFirst({
      where: { id: input.triggerId, projectId: input.projectId },
    });
    return row === null || !isReadableTriggerRow(row) ? null : mapTriggerRow(row);
  }
  async findAllByProjectId(input: { projectId: string }): Promise<Trigger[]> {
    const rows = await this.database.trigger.findMany({
      where: { projectId: input.projectId, deleted: false },
      orderBy: { createdAt: "desc" },
    });
    return mapTriggerRows(rows);
  }
  async findSlackTriggers(input: { projectIds: readonly string[] }): Promise<Trigger[]> {
    if (input.projectIds.length === 0) return [];
    const rows = await this.database.trigger.findMany({
      where: {
        projectId: { in: [...input.projectIds] },
        action: "SEND_SLACK_MESSAGE",
        deleted: false,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return mapTriggerRows(rows);
  }
  async findActiveSlackTriggerPage({
    after,
    limit,
  }: {
    after?: string;
    limit: number;
  }): Promise<Trigger[]> {
    const rows = await this.database.$queryRaw<unknown[]>`
			SELECT *
			FROM "Trigger"
			WHERE "action" = 'SEND_SLACK_MESSAGE'
			  AND "active" = true
			  AND "deleted" = false
			  AND (${after ?? null}::text IS NULL OR "id" > ${after ?? null}::text)
			ORDER BY "id" ASC
			LIMIT ${limit}
			${skipTenantCheck({
        // Slack claim reconcile cross-tenant sweep (upgrade step, worker)
        SKIP_TENANT_CHECK: true,
      })}
		`;
    return mapTriggerRows(rows);
  }

  async replaceActionParamsIfUnchanged(input: {
    triggerId: string;
    projectId: string;
    expected: unknown;
    actionParams: Record<string, unknown>;
  }): Promise<boolean> {
    const { count } = await this.database.trigger.updateMany({
      where: {
        id: input.triggerId,
        projectId: input.projectId,
        actionParams: { equals: toPrismaJsonValue(input.expected ?? {}) ?? {} },
      },
      data: { actionParams: toPrismaJsonObject(input.actionParams) },
    });
    return count === 1;
  }
  findJsonTextPage({
    after,
    limit,
  }: {
    after?: string;
    limit: number;
  }): Promise<TriggerJsonText[]> {
    return this.database.$queryRaw<TriggerJsonText[]>`
			SELECT "id", "projectId",
			  CASE WHEN jsonb_typeof("filters") = 'string' THEN "filters" #>> '{}' END AS "filters",
			  CASE WHEN jsonb_typeof("actionParams") = 'string' THEN "actionParams" #>> '{}' END AS "actionParams"
			FROM "Trigger"
			WHERE (jsonb_typeof("filters") = 'string' OR jsonb_typeof("actionParams") = 'string')
			  AND (${after ?? null}::text IS NULL OR "id" > ${after ?? null}::text)
			ORDER BY "id" ASC
			LIMIT ${limit}
			${skipTenantCheck({
        // Stored-JSON-text unwrap cross-tenant sweep (upgrade step, worker)
        SKIP_TENANT_CHECK: true,
      })}
		`;
  }

  /** Postgres parses the text, so numbers keep the precision they were written with. */
  async unwrapJsonText({
    triggerId,
    projectId,
    column,
    text,
  }: {
    triggerId: string;
    projectId: string;
    column: TriggerJsonColumn;
    text: string;
  }): Promise<TriggerJsonTextOutcome> {
    try {
      const updated = await this.unwrapColumn({ triggerId, projectId, column, text });
      return updated === 1 ? "unwrapped" : "changed";
    } catch (error) {
      if (isDataException(error)) return "unparseable";
      throw error;
    }
  }

  private unwrapColumn({
    triggerId,
    projectId,
    column,
    text,
  }: {
    triggerId: string;
    projectId: string;
    column: TriggerJsonColumn;
    text: string;
  }): Promise<number> {
    return column === "filters"
      ? this.database.$executeRaw`
			UPDATE "Trigger" SET "filters" = ("filters" #>> '{}')::jsonb
			WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
			  AND "filters" = to_jsonb(${text}::text)
		`
      : this.database.$executeRaw`
			UPDATE "Trigger" SET "actionParams" = ("actionParams" #>> '{}')::jsonb
			WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
			  AND "actionParams" = to_jsonb(${text}::text)
		`;
  }

  async findQueryMigrationPage({
    after,
    limit,
  }: {
    after?: string;
    limit: number;
  }): Promise<Trigger[]> {
    const rows = await this.database.$queryRaw<unknown[]>`
			SELECT *
			FROM "Trigger"
			WHERE "deleted" = false
			  AND "triggerKind" <> 'REPORT'
			  AND ("query" IS NULL OR "queryMigration" IS NOT NULL)
			  AND (${after ?? null}::text IS NULL OR "id" > ${after ?? null}::text)
			ORDER BY "id" ASC
			LIMIT ${limit}
			${skipTenantCheck({
        // Trigger query migration cross-tenant sweep (upgrade step, worker)
        SKIP_TENANT_CHECK: true,
      })}
		`;
    return mapTriggerRows(rows);
  }

  /** Raw SQL: the guard is the WHERE, which an updateMany under relationMode may drop. */
  async recordQueryMigration({
    triggerId,
    projectId,
    expected,
    write,
  }: {
    triggerId: string;
    projectId: string;
    expected: TriggerQueryMigrationExpected;
    write: TriggerQueryMigrationWrite;
  }): Promise<boolean> {
    const plan = write.matchPlan === null ? null : JSON.stringify(write.matchPlan);
    const updated = await this.database.$executeRaw`
			UPDATE "Trigger"
			SET "query" = ${write.query}::text,
			    "matchPlan" = ${plan}::jsonb,
			    "queryMigration" = ${JSON.stringify(write.queryMigration)}::jsonb
			WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
			  AND "filterQuery" IS NOT DISTINCT FROM ${expected.filterQuery}::text
			  AND "filters" = ${JSON.stringify(expected.filters)}::jsonb
			  AND "query" IS NOT DISTINCT FROM ${expected.query}::text
		`;
    return updated === 1;
  }

  async findByCustomGraphId(input: {
    projectId: string;
    customGraphId: string;
  }): Promise<Trigger | null> {
    const row = await this.database.trigger.findFirst({
      where: { projectId: input.projectId, customGraphId: input.customGraphId },
    });
    return row === null || !isReadableTriggerRow(row) ? null : mapTriggerRow(row);
  }
  async findByCustomGraphIds(input: {
    projectId: string;
    customGraphIds: string[];
  }): Promise<Trigger[]> {
    if (input.customGraphIds.length === 0) return [];
    const rows = await this.database.trigger.findMany({
      where: {
        projectId: input.projectId,
        customGraphId: { in: input.customGraphIds },
      },
    });
    return mapTriggerRows(rows);
  }
  async findByMonitorId(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    const rows = await this.database.trigger.findMany({
      where: { projectId: input.projectId, monitorId: input.monitorId, deleted: false },
      orderBy: { createdAt: "asc" },
    });
    return mapTriggerRows(rows);
  }

  async create(input: CreateTriggerCommand): Promise<Trigger> {
    const { actionParams, filters, matchPlan, queryMigration, ...rest } = input;
    const stored = toStoredActionColumns({ action: input.action, matchPlan: matchPlan ?? null });
    const row = await this.database.trigger.create({
      data: {
        ...(rest.id ? { id: rest.id } : {}),
        ...rest,
        ...storedActionData(stored),
        matchPlan: toPrismaMatchPlan(stored.matchPlan),
        queryMigration: toPrismaQueryMigration(queryMigration ?? null),
        actionParams: toPrismaJsonObject(actionParams),
        lastRunAt: input.lastRunAt?.getTime() ?? this.clock.now().epochMilliseconds,
        triggerKind: input.triggerKind ?? "AUTOMATION",
        filters: toPrismaJsonObject(filters ?? {}),
        filterQuery: input.filterQuery ?? null,
        message: input.message ?? null,
        alertType: input.alertType ?? null,
        customGraphId: input.customGraphId ?? null,
      },
    });
    return mapTriggerRow(row);
  }
  async update(input: UpdateTriggerCommand): Promise<Trigger> {
    const {
      id,
      projectId,
      lastRunAt,
      action,
      actionParams,
      filters,
      matchPlan,
      queryMigration,
      ...data
    } = input;
    const stored = await this.storedActionFor({ id, projectId, action, matchPlan });
    const row = await this.database.trigger.update({
      where: { id, projectId },
      data: {
        ...data,
        ...(stored === undefined
          ? {}
          : { ...storedActionData(stored), matchPlan: toPrismaMatchPlan(stored.matchPlan) }),
        ...(queryMigration !== undefined
          ? { queryMigration: toPrismaQueryMigration(queryMigration) }
          : {}),
        ...(actionParams !== undefined ? { actionParams: toPrismaJsonObject(actionParams) } : {}),
        ...(filters !== undefined ? { filters: toPrismaJsonObject(filters) } : {}),
        ...(lastRunAt !== undefined
          ? { lastRunAt: lastRunAt === null ? 0 : lastRunAt.getTime() }
          : {}),
      },
    });
    return mapTriggerRow(row);
  }

  /**
   * An update that names the action or the plan rewrites both together, so the stored action
   * kind and the plan's `requires` always agree. Undefined when it names neither.
   */
  private async storedActionFor({
    id,
    projectId,
    action,
    matchPlan,
  }: {
    id: string;
    projectId: string;
    action: TriggerAction | undefined;
    matchPlan: TriggerMatchPlan | null | undefined;
  }): Promise<(StoredActionColumns & { leavesKind: boolean }) | undefined> {
    if (action === undefined && matchPlan === undefined) return undefined;
    const current = await this.findById({ triggerId: id, projectId });
    const effectiveAction = action ?? current?.action;
    if (effectiveAction === undefined) return undefined;
    const plan = matchPlan === undefined ? (current?.matchPlan ?? null) : matchPlan;
    const stored = toStoredActionColumns({ action: effectiveAction, matchPlan: plan });
    const wasKind =
      current !== null &&
      toStoredActionColumns({ action: current.action, matchPlan: current.matchPlan ?? null })
        .actionKind !== null;
    return { ...stored, leavesKind: wasKind && stored.actionKind === null };
  }
}

/** The columns that carry the action; a kind row also carries the template marker. */
function storedActionData(stored: StoredActionColumns & { leavesKind?: boolean }) {
  const columns = { action: stored.action, actionKind: stored.actionKind };
  if (stored.actionKind === null) {
    return stored.leavesKind ? { ...columns, emailSubjectTemplate: null } : columns;
  }
  return {
    ...columns,
    emailSubjectTemplate: ACTION_KIND_TEMPLATE_MARKER,
    emailBodyTemplate: null,
    slackTemplateType: null,
    slackTemplate: null,
  };
}
