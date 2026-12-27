/**
 * The monitor rows, in memory, answering exactly what the Prisma repository
 * answers: the same ordering, project scoping, and canonical mappings, and
 * the same refusal when a write names a row the project does not hold.
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import {
  enabledGuardrailMonitorSchema,
  monitorMappingsInputSchema,
  monitorSchema,
  monitorScheduleSchema,
  monitorEndsOnArrival,
  monitorRunsConversationQuery,
  MonitorNotFoundError,
  monitorSummarySchema,
  monitorWithEvaluatorSchema,
  type EnabledGuardrailMonitor,
  type Monitor,
  type MonitorCreateInput,
  type MonitorEnabledGuardrailInput,
  type MonitorExecutionMode,
  type MonitorExperimentUpsertInput,
  type MonitorMappingState,
  type MonitorEndRule,
  type MonitorMatchPlan,
  type MonitorBatchSchedule,
  type MonitorPlace,
  type MonitorSummary,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorsOfEvaluatorInput,
  type MonitorModelRunQuery,
  type MonitorPromptConditionsQuery,
  type MonitorUsageCount,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import { type Instant, nowInstant, toDate } from "@langwatch/time";

import { compareMonitorsForList } from "../../rules/monitor-list-order.rules.ts";
import {
  type MonitorModelRunRow,
  type MonitorOwnModelRow,
  namesOwnModel,
} from "../../rules/monitor-model-count.rules.ts";
import { piiSwitchOf, type PiiSwitch, switchOffRevisionOf } from "../../rules/monitor-pii.rules.ts";
import type { MonitorPromptRow } from "../../rules/monitor-prompt-conditions.rules.ts";
import { unreadableQuerySettings } from "../../rules/monitor-query.rules.ts";
import { markColumnsOf } from "../../rules/monitor-write-marks.rules.ts";
import type { MonitorRead, MonitorRepository } from "../monitor.repository.ts";

/** Switching a monitor on or off by hand replaces a pause it recorded itself. */
const NOT_AUTO_PAUSED = {
  autoPausedAt: null,
  autoPausedReason: null,
  autoPausedCause: null,
} as const;

function clearedWhenSwitched(enabled: boolean | undefined) {
  return enabled === undefined ? {} : NOT_AUTO_PAUSED;
}

/** A stored row: the monitor, plus the evaluator name a listing reads off it. */
type StoredMonitor = Monitor & { evaluator: MonitorWithEvaluator["evaluator"] };

/** Oldest first, the order that decides which guardrail monitor the gateway runs. */
function compareMonitorsByAge(left: StoredMonitor, right: StoredMonitor): number {
  return (
    left.createdAt.getTime() - right.createdAt.getTime() ||
    Number(left.id > right.id) - Number(left.id < right.id)
  );
}

export class MemoryMonitorRepository implements MonitorRepository {
  #rows: StoredMonitor[] = [];
  #evaluators: readonly Evaluator[] = [];

  private constructor() {}

  /** `seed` holds the rows that already exist; `evaluators`, the rows a write joins to. */
  static create({
    seed = [],
    evaluators = [],
  }: {
    seed?: readonly StoredMonitor[];
    evaluators?: readonly Evaluator[];
  } = {}): MemoryMonitorRepository {
    const repository = new MemoryMonitorRepository();
    repository.#rows = seed.map((monitor) => structuredClone(monitor));
    repository.#evaluators = evaluators;
    return repository;
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<MonitorUsageCount> {
    const rows = this.#rows.filter((row) => projectIds.includes(row.projectId));
    const made = rows.map((row) => row.createdAt.getTime());
    return {
      monitors: made.filter((at) => since === undefined || at >= since).length,
      ...(made.length === 0 ? {} : { firstMonitorAt: Math.min(...made) }),
    };
  }

  async findNamingModels({ models }: { models: readonly string[] }): Promise<MonitorOwnModelRow[]> {
    return this.#rows
      .filter(({ parameters }) => namesOwnModel({ parameters, models }))
      .map((row) => this.#withEvaluator(row))
      .map(({ projectId, parameters, evaluator, evaluatorId, evaluatorLabel = null }) => ({
        projectId,
        parameters,
        evaluatorId,
        evaluatorLabel,
        evaluator: evaluator ? { type: evaluator.type, config: evaluator.config } : null,
      }));
  }

  async findWithPromptTags({
    afterMonitorId = "",
    limit,
  }: MonitorPromptConditionsQuery): Promise<MonitorPromptRow[]> {
    return this.#rows
      .filter(({ id }) => id > afterMonitorId)
      .filter(({ parameters }) => JSON.stringify(parameters ?? null).includes("{%"))
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((row) => this.#withEvaluator(row))
      .map((row) => ({
        monitorId: row.id,
        projectId: row.projectId,
        enabled: row.enabled,
        checkType: row.checkType,
        parameters: row.parameters,
        evaluatorId: row.evaluatorId ?? null,
        evaluatorLabel: row.evaluatorLabel ?? null,
        evaluator: row.evaluator ?? null,
      }));
  }

  async findEnabledOnModels({
    models,
    evaluatorIds,
  }: MonitorModelRunQuery): Promise<MonitorModelRunRow[]> {
    return this.#rows
      .filter(
        (row) =>
          row.enabled &&
          (row.executionMode === "ON_MESSAGE" ||
            (row.executionMode === "AS_GUARDRAIL" && row.level !== "batch")),
      )
      .toSorted(compareMonitorsByAge)
      .map((row) => this.#withEvaluator(row))
      .flatMap((row) => {
        const { projectId, executionMode, parameters, evaluatorLabel = null, evaluator } = row;
        const evaluatorId = row.evaluatorId ?? null;
        const isAsked = evaluatorId !== null && evaluatorIds.includes(evaluatorId);
        if (!isAsked && !namesOwnModel({ parameters, models })) return [];
        const saved = evaluator ? { type: evaluator.type, config: evaluator.config } : null;
        return [
          {
            projectId,
            evaluatorId,
            evaluatorLabel,
            executionMode,
            parameters,
            evaluator: saved,
          },
        ];
      });
  }

  async findAll(input: { projectId: string }): Promise<MonitorWithEvaluator[]> {
    return this.#rows
      .filter((row) => row.projectId === input.projectId)
      .toSorted(compareMonitorsForList)
      .map((row) => this.#withEvaluator(row));
  }

  async findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<Pick<Monitor, "id" | "name">[]> {
    const { projectId, evaluatorId } = input;
    return this.#rows
      .filter((row) => row.projectId === projectId && row.evaluatorId === evaluatorId)
      .map(({ id, name }) => ({ id, name }))
      .toSorted((a, b) => (a.id < b.id ? -1 : 1));
  }

  async findGuardrailsByEvaluator(
    input: MonitorsOfEvaluatorInput,
  ): Promise<MonitorWithEvaluator[]> {
    const { projectId, evaluatorId } = input;
    return this.#rows
      .filter((row) => row.projectId === projectId && row.evaluatorId === evaluatorId)
      .filter((row) => row.executionMode === "AS_GUARDRAIL")
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .map((row) => this.#withEvaluator(row));
  }

  async findBatchSchedules(input: {
    afterId?: string;
    limit: number;
  }): Promise<MonitorBatchSchedule[]> {
    return this.#rows
      .filter(
        (row) =>
          row.enabled &&
          row.executionMode === "ON_MESSAGE" &&
          row.level === "batch" &&
          !!row.query &&
          (input.afterId === undefined || row.id > input.afterId),
      )
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .flatMap((row) => {
        const schedule = monitorScheduleSchema.safeParse(row.schedule);
        if (!schedule.success) return [];
        const { id, projectId } = row;
        return [
          {
            id,
            projectId,
            schedule: schedule.data,
            batchStartsAtMs: row.batchStartsAt?.getTime() ?? null,
          },
        ];
      })
      .slice(0, input.limit);
  }

  async findOnMessagePlaces(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]> {
    return this.#rows
      .filter((row) => row.enabled && row.executionMode === "ON_MESSAGE" && row.level !== "batch")
      .filter((row) => input.afterId === undefined || row.id > input.afterId)
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, input.limit)
      .map(({ id, projectId }) => ({ id, projectId }));
  }

  async findEnabledOnMessage(projectId: string): Promise<MonitorSummary[]> {
    return this.#rows
      .filter(
        (row) =>
          row.projectId === projectId &&
          row.enabled &&
          row.executionMode === "ON_MESSAGE" &&
          row.level !== "batch",
      )
      .map((row) =>
        monitorSummarySchema.parse({
          id: row.id,
          checkType: row.checkType,
          name: row.name,
          threadIdleTimeout: row.threadIdleTimeout,
          evaluator: row.evaluator ? { name: row.evaluator.name } : null,
          endsOnArrival: monitorEndsOnArrival(row),
          runsConversationQuery: monitorRunsConversationQuery(row),
        }),
      );
  }

  async findEnabledGuardrails(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> {
    if (input.evaluatorIds.length === 0) return [];

    return this.#rows
      .filter(
        (row) =>
          row.projectId === input.projectId &&
          row.enabled &&
          row.executionMode === "AS_GUARDRAIL" &&
          row.level !== "batch" &&
          row.evaluatorId !== null &&
          input.evaluatorIds.includes(row.evaluatorId),
      )
      .toSorted(compareMonitorsByAge)
      .map((row) =>
        enabledGuardrailMonitorSchema.parse({
          id: row.id,
          evaluatorId: row.evaluatorId,
          checkType: row.checkType,
          parameters: row.parameters,
          evaluatorLabel: row.evaluatorLabel ?? null,
          mappings: row.mappings ?? null,
          piiPriceConfirmedAt: row.piiPriceConfirmedAt ?? null,
          workflowId: row.evaluator?.type === "workflow" ? row.evaluator.workflowId : null,
        }),
      );
  }

  async findById(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorWithEvaluator | undefined> {
    const row = this.#find(input);

    return row ? this.#withEvaluator(row) : undefined;
  }

  async findByExperiment(input: { projectId: string; experimentId: string }): Promise<Monitor[]> {
    return this.#rows
      .filter((row) => row.projectId === input.projectId && row.experimentId === input.experimentId)
      .map((row) => this.#asMonitor(row));
  }

  async findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]> {
    return this.#rows
      .filter((row) => row.projectId === input.projectId && row.slug === input.slug)
      .map((row) => this.#withEvaluator(row));
  }

  async findUnreadableQuerySettings(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorStoredQuerySetting[]> {
    const row = this.#rows.find((r) => r.id === input.id && r.projectId === input.projectId);
    return row
      ? unreadableQuerySettings({ endRule: row.endRule ?? null, schedule: row.schedule ?? null })
      : [];
  }

  async findAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]> {
    if (input.monitorIds.length === 0) return [];

    return this.#rows
      .filter((row) => row.projectId === input.projectId && input.monitorIds.includes(row.id))
      .map((row) => this.#asMonitor(row));
  }

  async findIdByName(input: { projectId: string; name: string }): Promise<string | undefined> {
    return this.#rows.find((row) => row.projectId === input.projectId && row.name === input.name)
      ?.id;
  }

  async setEnabled(input: MonitorToggleInput & PiiSwitch): Promise<void> {
    const row = this.#require(input);
    Object.assign(row, {
      enabled: input.enabled ?? row.enabled,
      ...clearedWhenSwitched(input.enabled),
      ...piiSwitchOf(input),
    });
    row.updatedAt = toDate(nowInstant());
  }

  async autoPause(input: {
    id: string;
    projectId: string;
    revision: Instant;
    pausedAt: Instant;
    reason: string;
    cause: string | null;
  }): Promise<boolean> {
    const row = this.#find(input);
    if (!row?.enabled || row.updatedAt.getTime() !== input.revision.epochMilliseconds) return false;
    Object.assign(row, {
      enabled: false,
      autoPausedAt: toDate(input.pausedAt),
      autoPausedReason: input.reason,
      autoPausedCause: input.cause,
      updatedAt: toDate(nowInstant()),
    });
    return true;
  }

  async create(
    input: MonitorCreateInput & {
      id: string;
      slug: string;
      mappings: MonitorMappingState;
      matchPlan?: MonitorMatchPlan | null;
      preconditionsAfterQuery?: true;
      piiEnabledAt?: Instant;
      piiPriceConfirmedAt?: Instant;
    },
  ): Promise<Monitor> {
    const now = toDate(nowInstant());

    return this.#insert({
      id: input.id,
      projectId: input.projectId,
      experimentId: null,
      evaluatorId: input.evaluatorId ?? null,
      checkType: input.checkType,
      name: input.name,
      slug: input.slug,
      executionMode: input.executionMode,
      enabled: input.enabled ?? true,
      preconditions: input.preconditions,
      parameters: input.parameters,
      mappings: input.mappings,
      sample: input.sample,
      level: input.level ?? "trace",
      threadIdleTimeout: input.threadIdleTimeout ?? null,
      evaluatorLabel: input.evaluatorLabel ?? null,
      createdById: input.actorId ?? null,
      updatedById: input.actorId ?? null,
      query: input.query ?? null,
      endRule: input.endRule ?? null,
      schedule: input.schedule ?? null,
      dailyCapUsd: input.dailyCapUsd ?? null,
      matchPlan: input.matchPlan ?? null,
      systemCreated: input.systemCreated ?? false,
      batchStartsAt: input.batchStartsAt ?? null,
      preconditionsAfterQuery: input.preconditionsAfterQuery ?? false,
      ...piiSwitchOf(input),
      createdAt: now,
      updatedAt: now,
    });
  }

  async createReplica(input: Monitor): Promise<Monitor> {
    const now = toDate(nowInstant());

    return this.#insert({
      ...input,
      ...NOT_AUTO_PAUSED,
      systemCreated: false,
      batchStartsAt: null,
      evaluatorSince: null,
      piiEnabledAt: null,
      piiPriceConfirmedAt: null,
      updatedById: input.createdById ?? null,
      createdAt: now,
      updatedAt: now,
    });
  }

  async markCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
  }): Promise<boolean> {
    const row = this.#find(input);
    if (row?.updatedAt.getTime() !== input.revision.epochMilliseconds) return false;
    const until = toDate(input.until);
    if (row.cappedUntil && row.cappedUntil >= until) return false;
    row.cappedUntil = until;
    return true;
  }

  async clearCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
  }): Promise<boolean> {
    const row = this.#find(input);
    if (row?.updatedAt.getTime() !== input.revision.epochMilliseconds) return false;
    if (row.cappedUntil?.getTime() !== input.until.epochMilliseconds) return false;
    row.cappedUntil = null;
    return true;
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
    const row = this.#find(input);
    if (row?.updatedAt.getTime() !== input.revision.epochMilliseconds) return false;
    if (row.checkType !== input.readCheckType) return false;
    if (input.query && row.query != null) return false;
    if (input.queryOnlyPreconditions && row.query == null) return false;
    row.checkType = input.checkType;
    if (input.switchOff) {
      const updatedAt = toDate(switchOffRevisionOf(input.revision));
      Object.assign(row, { enabled: false, piiPriceConfirmedAt: null, updatedAt });
    }
    if (input.queryOnlyPreconditions) {
      row.preconditions = structuredClone(input.queryOnlyPreconditions);
    }
    if (input.query) {
      row.query = input.query.statement;
      row.matchPlan = structuredClone(input.query.matchPlan);
      row.endRule = structuredClone(input.query.endRule);
      row.preconditionsAfterQuery = true;
    }
    return true;
  }

  /** The row, refused like a missing one when a write changed it since the caller read it. */
  #requireAsRead(input: { id: string; projectId: string; read?: MonitorRead }) {
    const row = this.#require(input);
    const { read } = input;
    if (!read) return row;
    const isAsRead =
      (row.query ?? null) === read.query &&
      row.updatedAt.getTime() === read.revision.epochMilliseconds;
    if (!isAsRead) throw new MonitorNotFoundError(input.id);
    return row;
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
      piiPriceConfirmedAt?: Instant;
      read?: MonitorRead;
    },
  ): Promise<Monitor> {
    const row = this.#requireAsRead(input);

    Object.assign(row, {
      name: input.name,
      ...(input.keepsCheckType ? {} : { checkType: input.checkType }),
      preconditions: input.preconditions,
      parameters: input.parameters,
      mappings: input.mappings,
      sample: input.sample,
      executionMode: input.executionMode,
      updatedAt: toDate(nowInstant()),
      ...(input.enabled === undefined
        ? {}
        : { enabled: input.enabled, ...clearedWhenSwitched(input.enabled) }),
      ...(input.evaluatorId === undefined
        ? {}
        : {
            evaluatorId: input.evaluatorId,
            evaluator:
              this.#evaluatorFor(input.evaluatorId) ??
              (row.evaluator?.id === input.evaluatorId ? row.evaluator : null),
          }),
      ...(input.level === undefined ? {} : { level: input.level }),
      ...(input.threadIdleTimeout === undefined
        ? {}
        : { threadIdleTimeout: input.threadIdleTimeout }),
      ...(input.evaluatorLabel === undefined ? {} : { evaluatorLabel: input.evaluatorLabel }),
      ...(input.actorId === undefined ? {} : { updatedById: input.actorId }),
      ...markColumnsOf(input),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.endRule === undefined ? {} : { endRule: input.endRule }),
      ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
      ...(input.dailyCapUsd === undefined ? {} : { dailyCapUsd: input.dailyCapUsd }),
      ...(input.matchPlan === undefined ? {} : { matchPlan: input.matchPlan }),
      ...(input.cappedUntil === undefined ? {} : { cappedUntil: input.cappedUntil }),
    });

    return this.#asMonitor(row);
  }

  async delete(input: { id: string; projectId: string }): Promise<void> {
    const row = this.#require(input);
    this.#rows = this.#rows.filter((candidate) => candidate !== row);
  }

  async deleteForExperiment(input: {
    projectId: string;
    experimentId: string;
    ids: readonly string[];
  }): Promise<void> {
    this.#rows = this.#rows.filter(
      (row) =>
        !(
          row.projectId === input.projectId &&
          row.experimentId === input.experimentId &&
          input.ids.includes(row.id)
        ),
    );
  }

  async upsertForExperiment(
    input: MonitorExperimentUpsertInput & {
      id: string;
      mappings: MonitorMappingState;
      executionMode: MonitorExecutionMode;
      piiEnabledAt?: Instant;
      piiPriceConfirmedAt?: Instant;
      read?: MonitorRead;
    },
  ): Promise<Monitor> {
    const configuration = {
      name: input.name,
      checkType: input.checkType,
      preconditions: input.preconditions,
      parameters: input.parameters,
      mappings: input.mappings,
      sample: input.sample,
      enabled: input.enabled,
      executionMode: input.executionMode,
      ...clearedWhenSwitched(input.enabled),
      ...piiSwitchOf(input),
    };

    const existing = this.#rows.find(
      (row) => row.projectId === input.projectId && row.experimentId === input.experimentId,
    );

    if (input.read) {
      this.#requireAsRead({
        id: existing?.id ?? input.experimentId,
        projectId: input.projectId,
        read: input.read,
      });
    }

    if (existing) {
      Object.assign(existing, configuration, { updatedAt: toDate(nowInstant()) });

      return this.#asMonitor(existing);
    }

    const now = toDate(nowInstant());

    return this.#insert({
      ...configuration,
      slug: input.slug,
      id: input.id,
      projectId: input.projectId,
      experimentId: input.experimentId,
      evaluatorId: null,
      level: "trace",
      threadIdleTimeout: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * The Prisma repository names every column it writes, so a caller handing it
   * a monitor read back WITH its evaluator writes the monitor and drops the
   * join. The twin does the same rather than refusing the extra key.
   */
  #insert(candidate: Record<string, unknown>): Monitor {
    const { evaluator: _evaluator, ...columns } = candidate;
    const monitor = monitorSchema.parse({
      ...columns,
      mappings:
        columns.mappings === null ? null : monitorMappingsInputSchema.parse(columns.mappings),
    });
    // Postgres refuses a second row with the same id, or the same slug in one project.
    if (this.#rows.some((row) => row.id === monitor.id)) {
      throw new Error(`Monitor ${monitor.id} already exists`);
    }
    if (
      this.#rows.some((row) => row.projectId === monitor.projectId && row.slug === monitor.slug)
    ) {
      throw new Error(`Monitor slug ${monitor.slug} already exists`);
    }

    this.#rows.push({ ...monitor, evaluator: this.#evaluatorFor(monitor.evaluatorId) });

    return structuredClone(monitor);
  }

  #evaluatorFor(evaluatorId: string | null): StoredMonitor["evaluator"] {
    const evaluator = this.#evaluators.find((candidate) => candidate.id === evaluatorId);

    return evaluator ? structuredClone(evaluator) : null;
  }

  #find(input: { id: string; projectId: string }): StoredMonitor | undefined {
    return this.#rows.find((row) => row.id === input.id && row.projectId === input.projectId);
  }

  #require(input: { id: string; projectId: string }): StoredMonitor {
    const row = this.#find(input);
    if (!row) throw new MonitorNotFoundError(input.id);

    return row;
  }

  #asMonitor(row: StoredMonitor): Monitor {
    const { evaluator: _evaluator, ...monitor } = row;

    return monitorSchema.parse(structuredClone(monitor));
  }

  #withEvaluator(row: StoredMonitor): MonitorWithEvaluator {
    return monitorWithEvaluatorSchema.parse(structuredClone(row));
  }
}
