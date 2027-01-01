import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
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
  monitorsOfEvaluatorInputSchema,
  monitorMappingsInputSchema,
  monitorPreconditionsSchema,
  monitorReplicationInputSchema,
  monitorToggleInputSchema,
  monitorUpdateInputSchema,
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
  type MonitorModelCount,
  type MonitorPromptConditions,
  type MonitorPromptConditionsQuery,
  type MonitorNameAvailabilityInput,
  type MonitorPatchInput,
  type MonitorReplicationInput,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorsOfEvaluatorInput,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { monitorReadOf, storedPreconditionsOf } from "../rules/monitor-move.rules.ts";
import { unreadableQuerySettingIssue } from "../rules/monitor-query.rules.ts";
import { slugifyMonitorName } from "../rules/monitor-slug.rules.ts";
import { monitorWriteMarksOf } from "../rules/monitor-write-marks.rules.ts";
import { MonitorEvaluatorInputsService } from "./monitor-evaluator-inputs.service.ts";
import type { MonitorLifecycleFactsService } from "./monitor-lifecycle-facts.service.ts";
import { MonitorNameService } from "./monitor-name.service.ts";
import { MonitorParametersService } from "./monitor-parameters.service.ts";
import { MonitorPiiSwitchService } from "./monitor-pii-switch.service.ts";

type MonitorUpdateWrite = MonitorUpdateInput &
  Omit<Parameters<MonitorRepository["update"]>[0], keyof MonitorUpdateInput>;

/** An update as it is checked: whether it keeps its check type, and the row it was decided on. */
type MonitorUpdateChecked = MonitorUpdateInput &
  Pick<MonitorUpdateWrite, "keepsCheckType" | "read">;

/** `matchPlan` is derived from the query by the caller, never taken from a writer. */
type Planned<T> = T & { matchPlan?: MonitorMatchPlan | null | undefined };

type MonitorServiceOptions = {
  repository: MonitorRepository;
  evaluators: Pick<
    EvaluatorApi,
    "getById" | "findById" | "findByIdWithFields" | "atLabelOrLatest" | "detectedPiiBeforePayer"
  >;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  users: Pick<UserApi, "getProfiles">;
  /** Whether the project's plan or licence includes paid PII detection. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;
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

  private readonly names: MonitorNameService;
  private readonly parameters: MonitorParametersService;
  private readonly piiSwitch: MonitorPiiSwitchService;

  private constructor(private readonly options: MonitorServiceOptions) {
    this.names = MonitorNameService.create(options);
    this.parameters = MonitorParametersService.create(options);
    this.piiSwitch = MonitorPiiSwitchService.create(options);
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

  /** The same, each told whether its PII detection is older than the price. */
  withPiiAge(
    input: Parameters<MonitorPiiSwitchService["withPiiAge"]>[0],
  ): Promise<MonitorWithEvaluator[]> {
    return this.piiSwitch.withPiiAge(input);
  }

  async findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<{ id: string; name: string }[]> {
    return this.options.repository.findByEvaluator(monitorsOfEvaluatorInputSchema.parse(input));
  }

  async findGuardrailsByEvaluator(
    input: MonitorsOfEvaluatorInput,
  ): Promise<MonitorWithEvaluator[]> {
    const guardrails = await this.options.repository.findGuardrailsByEvaluator(
      monitorsOfEvaluatorInputSchema.parse(input),
    );
    const versions = new Map<string, Promise<Evaluator>>();
    return Promise.all(guardrails.map((guardrail) => this.readable(guardrail, versions)));
  }

  async listEnabledGuardrailMonitors(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> {
    const parsed = monitorEnabledGuardrailInputSchema.parse(input);
    const monitors = await this.options.repository.findEnabledGuardrails(parsed);
    if (monitors.length === 0) return [];
    return this.parameters.guardrailsAsTheyRun({ projectId: parsed.projectId, monitors });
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

  /** What runs by itself on the models. */
  async findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRun[]> {
    const rows = await this.options.repository.findEnabledOnModels(input);
    return this.parameters.modelRunsOf({ rows, models: input.models });
  }

  /** Monitors on one of the models by their own settings, counted per model and project. */
  async countByOwnModel({ models }: { models: readonly string[] }): Promise<MonitorModelCount[]> {
    const rows = await this.options.repository.findNamingModels({ models });
    return this.parameters.ownModelCountsOf({ rows, models });
  }

  /** Reads on until `limit` monitors run their own prompt: one that does not never ends paging. */
  async findPromptConditions({
    afterMonitorId,
    limit = Number.POSITIVE_INFINITY,
  }: MonitorPromptConditionsQuery): Promise<MonitorPromptConditions[]> {
    const found: MonitorPromptConditions[] = [];
    let after = afterMonitorId;
    while (found.length < limit) {
      const rows = await this.options.repository.findWithPromptTags({
        afterMonitorId: after,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      for (const row of await this.parameters.promptConditionsOf(rows)) found.push(row);
      after = rows.at(-1)?.monitorId;
      if (rows.length < limit) break;
    }
    return found.slice(0, limit);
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
    const parsed = monitorToggleInputSchema.parse(input);
    await this.piiSwitch.onToggle(parsed);
    await this.options.repository.setEnabled(parsed);

    return { success: true };
  }

  /** Refuses what switching the monitor on with {@link toggle} refuses, and writes nothing. */
  async assertSwitchableOn(input: MonitorIdInput): Promise<void> {
    await this.piiSwitch.onToggle({ ...input, enabled: true });
  }

  /** Refuses what {@link create} refuses, and writes nothing. */
  async assertCreatable({
    matchPlan: _matchPlan,
    ...input
  }: Planned<MonitorCreateInput>): Promise<void> {
    await this.checkCreate(input);
  }

  private async checkCreate(input: MonitorCreateInput): Promise<MonitorCreateInput> {
    const parsed = monitorCreateInputSchema.parse(input);
    if (!parsed.evaluatorId) throw new MonitorEvaluatorRequiredError();
    const evaluator = await this.options.evaluators.getById({
      id: parsed.evaluatorId,
      projectId: parsed.projectId,
    });
    await this.parameters.assertWillRun({ evaluator, parameters: parsed.parameters });
    await MonitorEvaluatorInputsService.create(this.options).assertMapped(parsed);
    await this.piiSwitch.onCreate({ ...parsed, evaluator });
    return parsed;
  }

  async create({ matchPlan, ...input }: Planned<MonitorCreateInput>): Promise<Monitor> {
    const parsed = await this.checkCreate(input);
    const name = await this.names.firstFree({ projectId: parsed.projectId, name: parsed.name });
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
  async assertUpdatable(input: MonitorUpdateChecked): Promise<void> {
    await this.checkUpdate(input);
  }

  private async checkUpdate({ keepsCheckType, read, ...input }: MonitorUpdateChecked): Promise<{
    parsed: MonitorUpdateInput;
    piiAge: Awaited<ReturnType<MonitorPiiSwitchService["onUpdate"]>>;
  }> {
    const parsed = monitorUpdateInputSchema.parse(input);
    const { evaluatorId, projectId } = parsed;
    if (evaluatorId === null) throw new MonitorEvaluatorRequiredError();
    if (evaluatorId !== undefined) {
      await this.options.evaluators.getById({ id: evaluatorId, projectId });
    }
    await MonitorEvaluatorInputsService.create(this.options).assertMapped(parsed);
    const piiAge = await this.piiSwitch.onUpdate({
      ...parsed,
      ...(keepsCheckType === undefined ? {} : { keepsCheckType }),
      ...(read === undefined ? {} : { read }),
    });
    return { parsed, piiAge };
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
    const { parsed, piiAge } = await this.checkUpdate({
      ...input,
      ...(keepsCheckType === undefined ? {} : { keepsCheckType }),
      ...(read === undefined ? {} : { read }),
    });

    return this.options.repository.update({
      ...parsed,
      ...(parsed.level === undefined ? {} : { level: storedMonitorLevel(parsed.level) }),
      ...(matchPlan === undefined ? {} : { matchPlan }),
      ...(cappedUntil === undefined ? {} : { cappedUntil }),
      ...(systemCreated === undefined ? {} : { systemCreated }),
      ...(evaluatorSince === undefined ? {} : { evaluatorSince }),
      ...piiAge,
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
   * is stored again from the query as read; a row changed since is read once more (ADR-274), and
   * one switched off since stays off.
   */
  async upsertForExperiment(
    input: MonitorExperimentUpsertInput,
    { wasOn }: { wasOn?: boolean } = {},
  ): Promise<Monitor> {
    const given = monitorExperimentUpsertInputSchema.parse(input);
    const executionMode = monitorExecutionModeSchema.parse(given.executionMode);
    const [existing] = await this.options.repository.findByExperiment({
      projectId: given.projectId,
      experimentId: given.experimentId,
    });
    const parsed = wasOn && !existing?.enabled ? { ...given, enabled: false } : given;
    const piiAge = await this.piiSwitch.onPublish({ input: parsed, existing });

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
        ...monitorWriteMarksOf({ existing, write: parsed, now: nowInstant() }),
        ...piiAge,
        ...(existing ? { read: monitorReadOf(existing) } : {}),
      });
    } catch (error) {
      const isRetry = wasOn !== undefined;
      if (!existing || isRetry || !(error instanceof MonitorNotFoundError)) throw error;
      return this.upsertForExperiment(input, { wasOn: existing.enabled });
    }
  }

  isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }> {
    return this.names.isAvailable(input);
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

    const name = await this.names.firstFree({
      projectId: parsed.targetProjectId,
      name: source.name,
    });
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
}
