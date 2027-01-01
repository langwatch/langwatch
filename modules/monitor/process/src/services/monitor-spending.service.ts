import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  MonitorCreateInput,
  MonitorExecutionMode,
  MonitorIdInput,
  MonitorPatchInput,
  MonitorSpendingAsker,
  MonitorSpendingChange,
  MonitorSpendingPreview,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  capChange,
  spendingChangesOf,
  staysRunning,
  switchesOn,
  touchesCap,
} from "../rules/monitor-spending-change.rules.ts";
import type { MonitorParametersService } from "./monitor-parameters.service.ts";
import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "./monitor-query.service.ts";
import type { MonitorSaveService } from "./monitor-save.service.ts";
import type {
  MonitorSpendingEstimateService,
  PricedMonitor,
} from "./monitor-spending-estimate.service.ts";
import type { MonitorService } from "./monitor.service.ts";

type MonitorSpendingServiceOptions = Readonly<{
  monitors: Pick<MonitorService, "getById" | "assertSwitchableOn">;
  saves: Pick<MonitorSaveService, "assertCreatable" | "assertPatchable">;
  estimates: Pick<MonitorSpendingEstimateService, "lastEstimate">;
  evaluators: Pick<EvaluatorApi, "findById" | "atLabelOrLatest">;
  featureFlags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  switches: Pick<MonitorParametersService, "readRecoveryDisabled">;
  workflows: Pick<WorkflowApi, "findWorkflowFlags">;
}>;

/** What no estimate reads, so after a change of it the last estimate is no longer the price. */
const NOT_ESTIMATED: ReadonlySet<MonitorSpendingChange["kind"]> = new Set([
  "schedule",
  "end_rule",
  "trace_fields",
]);

/**
 * What a write would switch on or let cost more, read before it runs: a write that would be refused
 * is refused here. Spec: specs/langy/langy-spending-confirmation.feature
 */
export class MonitorSpendingService {
  static create(options: MonitorSpendingServiceOptions): MonitorSpendingService {
    return new MonitorSpendingService(options);
  }

  private constructor(private readonly options: MonitorSpendingServiceOptions) {}

  async previewCreate(
    input: MonitorCreateInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview> {
    await this.options.saves.assertCreatable(input);
    const { projectId, evaluatorId = null, evaluatorLabel } = input;
    return {
      name: input.name,
      starts: input.enabled !== false,
      changes: [],
      dailyCapUsd: await this.enforcedCapOf(input),
      estimated: await this.options.estimates.lastEstimate({
        monitor: {
          ...input,
          level: input.level ?? "trace",
          evaluatorId,
        },
        by,
      }),
      runsOn: await this.evaluatorAsItRuns({ projectId, evaluatorId, evaluatorLabel }),
    };
  }

  async previewEnable(
    input: MonitorIdInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview> {
    const monitor = await this.options.monitors.getById(input);
    if (!monitor.enabled) await this.options.monitors.assertSwitchableOn(input);
    return this.preview({ monitor, changes: { enabled: true }, by });
  }

  async previewPatch(
    input: MonitorPatchInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview> {
    const { id, projectId, changes } = input;
    const preview = await this.preview({
      monitor: await this.options.monitors.getById({ id, projectId }),
      changes,
      by,
    });
    if (preview.starts || preview.changes.length > 0) {
      await this.options.saves.assertPatchable(input);
    }
    return preview;
  }

  private async preview({
    monitor,
    changes,
    by,
  }: {
    monitor: MonitorWithEvaluator;
    changes: MonitorPatchInput["changes"];
    by: MonitorSpendingAsker;
  }): Promise<MonitorSpendingPreview> {
    const after = monitorAfter({ monitor, changes });
    const starts = switchesOn({ monitor, changes });
    const isAsked = starts || staysRunning({ monitor, changes });
    const raised = isAsked ? await this.raisedBy({ monitor, changes, after }) : [];
    const isRepriced = raised.some(({ kind }) => NOT_ESTIMATED.has(kind));
    const costsMore = starts || raised.length > 0;
    return {
      name: monitor.name,
      starts,
      changes: starts ? [] : raised,
      // Read only for a card, so a change that shows none runs while the flag cannot be read.
      dailyCapUsd: costsMore ? await this.enforcedCapOf(after) : null,
      estimated:
        costsMore && !isRepriced
          ? await this.options.estimates.lastEstimate({ monitor: after, by })
          : null,
      runsOn: costsMore ? { ...after, ...(await this.evaluatorAsItRuns(after)) } : null,
    };
  }

  /** What the patch raises on one that is on; the limit is read only when the patch can move it. */
  private async raisedBy({
    monitor,
    changes,
    after,
  }: {
    monitor: MonitorWithEvaluator;
    changes: MonitorPatchInput["changes"];
    after: ReturnType<typeof monitorAfter>;
  }): Promise<MonitorSpendingChange[]> {
    const recoveryDisabled = await this.options.switches.readRecoveryDisabled();
    const others = spendingChangesOf({ monitor, changes, recoveryDisabled });
    if (!touchesCap(changes)) return others;
    const before = await this.enforcedCapOf(monitor);
    return [...capChange({ before, after: await this.enforcedCapOf(after) }), ...others];
  }

  /** What decides the cost of a run of the evaluator, at the label it runs; empty without one. */
  private async evaluatorAsItRuns({
    projectId,
    evaluatorId,
    evaluatorLabel = null,
  }: {
    projectId: string;
    evaluatorId: string | null;
    evaluatorLabel?: string | null | undefined;
  }): Promise<Readonly<{ evaluator?: object }>> {
    if (evaluatorId === null) return {};
    const newest = await this.options.evaluators.findById({ id: evaluatorId, projectId });
    if (!newest) return {};
    const { type, config, engine, workflowId, workflowVersionId } =
      await this.options.evaluators.atLabelOrLatest({ evaluator: newest, label: evaluatorLabel });
    const runsVersion =
      workflowVersionId ?? (await this.publishedVersionOf({ projectId, workflowId }));
    return { evaluator: { type, config, engine, workflowId, workflowVersionId: runsVersion } };
  }

  /** The version a workflow evaluator that follows its workflow runs now; null for any other. */
  private async publishedVersionOf({
    projectId,
    workflowId,
  }: {
    projectId: string;
    workflowId: string | null | undefined;
  }): Promise<string | null> {
    if (!workflowId) return null;
    const flags = await this.options.workflows.findWorkflowFlags({ workflowId, projectId });
    return flags?.publishedId ?? null;
  }

  /**
   * The cap as the runner applies it: only runs on live traffic are stopped, never a guardrail or
   * a manual run, and only with the editor on. ADR-275.
   */
  private async enforcedCapOf({
    projectId,
    executionMode,
    dailyCapUsd,
  }: {
    projectId: string;
    executionMode: MonitorExecutionMode;
    dailyCapUsd?: number | null | undefined;
  }): Promise<number | null> {
    if (!dailyCapUsd || executionMode !== "ON_MESSAGE") return null;
    return (await this.hasEditor(projectId)) ? dailyCapUsd : null;
  }

  /** @throws when the flag cannot be read: read as off, a raised cap would show no card. */
  private async hasEditor(projectId: string): Promise<boolean> {
    const organizationId = await this.options.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    const state = await this.options.featureFlags.resolveEnabledState(
      ONLINE_EVALUATIONS_EDITOR_FLAG,
      { kind: "project", projectId, organizationId },
    );
    if (state === "unreadable") {
      throw new Error("Could not read whether a daily limit stops this online evaluation");
    }
    return state === "on";
  }
}

/** What the monitor holds once the patch is saved: a field the patch leaves out stays. */
function monitorAfter({
  monitor,
  changes,
}: {
  monitor: MonitorWithEvaluator;
  changes: MonitorPatchInput["changes"];
}): PricedMonitor &
  Pick<MonitorWithEvaluator, "dailyCapUsd" | "endRule"> &
  Readonly<{ mappings: unknown }> {
  const kept = <Value>(change: Value | undefined, saved: Value): Value =>
    change === undefined ? saved : change;
  return {
    projectId: monitor.projectId,
    executionMode: kept(changes.executionMode, monitor.executionMode),
    level: kept<string>(changes.level, monitor.level),
    sample: kept(changes.sample, monitor.sample),
    query: kept(changes.query, monitor.query),
    preconditions: kept(changes.preconditions, monitor.preconditions),
    parameters: kept(changes.parameters, monitor.parameters),
    evaluatorId: kept(changes.evaluatorId, monitor.evaluatorId),
    evaluatorLabel: kept(changes.evaluatorLabel, monitor.evaluatorLabel),
    schedule: kept(changes.schedule, monitor.schedule),
    dailyCapUsd: kept(changes.dailyCapUsd, monitor.dailyCapUsd),
    endRule: kept(changes.endRule, monitor.endRule),
    mappings: kept<unknown>(changes.mappings, monitor.mappings),
  };
}
