import type { AutomationApi } from "@langwatch/automation-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { Monitor, MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";

import type { EvaluationTopicRepository } from "../repositories/evaluation-topic.repository.ts";
import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import {
  doesAutomationNameEvaluation,
  doesMonitorRunAfter,
  isTopicMoveMonitor,
  isUntouchedSystemMonitor,
  parseBackfillCheckpoint,
  TOPIC_MOVE_BACKFILL_DAYS,
  TOPIC_MOVE_REMOVED,
  TOPIC_MOVE_REMOVING,
  TOPIC_MOVE_TAKEN_OVER,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveHoldService } from "./topic-move-hold.service.ts";
import type { MigrateTenantArgs, TopicMoveService } from "./topic-move.service.ts";
import type { TopicRecentUseService } from "./topic-recent-use.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const logger = createLogger("langwatch:topic:unused-removal");

type TopicUnusedRemovalDeps = Readonly<{
  defaults: Pick<TopicDefaultEvaluationRepository, "find" | "save" | "findProjectIdsPage">;
  evaluationTopics: Pick<EvaluationTopicRepository, "replaceForEvaluation">;
  recentUse: Pick<TopicRecentUseService, "read" | "readSince">;
  evaluators: Pick<EvaluatorApi, "findById" | "listVersions" | "archive">;
  monitors: Pick<MonitorApi, "findById" | "findByEvaluator" | "list" | "delete">;
  /** Read for the automations a member set on the evaluation, which its delete takes along. */
  automations: Pick<AutomationApi, "getAllForProject">;
  evaluations: Pick<EvaluationApi, "getMonitorPerformance">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Holds a project while its online evaluations editor is off, as the move does. */
  holds: Pick<TopicMoveHoldService, "holdsOf">;
  /** Moves a project whose topics are in use: one not finished, or one removed before. */
  move: Pick<TopicMoveService, "migrateTenant">;
  now: () => number;
}>;

/** Settled with nothing left to remove, and read again by each pass for topics that start later. */
const REMOVED: TenantMigrationOutcome = {
  status: "migrated",
  report: { reason: "unused_evaluation_removed" },
};

const waiting = (reason: string): TenantMigrationOutcome => ({
  status: "migrated",
  heldReason: "pending",
  report: { reason },
});

const kept = (reason: string): TenantMigrationOutcome => ({
  status: "finalized",
  report: { kept: reason },
});

/**
 * Removes the online evaluation the move gave a project whose topics were never in use, while no
 * member touched it and it never gave a result. One whose traces or results may have been deleted
 * since is kept. ADR-266, decision 12.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicUnusedRemovalService {
  static create(deps: TopicUnusedRemovalDeps): TopicUnusedRemovalService {
    return new TopicUnusedRemovalService(deps);
  }

  private constructor(private readonly deps: TopicUnusedRemovalDeps) {}

  /** The projects the move wrote a row for, the only ones with an evaluation of its making. */
  readonly candidateTenants = {
    findTenantIdsAfter: ({
      cursor,
      limit,
    }: {
      cursor: string | null;
      limit: number;
    }): Promise<string[]> =>
      this.deps.defaults.findProjectIdsPage({ afterId: cursor, take: limit }),
  };

  async migrateTenant(args: MigrateTenantArgs): Promise<TenantMigrationOutcome> {
    const projectId = args.tenantId;
    const row = await this.deps.defaults.find({ projectId });
    if (!row) return kept("no_evaluation_from_the_move");
    // A removed one has nothing left to hold, and the move holds a project it would move again.
    const hold = row.backfillAfter === TOPIC_MOVE_REMOVED ? undefined : await this.holdOf(row);
    if (hold) return hold;
    if (row.backfillAfter === TOPIC_MOVE_REMOVING) return this.resume(row);

    const use = await this.deps.recentUse.read({ projectId });
    if (use === "unreadable") return waiting("recent_topics_unreadable");
    if (use === "used") {
      return row.movedAtMs === null ? this.deps.move.migrateTenant(args) : kept("topics_in_use");
    }
    if (row.backfillAfter === TOPIC_MOVE_REMOVED) return REMOVED;
    // With no traces to judge by, the project may only be paused, and its evaluation costs nothing.
    if (use === "idle") return kept("project_idle");

    const refusal = await this.refusalOf(row);
    if (refusal) return refusal;
    const marked = await this.deps.defaults.save({
      ...row,
      monitorCreated: false,
      movedAtMs: null,
      backfillAfter: TOPIC_MOVE_REMOVING,
    });
    return marked.saved ? this.remove(marked.row) : TOPIC_MOVE_TAKEN_OVER;
  }

  private async holdOf({
    projectId,
  }: TopicDefaultEvaluationRow): Promise<TenantMigrationOutcome | undefined> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return kept("project_not_found");
    const [hold] = await this.deps.holds.holdsOf({ projectId, organizationId });
    return hold;
  }

  /**
   * Goes on after the mark. A member may have changed the evaluation since, so one that is still
   * there is checked again, and gets its row back when it is to be kept.
   */
  private async resume(row: TopicDefaultEvaluationRow): Promise<TenantMigrationOutcome> {
    const { projectId, monitorId } = row;
    const hasMonitor =
      monitorId && (await this.deps.monitors.findById({ id: monitorId, projectId }));
    const refusal = hasMonitor ? await this.refusalOf(row) : undefined;
    if (!refusal) return this.remove(row);
    if (refusal.status !== "finalized") return refusal;
    const { saved } = await this.deps.defaults.save({
      ...row,
      monitorCreated: true,
      movedAtMs: this.deps.now(),
      backfillAfter: null,
    });
    return saved ? refusal : TOPIC_MOVE_TAKEN_OVER;
  }

  /** Why the evaluation is not removed; undefined when nothing speaks for keeping it. */
  private async refusalOf(
    row: TopicDefaultEvaluationRow,
  ): Promise<TenantMigrationOutcome | undefined> {
    const { projectId, evaluatorId, monitorId } = row;
    if (parseBackfillCheckpoint(row.backfillAfter).after) return kept("has_results");
    const monitor = monitorId
      ? await this.deps.monitors.findById({ id: monitorId, projectId })
      : undefined;
    // Only a move that stopped before it created the evaluation leaves its evaluator alone behind.
    if (!monitor && (row.monitorCreated || row.movedAtMs !== null)) return kept("evaluation_gone");
    if (monitor && !isTopicMoveMonitor({ monitor, evaluatorId })) return kept("evaluation_changed");
    if (monitor && !isUntouchedSystemMonitor(monitor)) return kept("evaluation_edited");
    if (await this.isEvaluatorTouched(row)) return kept("evaluator_edited");
    if (!monitor) return undefined;
    const followed = await this.followerRefusalOf({
      monitorId: monitor.id,
      evaluatorId,
      projectId,
    });
    if (followed) return followed;
    // One day more, as the history ends up to a day before the evaluation was created.
    const sinceMs = monitor.createdAt.getTime() - (TOPIC_MOVE_BACKFILL_DAYS + 2) * DAY_MS;
    return (
      (await this.resultRefusalOf({ monitor, sinceMs })) ??
      (await this.earlierUseRefusalOf({ projectId, sinceMs }))
    );
  }

  /** Kept while an automation, active or not, names it, or another evaluation runs after it. */
  private async followerRefusalOf({
    monitorId,
    evaluatorId,
    projectId,
  }: Readonly<{ monitorId: string; evaluatorId: string; projectId: string }>): Promise<
    TenantMigrationOutcome | undefined
  > {
    try {
      const [automations, monitors] = await Promise.all([
        this.deps.automations.getAllForProject({ projectId }),
        this.deps.monitors.list({ projectId }),
      ]);
      const isNamed = automations.some((automation) =>
        doesAutomationNameEvaluation({ automation, monitorId, evaluatorId }),
      );
      if (isNamed) {
        return kept("automation_follows_it");
      }
      return monitors.some((monitor) => doesMonitorRunAfter({ monitor, monitorId }))
        ? kept("evaluation_runs_after_it")
        : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "could not read what follows the topic evaluation");
      return waiting("followers_unreadable");
    }
  }

  /** Kept unless it is sure that no trace had a topic since its history starts. */
  private async earlierUseRefusalOf(input: {
    projectId: string;
    sinceMs: number;
  }): Promise<TenantMigrationOutcome | undefined> {
    const use = await this.deps.recentUse.readSince(input);
    if (use === "unreadable") return waiting("earlier_topics_unreadable");
    if (use === "used") return kept("topics_were_in_use");
    return use === "unknown" ? kept("history_may_be_deleted") : undefined;
  }

  /** Whether anyone but the system wrote a version, labelled one, or runs the evaluator. */
  private async isEvaluatorTouched({
    projectId,
    evaluatorId,
    monitorId,
  }: TopicDefaultEvaluationRow): Promise<boolean> {
    const users = await this.deps.monitors.findByEvaluator({ projectId, evaluatorId });
    if (users.some(({ id }) => id !== monitorId)) return true;
    if (!(await this.deps.evaluators.findById({ id: evaluatorId, projectId }))) return false;
    const { versions, labels } = await this.deps.evaluators.listVersions({
      projectId,
      evaluatorId,
    });
    return labels.length > 0 || versions.some(({ authorKind }) => authorKind !== "system");
  }

  /** Kept once it gave a result since 30 days before its creation, where its history starts. */
  private async resultRefusalOf({
    monitor: { id, projectId },
    sinceMs,
  }: {
    monitor: Pick<Monitor, "id" | "projectId">;
    sinceMs: number;
  }): Promise<TenantMigrationOutcome | undefined> {
    try {
      const performance = await this.deps.evaluations.getMonitorPerformance({
        tenantId: projectId,
        monitors: [{ id, isGuardrail: false }],
        previousStartMs: sinceMs,
        currentStartMs: sinceMs,
        endMs: this.deps.now(),
        timeZone: "UTC",
      });
      const hasResult = performance.some((result) => result.current !== null);
      return hasResult ? kept("has_results") : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "could not read the topic evaluation's results");
      return waiting("results_unreadable");
    }
  }

  /**
   * Each part is found again on a re-run, so a pass goes on where the last one stopped. An
   * evaluator a member changed or runs elsewhere stays.
   */
  private async remove(row: TopicDefaultEvaluationRow): Promise<TenantMigrationOutcome> {
    const { projectId, evaluatorId, monitorId } = row;
    if (monitorId) {
      if (await this.deps.monitors.findById({ id: monitorId, projectId })) {
        await this.deps.monitors.delete({ id: monitorId, projectId });
      }
      await this.deps.evaluationTopics.replaceForEvaluation({ projectId, monitorId, topics: [] });
    }
    const evaluator = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (evaluator && !(await this.isEvaluatorTouched(row))) {
      await this.deps.evaluators.archive({
        id: evaluatorId,
        projectId,
        caller: { type: "system" },
      });
    }
    const { saved } = await this.deps.defaults.save({ ...row, backfillAfter: TOPIC_MOVE_REMOVED });
    return saved ? REMOVED : TOPIC_MOVE_TAKEN_OVER;
  }
}
