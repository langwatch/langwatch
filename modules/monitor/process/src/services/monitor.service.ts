import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import {
  readVerdictEngine,
  type Evaluator,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  MonitorEvaluatorRequiredError,
  MonitorNotFoundError,
  MonitorQueryInvalidError,
  monitorCreateInputSchema,
  monitorEnabledGuardrailInputSchema,
  monitorExecutionModeSchema,
  monitorExperimentUpsertInputSchema,
  monitorIdInputSchema,
  monitorMappingsInputSchema,
  monitorNameAvailabilityInputSchema,
  monitorPreconditionsSchema,
  monitorReplicationInputSchema,
  monitorToggleInputSchema,
  monitorUpdateInputSchema,
  enabledGuardrailMonitorSchema,
  storedMonitorLevel,
  type EnabledGuardrailMonitor,
  type Monitor,
  type MonitorCreateInput,
  type MonitorEnabledGuardrailInput,
  type MonitorExperimentUpsertInput,
  type MonitorIdInput,
  type MonitorMatchPlan,
  type MonitorModelRun,
  type MonitorModelRunQuery,
  type MonitorNameAvailabilityInput,
  type MonitorPatchInput,
  type MonitorReplicationInput,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { monitorModelRunOf } from "../rules/monitor-model-count.rules.ts";
import { monitorReadOf, storedPreconditionsOf } from "../rules/monitor-move.rules.ts";
import { unreadableQuerySettingIssue } from "../rules/monitor-query.rules.ts";
import { slugifyMonitorName } from "../rules/monitor-slug.rules.ts";
import { MonitorEvaluatorInputsService } from "./monitor-evaluator-inputs.service.ts";
import type { MonitorLifecycleFactsService } from "./monitor-lifecycle-facts.service.ts";
import { MonitorParametersService } from "./monitor-parameters.service.ts";

type MonitorUpdateWrite = MonitorUpdateInput &
  Omit<Parameters<MonitorRepository["update"]>[0], keyof MonitorUpdateInput>;

/** `matchPlan` is derived from the query by the caller, never taken from a writer. */
type Planned<T> = T & { matchPlan?: MonitorMatchPlan | null | undefined };

type MonitorServiceOptions = {
  repository: MonitorRepository;
  evaluators: Pick<EvaluatorApi, "getById" | "findById" | "findByIdWithFields" | "atLabelOrLatest">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  users: Pick<UserApi, "getProfiles">;
  generateId: () => string;
  /** Where deleted and replicated facts are recorded; absent, none is (unit compositions). */
  lifecycleFacts?: Pick<
    MonitorLifecycleFactsService,
    "recordMonitorDeleted" | "recordMonitorReplicated"
  >;
};

/** Everything a monitor row is written and read through. */
export class MonitorService {
  static create(options: MonitorServiceOptions): MonitorService {
    return new MonitorService(options);
  }

  private readonly parameters: MonitorParametersService;

  private constructor(private readonly options: MonitorServiceOptions) {
    this.parameters = MonitorParametersService.create(options);
  }

  /** Every monitor; one pinned to a label carries that version's evaluator, as it runs. */
  async getAllForProject(input: { projectId: string }): Promise<MonitorWithEvaluator[]> {
    const monitors = await this.options.repository.findAll(input);
    const versions = new Map<string, Promise<Evaluator>>();
    const read = await Promise.all(
      monitors.map((monitor) =>
        monitor.evaluatorLabel ? this.readable(monitor, versions) : Promise.resolve(monitor),
      ),
    );
    return this.withPeople(read);
  }

  async findByEvaluator(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<{ id: string; name: string }[]> {
    const monitors = await this.options.repository.findAll({ projectId: input.projectId });

    return monitors
      .filter((monitor) => monitor.evaluatorId === input.evaluatorId)
      .map(({ id, name }) => ({ id, name }));
  }

  async listEnabledGuardrailMonitors(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> {
    const parsed = monitorEnabledGuardrailInputSchema.parse(input);
    const monitors = await this.options.repository.findEnabledGuardrails(parsed);
    if (monitors.length === 0) return [];
    const recoveryDisabled = await this.parameters.readRecoveryDisabled();
    const reads = new Map<string, Promise<Evaluator | undefined>>();
    const evaluatorOf = (id: string): Promise<Evaluator | undefined> => {
      const read =
        reads.get(id) ?? this.options.evaluators.findById({ id, projectId: parsed.projectId });
      reads.set(id, read);
      return read;
    };
    const versions = new Map<string, Promise<Evaluator>>();
    const versionOf = (evaluator: Evaluator, label: string | null): Promise<Evaluator> => {
      const key = JSON.stringify([evaluator.id, label]);
      const read =
        versions.get(key) ?? this.options.evaluators.atLabelOrLatest({ evaluator, label });
      versions.set(key, read);
      return read;
    };
    return Promise.all(
      monitors.map(async (monitor) => {
        const evaluator = await evaluatorOf(monitor.evaluatorId);
        if (!evaluator) return monitor;
        return this.guardrailAt({
          monitor,
          evaluator: await versionOf(evaluator, monitor.evaluatorLabel ?? null),
          recoveryDisabled,
        });
      }),
    );
  }

  /** A guardrail runs its evaluator at its label, else the latest: engine, settings and number. */
  private guardrailAt({
    monitor,
    evaluator,
    recoveryDisabled,
  }: {
    monitor: EnabledGuardrailMonitor;
    evaluator: Evaluator;
    recoveryDisabled: boolean;
  }): EnabledGuardrailMonitor {
    const { config } = evaluator;
    const record =
      config !== null && typeof config === "object" && !Array.isArray(config) ? config : null;
    const parameters =
      monitor.parameters !== null &&
      typeof monitor.parameters === "object" &&
      !Array.isArray(monitor.parameters)
        ? monitor.parameters
        : null;
    const { settings } = resolveEvaluatorEffectiveSettings({
      config: record,
      parameters,
      evaluatorRecordType: evaluator.type,
      recoveryDisabled,
    });
    const verdict = readVerdictEngine(evaluator);
    return enabledGuardrailMonitorSchema.parse({
      ...monitor,
      checkType: resolveEvaluatorEngine({
        config: record,
        checkType: monitor.checkType,
        evaluator,
      }),
      parameters: settings ?? monitor.parameters,
      workflowId: evaluator.type === "workflow" ? evaluator.workflowId : monitor.workflowId,
      evaluatorVersion: evaluator.version ?? null,
      verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
    });
  }

  async getById(input: MonitorIdInput): Promise<MonitorWithEvaluator> {
    const parsed = monitorIdInputSchema.parse(input);
    const monitor = await this.options.repository.findById(parsed);

    if (!monitor) throw new MonitorNotFoundError(parsed.id);

    return this.readable(monitor);
  }

  async findById(input: MonitorIdInput): Promise<MonitorWithEvaluator | undefined> {
    const monitor = await this.options.repository.findById(monitorIdInputSchema.parse(input));
    return monitor ? this.readable(monitor) : undefined;
  }

  async findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]> {
    const monitors = await this.options.repository.findBySlug(input);
    return Promise.all(monitors.map((monitor) => this.readable(monitor)));
  }

  /** What runs by itself on the models. A pinned label's version says whose settings apply. */
  async findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRun[]> {
    const { models } = input;
    const rows = await this.options.repository.findEnabledOnModels(input);
    return Promise.all(
      rows.map(async (row) => {
        const { evaluatorId, evaluatorLabel: label, projectId } = row;
        const isNamed = models.some((model) => Object.values(row.parameters ?? {}).includes(model));
        if (evaluatorId === null || label === null || !isNamed) {
          return monitorModelRunOf({ row, models });
        }
        const evaluator = await this.options.evaluators.findById({ id: evaluatorId, projectId });
        const pinned =
          evaluator && (await this.options.evaluators.atLabelOrLatest({ evaluator, label }));
        return monitorModelRunOf({ row: pinned ? { ...row, evaluator: pinned } : row, models });
      }),
    );
  }

  /** The monitor as it runs: its evaluator at the pinned label, else the latest, numbered. */
  private async readable(
    monitor: MonitorWithEvaluator,
    versions = new Map<string, Promise<Evaluator>>(),
  ): Promise<MonitorWithEvaluator> {
    if (!monitor.evaluator) return monitor;
    const label = monitor.evaluatorLabel ?? null;
    const key = JSON.stringify([monitor.evaluator.id, label]);
    const read =
      versions.get(key) ??
      this.options.evaluators.atLabelOrLatest({ evaluator: monitor.evaluator, label });
    versions.set(key, read);
    return { ...monitor, evaluator: await read };
  }

  /** Fills `createdBy` and `updatedBy`; a monitor with no recorded creator keeps null. */
  private async withPeople<T extends Monitor>(monitors: T[]): Promise<T[]> {
    const ids = [...new Set(monitors.flatMap((row) => [row.createdById, row.updatedById]))].filter(
      (id): id is string => typeof id === "string",
    );
    const profiles = ids.length ? await this.options.users.getProfiles({ userIds: ids }) : [];
    const people = new Map(
      profiles.map((user) => [user.id, { id: user.id, name: user.name ?? user.email }]),
    );
    const person = (id: string | null | undefined) => (id ? (people.get(id) ?? null) : null);
    return monitors.map((row) => ({
      ...row,
      createdBy: person(row.createdById),
      updatedBy: person(row.updatedById),
    }));
  }

  getAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]> {
    return this.options.repository.findAllByIds(input);
  }

  findUnreadableQuerySettings(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorStoredQuerySetting[]> {
    return this.options.repository.findUnreadableQuerySettings(input);
  }

  async toggle(input: MonitorToggleInput): Promise<{ success: true }> {
    await this.options.repository.setEnabled(monitorToggleInputSchema.parse(input));

    return { success: true };
  }

  /** Refuses what {@link create} refuses, and writes nothing. */
  async assertCreatable({
    matchPlan: _matchPlan,
    ...input
  }: Planned<MonitorCreateInput>): Promise<void> {
    const parsed = monitorCreateInputSchema.parse(input);
    if (!parsed.evaluatorId) throw new MonitorEvaluatorRequiredError();
    const evaluator = await this.options.evaluators.getById({
      id: parsed.evaluatorId,
      projectId: parsed.projectId,
    });
    await this.parameters.assertWillRun({ evaluator, parameters: parsed.parameters });
    await MonitorEvaluatorInputsService.create(this.options).assertMapped(parsed);
  }

  async create({ matchPlan, ...input }: Planned<MonitorCreateInput>): Promise<Monitor> {
    await this.assertCreatable(input);
    const parsed = monitorCreateInputSchema.parse(input);
    const name = await this.uniqueName(parsed.projectId, parsed.name);
    const id = parsed.id ?? this.options.generateId();

    return this.options.repository.create({
      ...parsed,
      ...(parsed.level === undefined ? {} : { level: storedMonitorLevel(parsed.level) }),
      ...(matchPlan === undefined ? {} : { matchPlan }),
      id,
      name,
      slug: `${slugifyMonitorName(name)}-${id.slice(-5)}`,
      mappings: monitorMappingsInputSchema.parse(parsed.mappings),
      // A create always names its preconditions, so a query match answers to them (ADR-274).
      preconditionsAfterQuery: true,
    });
  }

  /** Refuses what {@link update} refuses, and writes nothing. */
  async assertUpdatable(input: MonitorUpdateInput): Promise<void> {
    const parsed = monitorUpdateInputSchema.parse(input);
    const { evaluatorId, projectId } = parsed;
    if (evaluatorId === null) throw new MonitorEvaluatorRequiredError();
    if (evaluatorId !== undefined) {
      await this.options.evaluators.getById({ id: evaluatorId, projectId });
    }
    await MonitorEvaluatorInputsService.create(this.options).assertMapped(parsed);
  }

  async update({
    matchPlan,
    cappedUntil,
    systemCreated,
    evaluatorSince,
    preconditionsAfterQuery,
    keepsCheckType,
    read,
    ...input
  }: MonitorUpdateWrite): Promise<Monitor> {
    await this.assertUpdatable(input);
    const parsed = monitorUpdateInputSchema.parse(input);

    return this.options.repository.update({
      ...parsed,
      ...(parsed.level === undefined ? {} : { level: storedMonitorLevel(parsed.level) }),
      ...(matchPlan === undefined ? {} : { matchPlan }),
      ...(cappedUntil === undefined ? {} : { cappedUntil }),
      ...(systemCreated === undefined ? {} : { systemCreated }),
      ...(evaluatorSince === undefined ? {} : { evaluatorSince }),
      ...(preconditionsAfterQuery === undefined ? {} : { preconditionsAfterQuery }),
      ...(keepsCheckType === undefined ? {} : { keepsCheckType }),
      ...(read === undefined ? {} : { read }),
      // Null keeps an evaluator's defaults; an empty mapping gives a custom one no input at all.
      mappings: parsed.mappings === null ? null : monitorMappingsInputSchema.parse(parsed.mappings),
    });
  }

  /** @see MonitorParametersService.assertPatchWillRun */
  assertPatchParametersWillRun(input: {
    existing: MonitorWithEvaluator;
    changes: MonitorPatchInput["changes"];
  }): Promise<void> {
    return this.parameters.assertPatchWillRun(input);
  }

  async delete(input: MonitorIdInput): Promise<{ success: true }> {
    const parsed = monitorIdInputSchema.parse(input);
    await this.options.repository.delete(parsed);
    await this.recordDeleted({ projectId: parsed.projectId, monitorIds: [parsed.id] });

    return { success: true };
  }

  async deleteForExperiment(input: { projectId: string; experimentId: string }): Promise<void> {
    const published = (await this.options.repository.findByExperiment(input)).map(({ id }) => id);
    // By the ids read, so every monitor removed is one whose deleted fact is recorded.
    await this.options.repository.deleteForExperiment({ ...input, ids: published });
    await this.recordDeleted({ projectId: input.projectId, monitorIds: published });
  }

  /** Removes the monitors still running a deleted evaluator; a rerun finds none left. */
  async deleteByEvaluator(input: { projectId: string; evaluatorId: string }): Promise<void> {
    const monitors = await this.findByEvaluator(input);
    for (const monitor of monitors) {
      await this.options.repository.delete({ id: monitor.id, projectId: input.projectId });
      await this.recordDeleted({ projectId: input.projectId, monitorIds: [monitor.id] });
    }
  }

  /** Each removed monitor's deleted fact, which automation reacts to (monitor-deleted-fact). */
  private async recordDeleted(input: { projectId: string; monitorIds: string[] }): Promise<void> {
    for (const monitorId of input.monitorIds) {
      await this.options.lifecycleFacts?.recordMonitorDeleted({
        projectId: input.projectId,
        monitorId,
      });
    }
  }

  /**
   * Publishing again rewrites the preconditions and keeps the row's query, so the query-only mark
   * is stored again from the query as read; a row changed since is read once more (ADR-274).
   */
  async upsertForExperiment(
    input: MonitorExperimentUpsertInput,
    { retried = false }: { retried?: boolean } = {},
  ): Promise<Monitor> {
    const parsed = monitorExperimentUpsertInputSchema.parse(input);
    const executionMode = monitorExecutionModeSchema.parse(parsed.executionMode);
    const [existing] = await this.options.repository.findByExperiment({
      projectId: parsed.projectId,
      experimentId: parsed.experimentId,
    });

    try {
      return await this.options.repository.upsertForExperiment({
        ...parsed,
        // A monitor the experiment already owns keeps its id; the generator only
        // answers for the row this call may have to create.
        id: this.options.generateId(),
        mappings: monitorMappingsInputSchema.parse(parsed.mappings),
        executionMode,
        preconditions: storedPreconditionsOf({
          input: {
            executionMode,
            preconditions: monitorPreconditionsSchema.parse(parsed.preconditions),
          },
          columns: {},
          existing,
        }),
        ...(existing ? { read: monitorReadOf(existing) } : {}),
      });
    } catch (error) {
      if (!existing || retried || !(error instanceof MonitorNotFoundError)) throw error;
      return this.upsertForExperiment(input, { retried: true });
    }
  }

  async isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }> {
    const parsed = monitorNameAvailabilityInputSchema.parse(input);
    const holder = await this.options.repository.findIdByName(parsed);

    return { available: holder === undefined || holder === parsed.checkId };
  }

  async replicate({ matchPlan, ...input }: Planned<MonitorReplicationInput>): Promise<Monitor> {
    const parsed = monitorReplicationInputSchema.parse(input);
    const source = await this.getById({
      id: parsed.sourceMonitorId,
      projectId: parsed.sourceProjectId,
    });
    const unreadable = await this.options.repository.findUnreadableQuerySettings({
      id: source.id,
      projectId: parsed.sourceProjectId,
    });
    if (unreadable.length > 0) {
      throw new MonitorQueryInvalidError(unreadable.map(unreadableQuerySettingIssue));
    }

    if (parsed.evaluatorId) {
      await this.options.evaluators.getById({
        id: parsed.evaluatorId,
        projectId: parsed.targetProjectId,
      });
    }

    const name = await this.uniqueName(parsed.targetProjectId, source.name);
    const id = this.options.generateId();

    // Replicas start disabled: a real-time evaluator runs (and bills) on every
    // matching trace, so the reader opts in after reviewing it in the target
    // project rather than having it fire the moment it is replicated.
    const replica = await this.options.repository.createReplica({
      ...source,
      ...(matchPlan === undefined ? {} : { matchPlan }),
      id,
      projectId: parsed.targetProjectId,
      experimentId: null,
      evaluatorId: parsed.evaluatorId,
      // Deploy labels stay with the source evaluator; the copy runs the latest.
      evaluatorLabel: null,
      createdById: parsed.actorId ?? null,
      updatedById: parsed.actorId ?? null,
      createdBy: undefined,
      updatedBy: undefined,
      name,
      slug: `${slugifyMonitorName(name)}-${id.slice(-5)}`,
      enabled: false,
      cappedUntil: null,
    });
    // Automation copies the source's follow-up actions onto the replica from this fact.
    await this.options.lifecycleFacts?.recordMonitorReplicated({
      projectId: parsed.targetProjectId,
      monitorId: replica.id,
      sourceProjectId: parsed.sourceProjectId,
      sourceMonitorId: source.id,
      actorId: parsed.actorId ?? null,
    });

    return replica;
  }

  private async uniqueName(projectId: string, baseName: string): Promise<string> {
    if (await this.isFree(projectId, baseName)) return baseName;

    let suffix = 2;

    while (!(await this.isFree(projectId, `${baseName} (${suffix})`))) {
      suffix += 1;
    }

    return `${baseName} (${suffix})`;
  }

  private async isFree(projectId: string, name: string): Promise<boolean> {
    return (await this.options.repository.findIdByName({ projectId, name })) === undefined;
  }
}
