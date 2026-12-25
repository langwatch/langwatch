/**
 * An online evaluation's follow-up actions: triggers whose monitorId names it. Read redacted,
 * saved as one set through the drawer's query save, and copied when the evaluation is replicated.
 * Spec: specs/follow-up-actions.feature.
 */
import {
  PORTABLE_FOLLOW_UP_ACTIONS,
  TriggerNotFoundError,
  type AutomationApiCopyFollowUpActionsInput,
  type AutomationApiSaveFollowUpActionsInput,
  type AutomationApiUpsertInput,
  type AutomationAuthor,
  type FollowUpActionDraft,
  type Trigger,
} from "@langwatch/automation-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate as ksuid } from "@langwatch/ksuid";
import { nowInstant, toDate } from "@langwatch/time";

import type { TriggerRepository } from "../repositories/trigger.repository.ts";
import { TRIGGER_KSUID_RESOURCE } from "../rules/automation-row.rules.ts";
import { runsOnTriggerMicrobatch } from "../rules/trigger-match-path.rules.ts";
import type { AutomationAuthoringService } from "./automation-authoring.service.ts";
import type { AutomationUpsertService, PlannedQuerySave } from "./automation-upsert.service.ts";
import type { AutomationLogger, AutomationService } from "./automation.service.ts";
import type { TriggerQueryPlanner } from "./trigger-query.service.ts";

type SaveDraft = Extract<FollowUpActionDraft, { kind: "save" }>;

/** The live actions a set leaves unnamed, among those its writer read (all when unsaid). */
function removedBySet({
  live,
  named,
  seen,
}: {
  live: readonly Trigger[];
  named: readonly string[];
  seen: readonly string[] | undefined;
}): Trigger[] {
  return live.filter(
    (trigger) => !named.includes(trigger.id) && (seen === undefined || seen.includes(trigger.id)),
  );
}

/**
 * A save takes kept secrets only from a live action of this evaluation that the set removes, so
 * never from one the set keeps or one the writer never read.
 */
function assertReplacesRemoved({
  actions,
  liveIds,
  named,
  seen,
}: {
  actions: AutomationApiSaveFollowUpActionsInput["actions"];
  liveIds: ReadonlySet<string>;
  named: readonly string[];
  seen: readonly string[] | undefined;
}): void {
  const replaced = actions.flatMap((action) =>
    action.kind === "save" && action.replaces ? [action.replaces] : [],
  );
  const wasSeen = (id: string) => seen === undefined || seen.includes(id);
  const isReplaceable = (id: string) => liveIds.has(id) && !named.includes(id) && wasSeen(id);
  if (!replaced.every(isReplaceable)) throw new TriggerNotFoundError();
}

interface AutomationFollowUpActionsCollaborators {
  triggers: Pick<TriggerRepository, "findByMonitorId">;
  upserts: Pick<AutomationUpsertService, "planQuerySave" | "writeQuerySave">;
  authoring: Pick<AutomationAuthoringService, "redactForRead" | "setActive">;
  automation: Pick<
    AutomationService,
    "create" | "update" | "softDeleteById" | "removeReportSchedule"
  >;
  queries: TriggerQueryPlanner;
  logger: AutomationLogger;
}

export class AutomationFollowUpActionsService {
  static create(
    collaborators: AutomationFollowUpActionsCollaborators,
  ): AutomationFollowUpActionsService {
    return new AutomationFollowUpActionsService(collaborators);
  }

  private constructor(private readonly deps: AutomationFollowUpActionsCollaborators) {}

  /** The evaluation's live follow-up actions, redacted, oldest first. */
  async findFollowUpActions(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    const live = await this.findLive(input);
    return live.map((trigger) => this.deps.authoring.redactForRead(trigger));
  }

  /**
   * Replaces the evaluation's set: every save is planned (caps counted across the set) before
   * any is written, then the live actions left unnamed are deleted before the saves run, so a
   * failed write never leaves an old alert live beside the one replacing it.
   */
  async saveFollowUpActions(
    input: AutomationApiSaveFollowUpActionsInput,
    author: AutomationAuthor,
  ): Promise<Trigger[]> {
    const { projectId, monitorId } = input;
    const live = await this.findLive({ projectId, monitorId });
    const liveIds = new Set(live.map((trigger) => trigger.id));
    const named = input.actions.flatMap((action) => (action.triggerId ? [action.triggerId] : []));
    if (named.some((id) => !liveIds.has(id))) throw new TriggerNotFoundError();
    assertReplacesRemoved({ actions: input.actions, liveIds, named, seen: input.seen });

    const removed = removedBySet({ live, named, seen: input.seen });
    const saves = input.actions.filter((action): action is SaveDraft => action.kind === "save");
    // A kept action stays as stored and still counts toward the caps; only rewrites step aside.
    const rewritten = saves.flatMap((save) => (save.triggerId ? [save.triggerId] : []));
    const planned = await this.planSaves({
      projectId,
      monitorId,
      saves,
      author,
      asideTriggerIds: [...removed.map((trigger) => trigger.id), ...rewritten],
      removed,
    });

    for (const trigger of removed) {
      await this.deps.automation.softDeleteById({ projectId, triggerId: trigger.id });
      await this.deps.automation.removeReportSchedule({ projectId, triggerId: trigger.id });
    }
    for (const { draft, plan } of planned) {
      const trigger = await this.deps.upserts.writeQuerySave({ planned: plan, author });
      if (draft.active !== undefined && draft.active !== trigger.active) {
        await this.deps.authoring.setActive({
          projectId,
          triggerId: trigger.id,
          active: draft.active,
        });
      }
    }
    return this.findFollowUpActions({ projectId, monitorId });
  }

  /**
   * Copies the source's live follow-up actions onto the new evaluation, planned again in the
   * target. Another project skips source-owned destinations and anything it cannot plan. One
   * the target already holds (same name and action) counts as copied: a rerun writes nothing.
   */
  async copyFollowUpActions(
    input: AutomationApiCopyFollowUpActionsInput,
  ): Promise<{ copied: number; skipped: number }> {
    const sources = await this.findLive({
      projectId: input.sourceProjectId,
      monitorId: input.sourceMonitorId,
    });
    const held = await this.findLive({ projectId: input.projectId, monitorId: input.monitorId });
    const sameProject = input.sourceProjectId === input.projectId;
    let copied = 0;
    for (const source of sources) {
      const portable = sameProject || PORTABLE_FOLLOW_UP_ACTIONS.has(source.action);
      if (!portable || !source.query) continue;
      const already = held.findIndex((copy) => copyKey(copy) === copyKey(source));
      if (already >= 0) {
        const [copy] = held.splice(already, 1);
        // A rerun after a failed pause finishes it, so a paused source never leaves an active copy.
        if (copy && !source.active && copy.active) await this.pauseCopy({ input, copy });
        copied += 1;
      } else if (await this.copyOne({ input, source, query: source.query })) {
        copied += 1;
      }
    }
    return { copied, skipped: sources.length - copied };
  }

  /** One copy, planned for the target first; false when the target refuses the plan. */
  private async copyOne({
    input,
    source,
    query,
  }: {
    input: AutomationApiCopyFollowUpActionsInput;
    source: Trigger;
    query: string;
  }): Promise<boolean> {
    const { projectId, monitorId } = input;
    const rewritten = query.replaceAll(`'${input.sourceMonitorId}'`, `'${monitorId}'`);
    let columns;
    try {
      columns = await this.deps.queries.planFor({
        projectId,
        query: rewritten,
        monitorId,
        saver: null,
      });
    } catch (error) {
      if (!HandledError.isHandled(error)) throw error;
      this.deps.logger.warn(
        { projectId, triggerId: source.id, code: error.code },
        "follow-up action not copied: the target project refused its query",
      );
      return false;
    }
    await this.deps.automation.create({
      id: ksuid(TRIGGER_KSUID_RESOURCE).toString(),
      projectId,
      actorId: input.actorId,
      name: source.name,
      action: source.action,
      actionParams: source.actionParams,
      ...columns,
      filters: {},
      filterQuery: null,
      customGraphId: null,
      alertType: source.alertType,
      message: source.message,
      notificationCadence: source.notificationCadence,
      traceDebounceMs: source.traceDebounceMs,
      lastRunAt: toDate(nowInstant()),
      active: source.active,
      ...source.templates,
    });
    return true;
  }

  private async pauseCopy({
    input,
    copy,
  }: {
    input: AutomationApiCopyFollowUpActionsInput;
    copy: Trigger;
  }): Promise<void> {
    await this.deps.automation.update({ id: copy.id, projectId: input.projectId, active: false });
  }

  /** Each save planned in order, the value and micro-batch plans before it counted in. */
  private async planSaves({
    projectId,
    monitorId,
    saves,
    author,
    asideTriggerIds,
    removed,
  }: {
    projectId: string;
    monitorId: string;
    saves: readonly SaveDraft[];
    author: AutomationAuthor;
    asideTriggerIds: readonly string[];
    /** The live actions the set removes: a create replacing one takes its kept secrets. */
    removed: readonly Trigger[];
  }): Promise<{ draft: SaveDraft; plan: PlannedQuerySave }[]> {
    const planned: { draft: SaveDraft; plan: PlannedQuerySave }[] = [];
    let plannedValue = 0;
    let plannedMicrobatch = 0;
    for (const draft of saves) {
      const plan = await this.deps.upserts.planQuerySave({
        input: upsertInputFor({ projectId, monitorId, draft }),
        query: draft.query,
        author,
        batch: { asideTriggerIds, plannedValue, plannedMicrobatch },
        replacedActionParams: draft.triggerId
          ? undefined
          : removed.find((row) => row.id === draft.replaces && row.action === draft.action)
              ?.actionParams,
      });
      if (plan.columns.matchPlan.shape === "value") plannedValue += 1;
      if (runsOnTriggerMicrobatch(plan.columns.matchPlan)) plannedMicrobatch += 1;
      planned.push({ draft, plan });
    }
    return planned;
  }

  private async findLive(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    const triggers = await this.deps.triggers.findByMonitorId(input);
    return triggers
      .filter((trigger) => !trigger.deleted)
      .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }
}

/** What makes a target's action the copy of a source's: its name and action kept as they were. */
function copyKey(trigger: Pick<Trigger, "name" | "action">): string {
  return `${trigger.action}:${trigger.name}`;
}

/** One save of the set as the drawer's save takes it: the monitor forced, no other condition. */
function upsertInputFor({
  projectId,
  monitorId,
  draft,
}: {
  projectId: string;
  monitorId: string;
  draft: SaveDraft;
}): AutomationApiUpsertInput {
  return {
    projectId,
    ...(draft.triggerId ? { triggerId: draft.triggerId } : {}),
    name: draft.name,
    action: draft.action,
    filters: {},
    filterQuery: null,
    query: draft.query,
    monitorId,
    ...(draft.valueAlert ? { valueAlert: draft.valueAlert } : {}),
    actionParams: draft.actionParams,
    templates: draft.templates ?? {},
    ...(draft.notificationCadence ? { notificationCadence: draft.notificationCadence } : {}),
  };
}
