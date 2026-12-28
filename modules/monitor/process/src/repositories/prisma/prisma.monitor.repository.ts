import {
  enabledGuardrailMonitorSchema,
  monitorMappingsInputSchema,
  monitorSchema,
  monitorWithEvaluatorSchema,
  type EnabledGuardrailMonitor,
  type Monitor,
  type MonitorCreateInput,
  type MonitorEnabledGuardrailInput,
  type MonitorExecutionMode,
  type MonitorExperimentUpsertInput,
  type MonitorMappingState,
  type MonitorBatchSchedule,
  type MonitorPlace,
  type MonitorSummary,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorsOfEvaluatorInput,
  MonitorNotFoundError,
  type MonitorEndRule,
  type MonitorMatchPlan,
  type MonitorModelRunQuery,
  type MonitorPromptConditionsQuery,
  type MonitorUsageCount,
  monitorEndRuleSchema,
  monitorEndsOnArrival,
  monitorRunsConversationQuery,
  monitorMatchPlanSchema,
  monitorScheduleSchema,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import { isRecordNotFoundError } from "@langwatch/prisma-client/errors";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, toDate } from "@langwatch/time";

import { compareMonitorsForList } from "../../rules/monitor-list-order.rules.ts";
import type {
  MonitorModelRunRow,
  MonitorOwnModelRow,
} from "../../rules/monitor-model-count.rules.ts";
import { piiSwitchOf, type PiiSwitch, switchOffRevisionOf } from "../../rules/monitor-pii.rules.ts";
import type { MonitorPromptRow } from "../../rules/monitor-prompt-conditions.rules.ts";
import { unreadableQuerySettings } from "../../rules/monitor-query.rules.ts";
import { markColumnsOf } from "../../rules/monitor-write-marks.rules.ts";
import type { MonitorRead, MonitorRepository } from "../monitor.repository.ts";

/** A write that named a row this project does not hold, said by name. */
async function whenPresent<T>(monitorId: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isRecordNotFoundError(error)) throw new MonitorNotFoundError(monitorId);
    throw error;
  }
}

const summarySelect = {
  id: true,
  checkType: true,
  name: true,
  threadIdleTimeout: true,
  evaluator: { select: { name: true } },
  level: true,
  query: true,
  endRule: true,
} as const;

/** The models a monitor's own settings name, nested or at their top level. */
const OWN_MODELS = Prisma.sql`ARRAY[
  m."parameters"->'settings'->>'model', m."parameters"->'settings'->>'embeddings_model',
  m."parameters"->>'model', m."parameters"->>'embeddings_model'
]`;

const guardrailSelect = {
  id: true,
  evaluatorId: true,
  checkType: true,
  parameters: true,
  evaluatorLabel: true,
  mappings: true,
  evaluator: { select: { type: true, workflowId: true } },
} as const;

/** Switching a monitor on or off by hand replaces a pause it recorded itself. */
const NOT_AUTO_PAUSED = {
  autoPausedAt: null,
  autoPausedReason: null,
  autoPausedCause: null,
} as const;

function clearedWhenSwitched(enabled: boolean | undefined) {
  return enabled === undefined ? {} : NOT_AUTO_PAUSED;
}

function mapMonitor(row: unknown): Monitor {
  return monitorSchema.parse(normalizeRow(row));
}

function mapMonitorWithEvaluator(row: unknown): MonitorWithEvaluator {
  return monitorWithEvaluatorSchema.parse(normalizeRow(row));
}

/** A stored JSON setting this release cannot read is read as unset, never as a failed read. */
function readable<T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }) {
  return (value: unknown): T | null => {
    if (value === null || value === undefined) return null;
    const parsed = schema.safeParse(value);
    return parsed.success ? (parsed.data ?? null) : null;
  };
}
const readEndRule = readable(monitorEndRuleSchema);
const readSchedule = readable(monitorScheduleSchema);
const readMatchPlan = readable(monitorMatchPlanSchema);

/** Legacy `{}` mappings are read back as the canonical empty mapping. */
function normalizeRow(row: unknown): unknown {
  if (row === null || typeof row !== "object" || !("mappings" in row)) {
    return row;
  }
  const mappings = row.mappings === null ? null : monitorMappingsInputSchema.parse(row.mappings);
  // Nothing reads this column any more; the previous release still does.
  const { piiPriceConfirmedAt: _unread, ...stored } = row as Record<string, unknown>;
  return {
    ...stored,
    mappings,
    ...("endRule" in stored ? { endRule: readEndRule(stored.endRule) } : {}),
    ...("schedule" in stored ? { schedule: readSchedule(stored.schedule) } : {}),
    ...("matchPlan" in stored ? { matchPlan: readMatchPlan(stored.matchPlan) } : {}),
  };
}

/** A JSON column written as SQL NULL when the setting is cleared. */
function jsonOrNull(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue);
}

/** The query columns a write names (ADR-235); a field left out keeps what the row has. */
function queryColumns(input: {
  query?: string | null;
  endRule?: unknown;
  schedule?: unknown;
  dailyCapUsd?: number | null;
  matchPlan?: MonitorMatchPlan | null;
  cappedUntil?: Date | null;
}) {
  return {
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(input.endRule === undefined ? {} : { endRule: jsonOrNull(input.endRule) }),
    ...(input.schedule === undefined ? {} : { schedule: jsonOrNull(input.schedule) }),
    ...(input.dailyCapUsd === undefined ? {} : { dailyCapUsd: input.dailyCapUsd }),
    ...(input.matchPlan === undefined ? {} : { matchPlan: jsonOrNull(input.matchPlan) }),
    ...(input.cappedUntil === undefined ? {} : { cappedUntil: input.cappedUntil }),
  };
}

/** The monitor delegate, plus the raw read the batch clock makes across projects. */
export type PrismaMonitorDatabase = Pick<PrismaClient, "monitor" | "$queryRaw">;

export class PrismaMonitorRepository
  extends PrismaRepository.for("Monitor")
  implements MonitorRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no `$queryRaw`.
  static create({ prisma }: { prisma: PrismaMonitorDatabase }): PrismaMonitorRepository {
    return new PrismaMonitorRepository(prisma);
  }

  private constructor(private readonly database: PrismaMonitorDatabase) {
    super(database);
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<MonitorUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [monitors, first] = await Promise.all([
      this.prisma.monitor.count({
        where: since === undefined ? scope : { ...scope, createdAt: { gte: new Date(since) } },
      }),
      this.prisma.monitor.findFirst({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    return { monitors, ...(first ? { firstMonitorAt: first.createdAt.getTime() } : {}) };
  }

  async findAll(input: { projectId: string }): Promise<MonitorWithEvaluator[]> {
    const rows = await this.prisma.monitor.findMany({
      where: { projectId: input.projectId },
      include: { evaluator: true },
    });

    return rows.map(mapMonitorWithEvaluator).toSorted(compareMonitorsForList);
  }

  async findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<Pick<Monitor, "id" | "name">[]> {
    const { projectId, evaluatorId } = input;
    return this.prisma.monitor.findMany({
      where: { projectId, evaluatorId },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
    });
  }

  async findGuardrailsByEvaluator(
    input: MonitorsOfEvaluatorInput,
  ): Promise<MonitorWithEvaluator[]> {
    const { projectId, evaluatorId } = input;
    const rows = await this.prisma.monitor.findMany({
      where: { projectId, evaluatorId, executionMode: "AS_GUARDRAIL" },
      include: { evaluator: true },
      orderBy: { id: "asc" },
    });
    return rows.map(mapMonitorWithEvaluator);
  }

  async findNamingModels({ models }: { models: readonly string[] }): Promise<MonitorOwnModelRow[]> {
    return this.database.$queryRaw<MonitorOwnModelRow[]>`
      SELECT m."projectId", m."evaluatorId", m."evaluatorLabel", m."parameters",
        CASE WHEN e."id" IS NOT NULL
          THEN jsonb_build_object('type', e."type", 'config', e."config") END AS "evaluator"
      FROM "Monitor" m
      LEFT JOIN "Evaluator" e ON e."id" = m."evaluatorId"
      WHERE ${OWN_MODELS} && ${[...models]}::text[]
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async findEnabledOnModels({
    models,
    evaluatorIds,
  }: MonitorModelRunQuery): Promise<MonitorModelRunRow[]> {
    return this.database.$queryRaw<MonitorModelRunRow[]>`
      SELECT m."projectId", m."evaluatorId", m."evaluatorLabel", m."parameters",
        m."executionMode"::text AS "executionMode",
        CASE WHEN e."id" IS NOT NULL
          THEN jsonb_build_object('type', e."type", 'config', e."config") END AS "evaluator"
      FROM "Monitor" m
      LEFT JOIN "Evaluator" e ON e."id" = m."evaluatorId"
      WHERE m."enabled"
        AND (m."executionMode" = 'ON_MESSAGE'
          OR (m."executionMode" = 'AS_GUARDRAIL' AND m."level" <> 'batch'))
        AND (
          m."evaluatorId" = ANY(${[...evaluatorIds]}::text[])
          OR ${OWN_MODELS} && ${[...models]}::text[]
        )
      ORDER BY m."createdAt", m."id"
      ${skipTenantCheck({
        // Staff read which projects run a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async findWithPromptTags({
    afterMonitorId = "",
    limit,
  }: MonitorPromptConditionsQuery): Promise<MonitorPromptRow[]> {
    return this.database.$queryRaw<MonitorPromptRow[]>`
      SELECT m."id" AS "monitorId", m."projectId", m."enabled", m."checkType", m."parameters",
        m."evaluatorId", m."evaluatorLabel",
        CASE WHEN e."id" IS NOT NULL
          THEN jsonb_build_object('id', e."id", 'type', e."type", 'config', e."config",
            'engine', e."engine", 'workflowId', e."workflowId") END AS "evaluator"
      FROM "Monitor" m
      LEFT JOIN "Evaluator" e ON e."id" = m."evaluatorId"
      WHERE m."id" > ${afterMonitorId} AND POSITION('{%' IN m."parameters"::text) > 0
      ORDER BY m."id" ${limit === undefined ? Prisma.empty : Prisma.sql`LIMIT ${limit}`}
      ${skipTenantCheck({
        // Staff read which monitors hold a condition in a prompt of their own (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  /** Reads raw pages until `limit` schedules are readable: a skipped one never ends paging. */
  async findBatchSchedules(input: {
    afterId?: string;
    limit: number;
  }): Promise<MonitorBatchSchedule[]> {
    const listed: MonitorBatchSchedule[] = [];
    let afterId = input.afterId ?? "";
    while (listed.length < input.limit) {
      const rows = await this.#batchScheduleRows({ afterId, limit: input.limit });
      for (const { schedule, batchStartsAt, ...row } of rows) {
        const parsed = monitorScheduleSchema.safeParse(schedule);
        const batchStartsAtMs = batchStartsAt?.getTime() ?? null;
        if (parsed.success) listed.push({ ...row, schedule: parsed.data, batchStartsAtMs });
      }
      const last = rows.at(-1);
      if (!last || rows.length < input.limit) break;
      afterId = last.id;
    }
    return listed.slice(0, input.limit);
  }

  #batchScheduleRows(input: { afterId: string; limit: number }) {
    return this.database.$queryRaw<
      { id: string; projectId: string; schedule: unknown; batchStartsAt: Date | null }[]
    >`
      SELECT "id", "projectId", "schedule", "batchStartsAt"
      FROM "Monitor"
      WHERE "level" = 'batch'
        AND "enabled" = true
        AND "executionMode" = 'ON_MESSAGE'
        AND "query" IS NOT NULL
        AND "schedule" IS NOT NULL
        AND "id" > ${input.afterId}
      ORDER BY "id" ASC
      LIMIT ${input.limit}
      ${skipTenantCheck({
        // The batch clock reads every project's batch evaluations once a minute (ADR-261)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  findOnMessagePlaces(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]> {
    return this.database.$queryRaw<MonitorPlace[]>`
      SELECT "id", "projectId"
      FROM "Monitor"
      WHERE "level" <> 'batch'
        AND "enabled" = true
        AND "executionMode" = 'ON_MESSAGE'
        AND "id" > ${input.afterId ?? ""}
      ORDER BY "id" ASC
      LIMIT ${input.limit}
      ${skipTenantCheck({
        // The daily checks read every project's online evaluations once an hour (ADR-283)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async findEnabledOnMessage(projectId: string): Promise<MonitorSummary[]> {
    const rows = await this.prisma.monitor.findMany({
      // A batch runs on its schedule, never on an arriving trace.
      where: { projectId, enabled: true, executionMode: "ON_MESSAGE", level: { not: "batch" } },
      select: summarySelect,
    });

    return rows.map(({ level, query, endRule, ...summary }) => ({
      ...summary,
      endsOnArrival: monitorEndsOnArrival({ level, query, endRule }),
      runsConversationQuery: monitorRunsConversationQuery({ level, query }),
    }));
  }

  async findEnabledGuardrails(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> {
    if (input.evaluatorIds.length === 0) return [];

    const rows = await this.prisma.monitor.findMany({
      where: {
        projectId: input.projectId,
        evaluatorId: { in: input.evaluatorIds },
        executionMode: "AS_GUARDRAIL",
        enabled: true,
        level: { not: "batch" },
      },
      // The gateway runs an evaluator's first monitor; a fixed order keeps it the same one.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: guardrailSelect,
    });

    return rows.map(({ evaluator, ...row }) =>
      enabledGuardrailMonitorSchema.parse({
        ...row,
        workflowId: evaluator?.type === "workflow" ? evaluator.workflowId : null,
      }),
    );
  }

  async findById(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorWithEvaluator | undefined> {
    const row = await this.prisma.monitor.findFirst({
      where: { id: input.id, projectId: input.projectId },
      include: { evaluator: true },
    });

    return row ? mapMonitorWithEvaluator(row) : undefined;
  }

  async findByExperiment(input: { projectId: string; experimentId: string }): Promise<Monitor[]> {
    const row = await this.prisma.monitor.findUnique({
      where: { projectId: input.projectId, experimentId: input.experimentId },
    });

    return row ? [mapMonitor(row)] : [];
  }

  async findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]> {
    const row = await this.prisma.monitor.findUnique({
      where: { projectId_slug: { projectId: input.projectId, slug: input.slug } },
      include: { evaluator: true },
    });

    return row ? [mapMonitorWithEvaluator(row)] : [];
  }

  async findUnreadableQuerySettings(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorStoredQuerySetting[]> {
    const row = await this.prisma.monitor.findFirst({
      where: { id: input.id, projectId: input.projectId },
      select: { endRule: true, schedule: true },
    });
    return row ? unreadableQuerySettings(row) : [];
  }

  async findAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]> {
    if (input.monitorIds.length === 0) return [];

    const rows = await this.prisma.monitor.findMany({
      where: { id: { in: input.monitorIds }, projectId: input.projectId },
    });

    return rows.map(mapMonitor);
  }

  async findIdByName(input: { projectId: string; name: string }): Promise<string | undefined> {
    const row = await this.prisma.monitor.findFirst({
      where: { projectId: input.projectId, name: input.name },
      select: { id: true },
    });

    return row?.id;
  }

  async setEnabled(input: MonitorToggleInput & PiiSwitch): Promise<void> {
    await whenPresent(input.id, () =>
      this.prisma.monitor.update({
        where: { id: input.id, projectId: input.projectId },
        data: {
          enabled: input.enabled,
          ...clearedWhenSwitched(input.enabled),
          ...piiSwitchOf(input),
        },
      }),
    );
  }

  async autoPause(input: {
    id: string;
    projectId: string;
    revision: Instant;
    pausedAt: Instant;
    reason: string;
    cause: string | null;
  }): Promise<boolean> {
    const { count } = await this.prisma.monitor.updateMany({
      where: {
        id: input.id,
        projectId: input.projectId,
        enabled: true,
        updatedAt: toDate(input.revision),
      },
      data: {
        enabled: false,
        autoPausedAt: toDate(input.pausedAt),
        autoPausedReason: input.reason,
        autoPausedCause: input.cause,
      },
    });
    return count === 1;
  }

  async create(
    input: MonitorCreateInput & {
      id: string;
      slug: string;
      mappings: MonitorMappingState;
      matchPlan?: MonitorMatchPlan | null;
      preconditionsAfterQuery?: true;
      piiEnabledAt?: Instant;
    },
  ): Promise<Monitor> {
    const row = await this.prisma.monitor.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        name: input.name,
        checkType: input.checkType,
        preconditions: input.preconditions as Prisma.InputJsonValue,
        parameters: input.parameters as Prisma.InputJsonValue,
        mappings: input.mappings as Prisma.InputJsonValue,
        sample: input.sample,
        enabled: input.enabled ?? true,
        executionMode: input.executionMode,
        evaluatorId: input.evaluatorId,
        level: input.level ?? "trace",
        threadIdleTimeout: input.threadIdleTimeout,
        slug: input.slug,
        evaluatorLabel: input.evaluatorLabel ?? null,
        createdById: input.actorId ?? null,
        updatedById: input.actorId ?? null,
        systemCreated: input.systemCreated ?? false,
        batchStartsAt: input.batchStartsAt ?? null,
        preconditionsAfterQuery: input.preconditionsAfterQuery ?? false,
        ...piiSwitchOf(input),
        ...queryColumns(input),
      },
    });

    return mapMonitor(row);
  }

  async createReplica(input: Monitor): Promise<Monitor> {
    const row = await this.prisma.monitor.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        name: input.name,
        checkType: input.checkType,
        preconditions: input.preconditions as Prisma.InputJsonValue,
        parameters: input.parameters as Prisma.InputJsonValue,
        mappings: jsonOrNull(input.mappings),
        sample: input.sample,
        enabled: input.enabled,
        executionMode: input.executionMode,
        evaluatorId: input.evaluatorId,
        level: input.level,
        threadIdleTimeout: input.threadIdleTimeout,
        slug: input.slug,
        evaluatorLabel: input.evaluatorLabel ?? null,
        createdById: input.createdById ?? null,
        updatedById: input.createdById ?? null,
        preconditionsAfterQuery: input.preconditionsAfterQuery ?? false,
        ...queryColumns(input),
      },
    });

    return mapMonitor(row);
  }

  async markCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
    replaces?: Instant;
  }): Promise<boolean> {
    const revision = toDate(input.revision);
    const until = toDate(input.until);
    // Writing updatedAt as it stands keeps the mark from reading as an edit of the monitor.
    const { count } = await this.prisma.monitor.updateMany({
      where: {
        id: input.id,
        projectId: input.projectId,
        updatedAt: revision,
        OR: [
          { cappedUntil: null },
          { cappedUntil: { lt: until } },
          ...(input.replaces ? [{ cappedUntil: toDate(input.replaces) }] : []),
        ],
      },
      data: { cappedUntil: until, updatedAt: revision },
    });
    return count === 1;
  }

  async recordMove(input: {
    id: string;
    projectId: string;
    revision: Instant;
    readCheckType: string;
    checkType: string;
    query?: Readonly<{
      statement: string;
      matchPlan: MonitorMatchPlan;
      endRule: MonitorEndRule | null;
    }>;
    /** Preconditions for a row that keeps its own query, so the old path judges nothing for it. */
    queryOnlyPreconditions?: Monitor["preconditions"];
    switchOff?: true;
  }): Promise<boolean> {
    const revision = toDate(input.revision);
    const { query, queryOnlyPreconditions } = input;
    // Writing updatedAt as it stands keeps the move from reading as an edit of the monitor. A
    // switch-off is one: a save that read the monitor on must not switch it on again.
    const { count } = await this.prisma.monitor.updateMany({
      where: {
        id: input.id,
        projectId: input.projectId,
        updatedAt: revision,
        checkType: input.readCheckType,
        ...(query ? { query: null } : {}),
        ...(queryOnlyPreconditions ? { query: { not: null } } : {}),
      },
      data: {
        checkType: input.checkType,
        updatedAt: input.switchOff ? toDate(switchOffRevisionOf(input.revision)) : revision,
        ...(input.switchOff ? { enabled: false } : {}),
        ...(queryOnlyPreconditions
          ? { preconditions: queryOnlyPreconditions as Prisma.InputJsonValue }
          : {}),
        ...(query
          ? {
              query: query.statement,
              matchPlan: jsonOrNull(query.matchPlan),
              endRule: jsonOrNull(query.endRule),
              preconditionsAfterQuery: true,
            }
          : {}),
      },
    });
    return count === 1;
  }

  async clearCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
  }): Promise<boolean> {
    const { id, projectId } = input;
    const revision = toDate(input.revision);
    const { count } = await this.prisma.monitor.updateMany({
      where: { id, projectId, updatedAt: revision, cappedUntil: toDate(input.until) },
      data: { cappedUntil: null, updatedAt: revision },
    });
    return count === 1;
  }

  async update(
    input: MonitorUpdateInput & {
      mappings: MonitorMappingState | null;
      matchPlan?: MonitorMatchPlan | null;
      cappedUntil?: null;
      systemCreated?: false;
      evaluatorSince?: Instant;
      preconditionsAfterQuery?: true;
      keepsCheckType?: true;
      piiEnabledAt?: Instant;
      read?: MonitorRead;
    },
  ): Promise<Monitor> {
    const { read } = input;
    const asRead = read ? { query: read.query, updatedAt: toDate(read.revision) } : {};
    const row = await whenPresent(input.id, () =>
      this.prisma.monitor.update({
        where: { id: input.id, projectId: input.projectId, ...asRead },
        data: {
          name: input.name,
          ...(input.keepsCheckType ? {} : { checkType: input.checkType }),
          preconditions: input.preconditions as Prisma.InputJsonValue,
          parameters: input.parameters as Prisma.InputJsonValue,
          mappings: jsonOrNull(input.mappings),
          sample: input.sample,
          ...(input.enabled !== undefined
            ? { enabled: input.enabled, ...clearedWhenSwitched(input.enabled) }
            : {}),
          executionMode: input.executionMode,
          ...(input.evaluatorId !== undefined ? { evaluatorId: input.evaluatorId } : {}),
          ...(input.level !== undefined ? { level: input.level } : {}),
          ...(input.threadIdleTimeout !== undefined
            ? { threadIdleTimeout: input.threadIdleTimeout }
            : {}),
          ...(input.evaluatorLabel !== undefined ? { evaluatorLabel: input.evaluatorLabel } : {}),
          ...(input.actorId !== undefined ? { updatedById: input.actorId } : {}),
          ...markColumnsOf(input),
          ...queryColumns(input),
        },
      }),
    );

    return mapMonitor(row);
  }

  async delete(input: { id: string; projectId: string }): Promise<void> {
    await whenPresent(input.id, () =>
      this.prisma.monitor.delete({ where: { id: input.id, projectId: input.projectId } }),
    );
  }

  async deleteForExperiment(input: {
    projectId: string;
    experimentId: string;
    ids: readonly string[];
  }): Promise<void> {
    if (input.ids.length === 0) return;
    await this.prisma.monitor.deleteMany({
      where: {
        projectId: input.projectId,
        experimentId: input.experimentId,
        id: { in: [...input.ids] },
      },
    });
  }

  async upsertForExperiment(
    input: MonitorExperimentUpsertInput & {
      id: string;
      mappings: MonitorMappingState;
      executionMode: MonitorExecutionMode;
      piiEnabledAt?: Instant;
      read?: MonitorRead;
    },
  ): Promise<Monitor> {
    // The same values on both branches: an experiment republished is the same
    // monitor rewritten, so nothing but the row's identity differs between the
    // first save and the tenth.
    const configuration = {
      name: input.name,
      checkType: input.checkType,
      preconditions: input.preconditions as Prisma.InputJsonValue,
      parameters: input.parameters as Prisma.InputJsonValue,
      mappings: input.mappings as Prisma.InputJsonValue,
      sample: input.sample,
      enabled: input.enabled,
      executionMode: input.executionMode,
      ...clearedWhenSwitched(input.enabled),
      ...piiSwitchOf(input),
    };

    const where = { experimentId: input.experimentId, projectId: input.projectId };
    const { read } = input;
    if (read) {
      const asRead = { query: read.query, updatedAt: toDate(read.revision) };
      const updated = await whenPresent(input.experimentId, () =>
        this.prisma.monitor.update({ where: { ...where, ...asRead }, data: configuration }),
      );
      return mapMonitor(updated);
    }

    const row = await this.prisma.monitor.upsert({
      where,
      update: configuration,
      create: {
        ...configuration,
        slug: input.slug,
        id: input.id,
        projectId: input.projectId,
        experimentId: input.experimentId,
      },
    });

    return mapMonitor(row);
  }
}
