import {
  MonitorNotFoundError,
  monitorSettingsSchema,
  storedMonitorLevel,
  type Monitor,
  type MonitorCreateInput,
  type MonitorPatchInput,
  type MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { fromDate } from "@langwatch/time";

import type { MonitorRead } from "../repositories/monitor.repository.ts";
import { resumesOnSave } from "../rules/monitor-auto-pause.rules.ts";
import { keepsMarkedSettings, storedPreconditionsOf } from "../rules/monitor-move.rules.ts";
import { repurposesMonitor } from "../rules/monitor-system-created.rules.ts";
import type { MonitorDependencyService } from "./monitor-dependency.service.ts";
import type { MonitorQueryService } from "./monitor-query.service.ts";
import type { MonitorService } from "./monitor.service.ts";

type MonitorSaveServiceOptions = Readonly<{
  monitors: Pick<
    MonitorService,
    | "create"
    | "update"
    | "getById"
    | "getAllByIds"
    | "findUnreadableQuerySettings"
    | "assertPatchParametersWillRun"
  >;
  queries: Pick<MonitorQueryService, "columnsFor" | "forReaders">;
  dependencies: Pick<MonitorDependencyService, "assertSavable">;
}>;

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
    const columns = await this.options.queries.columnsFor({
      projectId: input.projectId,
      write: input,
    });
    await this.options.dependencies.assertSavable({
      projectId: input.projectId,
      matchPlan: columns.matchPlan,
    });
    return this.asReaderSees(
      await this.options.monitors.create({
        ...input,
        ...columns,
        preconditions: storedPreconditionsOf({ input, columns, existing: undefined }),
      }),
    );
  }

  update(input: MonitorUpdateInput): Promise<Monitor> {
    return this.save({
      input,
      resumesAutoPause: true,
      namesPreconditions: true,
      kept: {},
    });
  }

  /** Applies a partial change, keeping every field the caller did not mention. */
  async patch(input: MonitorPatchInput): Promise<Monitor> {
    const { id, projectId, changes } = input;
    const existing = await this.options.monitors.getById({ id, projectId });
    await this.options.monitors.assertPatchParametersWillRun({ existing, changes });

    // Settings that no longer parse against their evaluator's schema are
    // replaced with an empty object rather than carried forward, so a monitor
    // whose evaluator changed shape does not fail every later edit.
    const existingParameters = monitorSettingsSchema.safeParse(existing.parameters);

    return this.save({
      resumesAutoPause: false,
      namesPreconditions: changes.preconditions !== undefined,
      kept: changes.checkType === undefined ? { keepsCheckType: true } : {},
      input: {
        id,
        projectId,
        name: changes.name ?? existing.name,
        checkType: changes.checkType ?? existing.checkType,
        executionMode: changes.executionMode ?? existing.executionMode,
        preconditions: changes.preconditions ?? existing.preconditions,
        parameters:
          changes.parameters ?? (existingParameters.success ? existingParameters.data : {}),
        mappings: changes.mappings !== undefined ? changes.mappings : existing.mappings,
        sample: changes.sample ?? existing.sample,
        // A patch names what it changes, so a monitor that paused itself stays paused.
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
    });
  }

  /** The monitor as a reader of the project sees it. */
  async asReaderSees(monitor: Monitor): Promise<Monitor> {
    const [shown] = await this.options.queries.forReaders({
      projectId: monitor.projectId,
      monitors: [monitor],
    });
    return shown ?? monitor;
  }

  /**
   * Writes the monitor; only a full settings save may resume one that paused itself. A write that
   * names the preconditions, or gives a monitor its first query, makes a query match answer to
   * them (ADR-274); any other patch keeps the mark, so an older query row stays as is (ADR-239).
   */
  private async save({
    input: given,
    resumesAutoPause,
    namesPreconditions,
    kept,
    retried = false,
  }: {
    input: MonitorUpdateInput;
    resumesAutoPause: boolean;
    namesPreconditions: boolean;
    kept: { keepsCheckType?: true };
    retried?: boolean;
  }): Promise<Monitor> {
    const [[existing], unreadable] = await Promise.all([
      this.options.monitors.getAllByIds({ monitorIds: [given.id], projectId: given.projectId }),
      this.options.monitors.findUnreadableQuerySettings({
        id: given.id,
        projectId: given.projectId,
      }),
    ]);
    const input = asWritten({ given, kept, existing });
    const columns = await this.options.queries.columnsFor({
      projectId: input.projectId,
      write: input,
      existing,
      unreadable,
    });
    await this.options.dependencies.assertSavable({
      projectId: input.projectId,
      monitorId: input.id,
      matchPlan: columns.matchPlan,
    });
    const write = {
      ...input,
      ...columns,
      ...(input.level === undefined ? {} : { level: storedMonitorLevel(input.level) }),
    };
    // A system-created evaluation turned into another workload is billed from this write on.
    const repurposed = existing?.systemCreated === true && repurposesMonitor({ existing, write });
    const resumed = resumesAutoPause && resumesOnSave({ existing, write: input });
    const addsFirstQuery = !existing?.query && typeof columns.query === "string";
    // The query-only mark reads the settings this write keeps, so it holds to the row (ADR-274).
    const read = existing && keepsMarkedSettings({ input, columns }) && readOf(existing);
    try {
      return await this.asReaderSees(
        await this.options.monitors.update({
          ...input,
          ...columns,
          preconditions: storedPreconditionsOf({ input, columns, existing }),
          ...(repurposed ? { systemCreated: false } : {}),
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
        input: given,
        resumesAutoPause,
        namesPreconditions,
        kept,
        retried: true,
      });
    }
  }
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

function readOf(monitor: Monitor): MonitorRead {
  return { query: monitor.query ?? null, revision: fromDate(monitor.updatedAt) };
}
