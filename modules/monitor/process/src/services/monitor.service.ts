import { isDeepStrictEqual } from "node:util";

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
  MonitorEvaluatorInputsUnmappedError,
  MonitorEvaluatorRequiredError,
  MonitorNotFoundError,
  MonitorParametersUnusedError,
  MonitorQueryInvalidError,
  monitorCreateInputSchema,
  monitorEnabledGuardrailInputSchema,
  monitorExecutionModeSchema,
  monitorExperimentUpsertInputSchema,
  monitorIdInputSchema,
  monitorMappingsInputSchema,
  monitorNameAvailabilityInputSchema,
  monitorSettingsSchema,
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
  type MonitorNameAvailabilityInput,
  type MonitorPatchInput,
  type MonitorReplicationInput,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { UserApi } from "@langwatch/user-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { unreadableQuerySettingIssue } from "../rules/monitor-query.rules.ts";
import { slugifyMonitorName } from "../rules/monitor-slug.rules.ts";
import type { MonitorLifecycleFactsService } from "./monitor-lifecycle-facts.service.ts";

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

const logger = createLogger("langwatch:monitor:service");

/** Everything a monitor row is written and read through. */
export class MonitorService {
  static create(options: MonitorServiceOptions): MonitorService {
    return new MonitorService(options);
  }

  private constructor(private readonly options: MonitorServiceOptions) {}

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
    const recoveryDisabled = await this.readRecoveryDisabled();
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

  /** `matchPlan` is derived from the query by the caller, never taken from a writer. */
  async create({
    matchPlan,
    ...input
  }: MonitorCreateInput & { matchPlan?: MonitorMatchPlan | null }): Promise<Monitor> {
    const parsed = monitorCreateInputSchema.parse(input);

    if (!parsed.evaluatorId) throw new MonitorEvaluatorRequiredError();

    const evaluator = await this.options.evaluators.getById({
      id: parsed.evaluatorId,
      projectId: parsed.projectId,
    });
    await this.assertParametersWillRun({ evaluator, parameters: parsed.parameters });
    const mappings = monitorMappingsInputSchema.parse(parsed.mappings);
    await this.assertInputsMapped({
      projectId: parsed.projectId,
      evaluatorId: parsed.evaluatorId,
      mappings,
      query: parsed.query,
    });

    const name = await this.uniqueName(parsed.projectId, parsed.name);
    const id = this.options.generateId();

    return this.options.repository.create({
      ...parsed,
      ...(parsed.level === undefined ? {} : { level: storedMonitorLevel(parsed.level) }),
      ...(matchPlan === undefined ? {} : { matchPlan }),
      id,
      name,
      slug: `${slugifyMonitorName(name)}-${id.slice(-5)}`,
      mappings,
    });
  }

  async update({
    matchPlan,
    cappedUntil,
    ...input
  }: MonitorUpdateInput & {
    matchPlan?: MonitorMatchPlan | null;
    cappedUntil?: null;
  }): Promise<Monitor> {
    const parsed = monitorUpdateInputSchema.parse(input);

    if (parsed.evaluatorId === null) throw new MonitorEvaluatorRequiredError();

    if (parsed.evaluatorId !== undefined) {
      await this.options.evaluators.getById({
        id: parsed.evaluatorId,
        projectId: parsed.projectId,
      });
    }
    const mappings = monitorMappingsInputSchema.parse(parsed.mappings);
    const existing =
      parsed.evaluatorId === undefined || parsed.query === undefined
        ? await this.options.repository.findById({ id: parsed.id, projectId: parsed.projectId })
        : undefined;
    const evaluatorId = parsed.evaluatorId ?? existing?.evaluatorId;
    if (evaluatorId) {
      await this.assertInputsMapped({
        projectId: parsed.projectId,
        evaluatorId,
        mappings,
        query: parsed.query === undefined ? existing?.query : parsed.query,
      });
    }

    return this.options.repository.update({
      ...parsed,
      ...(parsed.level === undefined ? {} : { level: storedMonitorLevel(parsed.level) }),
      ...(matchPlan === undefined ? {} : { matchPlan }),
      ...(cappedUntil === undefined ? {} : { cappedUntil }),
      slug: slugifyMonitorName(parsed.name),
      mappings,
    });
  }

  /**
   * A workflow or code evaluator reads its inputs under their own names, so one left unmapped
   * runs on an empty value and scores zero. A monitor whose statement selects its variables
   * maps nothing here. Spec: modules/monitor/specs/monitor-custom-evaluator-inputs.feature
   */
  private async assertInputsMapped(input: {
    projectId: string;
    evaluatorId: string;
    mappings: { mapping: Record<string, unknown> } | null;
    query: unknown;
  }): Promise<void> {
    if (input.query) return;
    const evaluator = await this.options.evaluators.findByIdWithFields({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    if (!evaluator || (evaluator.type !== "workflow" && evaluator.type !== "code")) return;
    const mapped = new Set(Object.keys(input.mappings?.mapping ?? {}));
    const unmapped = evaluator.fields
      .filter((field) => !field.optional && !mapped.has(field.identifier))
      .map((field) => field.identifier);
    if (unmapped.length > 0) throw new MonitorEvaluatorInputsUnmappedError(unmapped);
  }

  /**
   * Checks a patch against the evaluator the monitor runs with afterwards: the
   * one it moves to, else its own when the patch names parameters. A move
   * re-checks the stored parameters too.
   */
  async assertPatchParametersWillRun(input: {
    existing: MonitorWithEvaluator;
    changes: MonitorPatchInput["changes"];
  }): Promise<void> {
    const { existing, changes } = input;
    // Clearing the evaluator is refused by the update itself, ahead of any parameters.
    if (changes.evaluatorId === null) return;
    const scope = { projectId: existing.projectId };
    let evaluator: Evaluator | undefined;

    if (changes.evaluatorId) {
      evaluator = await this.options.evaluators.getById({ ...scope, id: changes.evaluatorId });
    } else if (changes.parameters !== undefined && existing.evaluatorId) {
      evaluator = await this.options.evaluators.findById({ ...scope, id: existing.evaluatorId });
    }
    if (!evaluator) return;

    const stored = monitorSettingsSchema.safeParse(existing.parameters);
    await this.assertParametersWillRun({
      evaluator,
      parameters: changes.parameters ?? (stored.success ? stored.data : undefined),
    });
  }

  /**
   * Refuses `parameters` the run would never read: the runner hands the judge
   * the evaluator's own settings whenever it has some, so parameters that
   * disagree with them would read back as the configuration while never running.
   */
  private async assertParametersWillRun(input: {
    evaluator: Pick<Evaluator, "id" | "type" | "config">;
    parameters: Record<string, unknown> | undefined;
  }): Promise<void> {
    const { evaluator, parameters } = input;
    if (!parameters || Object.keys(parameters).length === 0) return;

    const { config } = evaluator;
    const { settings, source } = resolveEvaluatorEffectiveSettings({
      config:
        config !== null && typeof config === "object" && !Array.isArray(config) ? config : null,
      parameters,
      evaluatorRecordType: evaluator.type,
      recoveryDisabled: await this.readRecoveryDisabled(),
    });
    if (source === "monitor-parameters" || isDeepStrictEqual(settings, parameters)) return;

    throw new MonitorParametersUnusedError(evaluator.id);
  }

  /** The operator's rollback switch; unreadable leaves recovery active, as the runner does. */
  private async readRecoveryDisabled(): Promise<boolean> {
    try {
      return await this.options.featureFlags.isEnabled("ops_evaluator_settings_recovery_disabled", {
        kind: "system",
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Settings-recovery rollback flag could not be read, leaving recovery active",
      );

      return false;
    }
  }

  async delete(input: MonitorIdInput): Promise<{ success: true }> {
    const parsed = monitorIdInputSchema.parse(input);
    await this.options.repository.delete(parsed);
    await this.recordDeleted({ projectId: parsed.projectId, monitorIds: [parsed.id] });

    return { success: true };
  }

  async deleteForExperiment(input: { projectId: string; experimentId: string }): Promise<void> {
    const published = (await this.options.repository.findAll({ projectId: input.projectId }))
      .filter((monitor) => monitor.experimentId === input.experimentId)
      .map((monitor) => monitor.id);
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

  async upsertForExperiment(input: MonitorExperimentUpsertInput): Promise<Monitor> {
    const parsed = monitorExperimentUpsertInputSchema.parse(input);

    return this.options.repository.upsertForExperiment({
      ...parsed,
      // A monitor the experiment already owns keeps its id; the generator only
      // answers for the row this call may have to create.
      id: this.options.generateId(),
      mappings: monitorMappingsInputSchema.parse(parsed.mappings),
      executionMode: monitorExecutionModeSchema.parse(parsed.executionMode),
    });
  }

  async isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }> {
    const parsed = monitorNameAvailabilityInputSchema.parse(input);
    const holder = await this.options.repository.findIdByName(parsed);

    return { available: holder === undefined || holder === parsed.checkId };
  }

  async replicate(input: MonitorReplicationInput): Promise<Monitor> {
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
      mappings: source.mappings ?? { mapping: {}, expansions: [] },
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
