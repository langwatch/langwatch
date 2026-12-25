import {
  TriggerNotFoundError,
  TriggerQueryChangedError,
  type CreateTriggerCommand,
  type Trigger,
  type TriggerMatchPlan,
  type TriggerQueryMigration,
  type TriggerSummary,
  type UpdateTriggerCommand,
  type AutomationUsageCount,
} from "@langwatch/automation-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { toDate } from "@langwatch/time";
import { z } from "zod";

import { traceFireReuseCutoff } from "../../rules/trace-fire-reuse.rules.ts";
import {
  refusalClearedByNewQuery,
  startsRefusalsOver,
} from "../../rules/trigger-query-save.rules.ts";
import type { AutomationClock } from "../automation.repositories.ts";
import {
  TriggerRepository,
  type CheckedTriggerQuery,
  type ReportScheduleTarget,
  type TriggerJsonColumn,
  type TriggerJsonText,
  type TriggerJsonTextOutcome,
  type TriggerQueryMigrationExpected,
  type TriggerQueryMigrationWrite,
  type TriggerSecretCipher,
} from "../trigger.repository.ts";
import { mapTriggerRow } from "./prisma.trigger.mapper.ts";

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
type TriggerDatabase = Pick<
  PrismaClient,
  "trigger" | "triggerSent" | "$queryRaw" | "$executeRaw" | "$transaction"
>;

/** What a write that depends on the stored query reads under the row's lock. */
const lockedRowSchema = z.object({
  query: z.string().nullable(),
  pausedReason: z.string().nullable(),
});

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
    return rows.map((row: unknown) => mapTriggerRow(row));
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
    if (result.count === 1) return true;
    const now = toDate(this.clock.now());
    const cutoff = toDate(traceFireReuseCutoff(this.clock.now()));
    const renewed = await this.database.$executeRaw`
      UPDATE "TriggerSent"
         SET "createdAt" = ${now}, "updatedAt" = ${now}
       WHERE "projectId" = ${input.projectId}
         AND "triggerId" = ${input.triggerId}
         AND "traceId" = ${input.traceId}
         AND "createdAt" < ${cutoff}
    `;
    return renewed === 1;
  }
  async isSendClaimed(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean> {
    return (
      (await this.database.triggerSent.findFirst({
        where: { ...input, createdAt: { gte: toDate(traceFireReuseCutoff(this.clock.now())) } },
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
        createdAt: { gte: toDate(traceFireReuseCutoff(this.clock.now())) },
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

  async findLapsedSends(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Map<string, number>> {
    if (input.traceIds.length === 0) return new Map();
    const rows = await this.database.triggerSent.findMany({
      where: {
        triggerId: input.triggerId,
        projectId: input.projectId,
        traceId: { in: input.traceIds },
        createdAt: { lt: toDate(traceFireReuseCutoff(this.clock.now())) },
      },
      select: { traceId: true, createdAt: true },
    });
    return new Map(
      (rows as { traceId: string; createdAt: Date }[]).map((row) => [
        row.traceId,
        row.createdAt.getTime(),
      ]),
    );
  }

  async updateLastRunAt(input: { triggerId: string; projectId: string }): Promise<void> {
    // Raw SQL, as a run is not a save: `updatedAt` stays, which the refused runs are counted by.
    const written = await this.database.$executeRaw`
      UPDATE "Trigger" SET "lastRunAt" = ${this.clock.now().epochMilliseconds}
      WHERE "id" = ${input.triggerId} AND "projectId" = ${input.projectId}
    `;
    if (written === 0) throw new TriggerNotFoundError();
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
    return row === null ? null : mapTriggerRow(row);
  }
  async findAllByProjectId(input: { projectId: string }): Promise<Trigger[]> {
    const rows = await this.database.trigger.findMany({
      where: { projectId: input.projectId, deleted: false },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row: unknown) => mapTriggerRow(row));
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
    return rows.map((row: unknown) => mapTriggerRow(row));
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
    return rows.map((row: unknown) => mapTriggerRow(row));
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
    return rows.map((row: unknown) => mapTriggerRow(row));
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
			    "queryMigration" = ${JSON.stringify(write.queryMigration)}::jsonb,
			    "queryRefusedAt" = NULL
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
    return row === null ? null : mapTriggerRow(row);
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
    return rows.map((row: unknown) => mapTriggerRow(row));
  }
  async findByMonitorId(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    const rows = await this.database.trigger.findMany({
      where: { projectId: input.projectId, monitorId: input.monitorId, deleted: false },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row: unknown) => mapTriggerRow(row));
  }

  async create(input: CreateTriggerCommand): Promise<Trigger> {
    const { actionParams, filters, matchPlan, queryMigration, ...rest } = input;
    const row = await this.database.trigger.create({
      data: {
        ...(rest.id ? { id: rest.id } : {}),
        ...rest,
        matchPlan: toPrismaMatchPlan(matchPlan ?? null),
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
  async update(input: UpdateTriggerCommand, checked?: CheckedTriggerQuery): Promise<Trigger> {
    if (input.query === undefined && !checked) return this.write(this.database, input);
    const { id, projectId } = input;
    return this.database.$transaction(async (transaction) => {
      const [locked] = await transaction.$queryRaw<unknown[]>`
        SELECT "query", "pausedReason" FROM "Trigger"
        WHERE "id" = ${id} AND "projectId" = ${projectId}
        FOR UPDATE
      `;
      if (locked === undefined) throw new TriggerNotFoundError();
      const before = lockedRowSchema.parse(locked);
      if (checked && before.query !== checked.query) throw new TriggerQueryChangedError();
      return this.write(transaction, {
        ...input,
        ...refusalClearedByNewQuery({ before, command: input }),
      });
    });
  }

  private async write(
    database: Pick<TriggerDatabase, "trigger">,
    input: UpdateTriggerCommand,
  ): Promise<Trigger> {
    const { id, projectId, lastRunAt, actionParams, filters, matchPlan, queryMigration, ...data } =
      input;
    const row = await database.trigger.update({
      where: { id, projectId },
      data: {
        ...data,
        ...(startsRefusalsOver(input) ? { queryRefusedAt: null } : {}),
        ...(matchPlan !== undefined ? { matchPlan: toPrismaMatchPlan(matchPlan) } : {}),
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
}
