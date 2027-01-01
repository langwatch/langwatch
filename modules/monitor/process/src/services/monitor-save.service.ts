import {
  MonitorChangedError,
  MonitorNotFoundError,
  monitorSettingsSchema,
  storedMonitorLevel,
  type Monitor,
  type MonitorCreateInput,
  type MonitorPatchInput,
  type MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { fromDate, nowInstant, type Instant } from "@langwatch/time";

import { resumesOnSave } from "../rules/monitor-auto-pause.rules.ts";
import { assertMonitorCheckRunnable } from "../rules/monitor-check.rules.ts";
import {
  keepsMarkedSettings,
  monitorReadOf,
  storedPreconditionsOf,
} from "../rules/monitor-move.rules.ts";
import type { MonitorQueryColumns } from "../rules/monitor-query-write.rules.ts";
import { keepsSystemStatement } from "../rules/monitor-system-created.rules.ts";
import { monitorWriteMarksOf } from "../rules/monitor-write-marks.rules.ts";
import type { MonitorDependencyService } from "./monitor-dependency.service.ts";
import type { MonitorQueryService } from "./monitor-query.service.ts";
import type { MonitorService } from "./monitor.service.ts";

type MonitorSaveServiceOptions = Readonly<{
  monitors: Pick<
    MonitorService,
    | "create"
    | "assertCreatable"
    | "update"
    | "assertUpdatable"
    | "getById"
    | "getAllByIds"
    | "findUnreadableQuerySettings"
    | "assertPatchParametersWillRun"
  >;
  queries: Pick<MonitorQueryService, "columnsFor" | "forReaders">;
  dependencies: Pick<MonitorDependencyService, "assertSavable">;
}>;

type MonitorSave = {
  input: MonitorUpdateInput;
  isFullSave: boolean;
  /** Whether this write is the fix a monitor that paused itself waits for. */
  canResume: boolean;
  namesPreconditions: boolean;
  kept: { keepsCheckType?: true };
  /** The updatedAt the caller read the monitor at, which the write holds to. */
  revision?: Instant | undefined;
};

/**
 * Writes a monitor's settings with the columns its query derives, and answers it as a reader
 * sees it. ADR-274. @see modules/monitor/specs/monitor-move-to-queries.feature
 */
export class MonitorSaveService {
  static create(options: MonitorSaveServiceOptions): MonitorSaveService {
    return new MonitorSaveService(options);
  }

  private constructor(private readonly options: MonitorSaveServiceOptions) {}

  /** Writes the query fields only where the project has them, with the plan derived from them. */
  async create(input: MonitorCreateInput): Promise<Monitor> {
    return this.asReaderSees(await this.options.monitors.create(await this.createWrite(input)));
  }

  /** Refuses what {@link create} refuses, and writes nothing. */
  async assertCreatable(input: MonitorCreateInput): Promise<void> {
    await this.options.monitors.assertCreatable(await this.createWrite(input));
  }

  private async createWrite(
    input: MonitorCreateInput,
  ): Promise<Parameters<MonitorService["create"]>[0]> {
    assertMonitorCheckRunnable(input);
    const columns = await this.options.queries.columnsFor({
      projectId: input.projectId,
      write: input,
      isSystemStatement: input.systemCreated === true,
    });
    await this.options.dependencies.assertSavable({
      projectId: input.projectId,
      matchPlan: columns.matchPlan,
    });
    return {
      ...input,
      ...columns,
      preconditions: storedPreconditionsOf({ input, columns, existing: undefined }),
    };
  }

  async update(input: MonitorUpdateInput): Promise<Monitor> {
    assertMonitorCheckRunnable(input);
    return this.save({
      input,
      isFullSave: true,
      canResume: true,
      namesPreconditions: true,
      kept: {},
    });
  }

  /**
   * Applies a partial change, keeping every field the caller did not mention; with a revision, only
   * to the monitor as the caller read it, where naming the query resumes one that paused itself.
   */
  async patch(input: MonitorPatchInput): Promise<Monitor> {
    return this.save(await this.patchSave(input));
  }

  /** Refuses what {@link patch} refuses, and writes nothing. */
  async assertPatchable(input: MonitorPatchInput): Promise<void> {
    const save = await this.patchSave(input);
    const planned = await this.planned(save);
    const { matchPlan: _matchPlan, cappedUntil: _cappedUntil, ...columns } = planned.columns;
    await this.options.monitors.assertUpdatable({ ...planned.input, ...columns, ...save.kept });
  }

  private async patchSave(input: MonitorPatchInput): Promise<MonitorSave> {
    const { id, projectId, changes, revision } = input;
    const existing = await this.options.monitors.getById({ id, projectId });
    await this.options.monitors.assertPatchParametersWillRun({ existing, changes });
    assertPatchedCheckRunnable({ existing, changes });

    return {
      isFullSave: false,
      canResume: revision !== undefined && changes.query !== undefined,
      namesPreconditions: changes.preconditions !== undefined,
      kept: changes.checkType === undefined ? { keepsCheckType: true } : {},
      revision: revision && fromDate(revision),
      input: {
        id,
        projectId,
        name: changes.name ?? existing.name,
        checkType: changes.checkType ?? existing.checkType,
        executionMode: changes.executionMode ?? existing.executionMode,
        preconditions: changes.preconditions ?? existing.preconditions,
        parameters: patchedParametersOf({ existing, changes }),
        mappings: changes.mappings !== undefined ? changes.mappings : existing.mappings,
        sample: changes.sample ?? existing.sample,
        enabled: changes.enabled,
        evaluatorId: changes.evaluatorId,
        evaluatorLabel: changes.evaluatorLabel,
        actorId: input.actorId,
        level: changes.level,
        query: changes.query,
        endRule: changes.endRule,
        schedule: changes.schedule,
        dailyCapUsd: changes.dailyCapUsd,
        threadIdleTimeout: changes.threadIdleTimeout,
      },
    };
  }

  /** The monitor as a reader of the project sees it. */
  async asReaderSees(monitor: Monitor): Promise<Monitor> {
    const [shown] = await this.options.queries.forReaders({
      projectId: monitor.projectId,
      monitors: [monitor],
    });
    return shown ?? monitor;
  }

  /** The write as it lands beside the monitor it changes, refused where it cannot be saved. */
  private async planned({
    input: given,
    isFullSave,
    kept,
    revision,
  }: Pick<MonitorSave, "input" | "isFullSave" | "kept" | "revision">): Promise<{
    existing: Monitor | undefined;
    input: MonitorUpdateInput;
    columns: MonitorQueryColumns;
  }> {
    const [[existing], unreadable] = await Promise.all([
      this.options.monitors.getAllByIds({ monitorIds: [given.id], projectId: given.projectId }),
      this.options.monitors.findUnreadableQuerySettings({
        id: given.id,
        projectId: given.projectId,
      }),
    ]);
    assertUnchanged({ existing, revision });
    const input = asWritten({ given, kept, existing });
    const columns = await this.options.queries.columnsFor({
      projectId: input.projectId,
      write: input,
      existing,
      unreadable,
      isJudgeSavedNext: isFullSave,
      isSystemStatement: keepsSystemStatement({ existing, write: input }),
    });
    await this.options.dependencies.assertSavable({
      projectId: input.projectId,
      monitorId: input.id,
      matchPlan: columns.matchPlan,
    });
    return { existing, input, columns };
  }

  /**
   * Writes the monitor; only a full save names a judge saved after it. Naming the preconditions, or
   * a first query, makes a match answer to them (ADR-274); any other patch keeps the mark, so an
   * older query row stays as is (ADR-239).
   */
  private async save({
    input: given,
    isFullSave,
    canResume,
    namesPreconditions,
    kept,
    revision,
    retried = false,
  }: MonitorSave & { retried?: boolean }): Promise<Monitor> {
    const { existing, input, columns } = await this.planned({
      input: given,
      isFullSave,
      kept,
      revision,
    });
    const write = {
      ...input,
      ...columns,
      ...(input.level === undefined ? {} : { level: storedMonitorLevel(input.level) }),
    };
    const resumed = canResume && resumesOnSave({ existing, write: input });
    const addsFirstQuery = !existing?.query && typeof columns.query === "string";
    // The query-only mark reads the settings this write keeps, so it holds to the row (ADR-274).
    // So does a save that says on: the upgrade may have switched PII detection off meanwhile.
    const holds =
      revision !== undefined || keepsMarkedSettings({ input, columns }) || input.enabled === true;
    const read = existing && holds && monitorReadOf(existing);
    try {
      return await this.asReaderSees(
        await this.options.monitors.update({
          ...input,
          ...columns,
          preconditions: storedPreconditionsOf({ input, columns, existing }),
          ...monitorWriteMarksOf({ existing, write, now: nowInstant() }),
          ...(resumed ? { enabled: true } : {}),
          ...(namesPreconditions || addsFirstQuery
            ? { preconditionsAfterQuery: true as const }
            : {}),
          ...kept,
          ...(read ? { read } : {}),
        }),
      );
    } catch (error) {
      if (!read || retried || !(error instanceof MonitorNotFoundError)) throw error;
      return this.save({
        input: retriedInput({ given, read: existing }),
        isFullSave,
        canResume,
        namesPreconditions,
        kept,
        revision,
        retried: true,
      });
    }
  }
}

/**
 * The settings a patch leaves: its own, else the stored ones. Stored settings that no longer parse
 * become an empty object, so a monitor whose evaluator changed shape stays editable.
 */
function patchedParametersOf({
  existing,
  changes,
}: Pick<MonitorPatchInput, "changes"> & { existing: Monitor }): MonitorUpdateInput["parameters"] {
  if (changes.parameters) return changes.parameters;
  const stored = monitorSettingsSchema.safeParse(existing.parameters);
  return stored.success ? stored.data : {};
}

/** Checks what the patch leaves when it names the type or the settings; other edits stay free. */
function assertPatchedCheckRunnable({
  existing,
  changes,
}: {
  existing: Monitor;
  changes: MonitorPatchInput["changes"];
}): void {
  if (changes.checkType === undefined && changes.parameters === undefined) return;
  assertMonitorCheckRunnable({
    checkType: changes.checkType ?? existing.checkType,
    parameters: patchedParametersOf({ existing, changes }),
  });
}

function assertUnchanged({
  existing,
  revision,
}: {
  existing: Monitor | undefined;
  revision: Instant | undefined;
}): void {
  if (!existing || revision === undefined) return;
  if (existing.updatedAt.getTime() !== revision.epochMilliseconds) {
    throw new MonitorChangedError(existing.id);
  }
}

/** What a stale save sends again: one that was on when read keeps the switch as stored now. */
function retriedInput({
  given,
  read,
}: {
  given: MonitorUpdateInput;
  read: Monitor;
}): MonitorUpdateInput {
  return read.enabled && given.enabled ? { ...given, enabled: undefined } : given;
}

/** The write as it lands: one that keeps the check type is judged by the stored one. */
function asWritten({
  given,
  kept,
  existing,
}: {
  given: MonitorUpdateInput;
  kept: { keepsCheckType?: true };
  existing: Monitor | undefined;
}): MonitorUpdateInput {
  if (!kept.keepsCheckType || !existing) return given;
  return { ...given, checkType: existing.checkType };
}
