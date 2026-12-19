import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import type { TraceApi } from "@langwatch/trace-contract";

import type { TopicClusteringRepository } from "../repositories/topic-clustering.repository.ts";
import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import { dailySlotCron } from "../rules/topic-clustering-process.rules.ts";
import {
  backfillCheckpointOf,
  isTopicMoveMonitor,
  parseBackfillCheckpoint,
  TOPIC_MOVE_BACKFILL_DAYS,
  TOPIC_MOVE_EVALUATION_NAME,
  TOPIC_MOVE_EVALUATOR_SLUG,
  TOPIC_MOVE_SPEND_DAYS,
  TOPIC_MOVE_TAKEN_OVER,
  topicMoveDailyCapUsd,
  type TopicMoveBackfillWindow,
  topicMoveStatement,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveBackfillSave } from "./topic-move-backfill.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The app's KSUID resource for an evaluator id (`KSUID_RESOURCES.EVALUATOR`). */
const EVALUATOR_KSUID_RESOURCE = "evaluator";
/** Writes one pass tries before it leaves the row to the pass that keeps getting ahead. */
const SAVE_ATTEMPTS = 3;
/** Claim, create and mark, each retried once when another pass got ahead. */
const PROVISION_STEPS = 6;

type TopicMoveProvisioningDeps = Readonly<{
  clustering: Pick<TopicClusteringRepository, "findMaxDailyClusteringSpend">;
  defaults: TopicDefaultEvaluationRepository;
  evaluators: Pick<EvaluatorApi, "findBySlug" | "create">;
  monitors: Pick<MonitorApi, "findByEvaluator" | "findById" | "create">;
  traces: Pick<TraceApi, "readConversationPresence">;
  now: () => number;
  /** Mints the id the move claims for its evaluation before creating it. */
  newMonitorId: () => string;
}>;

/** The move's row with the evaluation it owns. */
export type TopicMoveProvisioned = Readonly<{ row: TopicDefaultEvaluationRow; monitorId: string }>;

/** Whether a saved evaluation still is the move's: found, and still its topic clustering one. */
export type TopicMoveMonitorState = "live" | "deleted" | "changed";

/**
 * The move's evaluator, online evaluation and saved row. Every write to the row goes through
 * here, on the version this pass last read; a refused write reloads the row and adopts what is
 * saved. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMoveProvisioningService {
  static create(deps: TopicMoveProvisioningDeps): TopicMoveProvisioningService {
    return new TopicMoveProvisioningService(deps);
  }

  private constructor(private readonly deps: TopicMoveProvisioningDeps) {}

  async monitorState({
    projectId,
    monitorId,
    evaluatorId,
  }: {
    projectId: string;
    monitorId: string;
    evaluatorId: string;
  }): Promise<TopicMoveMonitorState> {
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (!monitor) return "deleted";
    return isTopicMoveMonitor({ monitor, evaluatorId }) ? "live" : "changed";
  }

  /**
   * The move's row with its evaluation created, or the hold when that failed. The evaluation's id
   * is claimed on the row first and created under it after, so a pass that loses the claim never
   * created anything and the move never deletes an evaluation (ADR-266, decision 5).
   */
  async provision({
    projectId,
    existing,
  }: {
    projectId: string;
    existing: TopicDefaultEvaluationRow | null;
  }): Promise<TopicMoveProvisioned | TenantMigrationOutcome> {
    if (existing?.monitorId && existing.monitorCreated) {
      return { row: existing, monitorId: existing.monitorId };
    }
    if (!existing) {
      const evaluatorId = await this.evaluatorFor(projectId);
      await this.deps.defaults.create({
        projectId,
        evaluatorId,
        monitorId: null,
        monitorCreated: false,
        backfillAfter: null,
        movedAtMs: null,
      });
    }
    // Read back: another pass may have created the row, or claimed its evaluation, first.
    let row = await this.deps.defaults.find({ projectId });
    for (let step = 0; row && step < PROVISION_STEPS; step++) {
      if (row.movedAtMs !== null) return TOPIC_MOVE_TAKEN_OVER;
      if (row.monitorId && row.monitorCreated) return { row, monitorId: row.monitorId };
      const next = await this.nextClaim(row);
      if ("status" in next) return next;
      const result = await this.deps.defaults.save(next);
      row = result.saved ? result.row : await this.deps.defaults.find({ projectId });
    }
    return TOPIC_MOVE_TAKEN_OVER;
  }

  /**
   * The row's next step: a claimed id gets its evaluation created under it and is marked created;
   * an unclaimed row adopts a cut-short pass's evaluation, or claims a freshly minted id.
   */
  private async nextClaim(
    row: TopicDefaultEvaluationRow,
  ): Promise<TopicDefaultEvaluationRow | TenantMigrationOutcome> {
    const { projectId, evaluatorId } = row;
    if (row.monitorId) {
      const hold = await this.createClaimed({ projectId, evaluatorId, id: row.monitorId });
      return hold ?? { ...row, monitorCreated: true };
    }
    const adopted = await this.adoptableMonitor({ projectId, evaluatorId });
    if (adopted) return { ...row, monitorId: adopted, monitorCreated: true };
    return { ...row, monitorId: this.deps.newMonitorId(), monitorCreated: false };
  }

  /** Creates the evaluation under the claimed id unless it exists; the hold when that failed. */
  private async createClaimed({
    projectId,
    evaluatorId,
    id,
  }: {
    projectId: string;
    evaluatorId: string;
    id: string;
  }): Promise<TenantMigrationOutcome | undefined> {
    if (await this.deps.monitors.findById({ id, projectId })) return undefined;
    const failed = await this.createMonitor({ projectId, evaluatorId, id }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    // A pass creating under the same id at once wins the insert; the other then finds it.
    if (!failed || (await this.deps.monitors.findById({ id, projectId }))) return undefined;
    return {
      status: "migrated",
      heldReason: "proof",
      report: { reason: "online_evaluation_not_saved", error: failed.message },
    };
  }

  /** Saves a backfill position on the row's version; when refused, adopts the one saved. */
  async savePosition({
    row,
    monitorId,
    position,
  }: {
    row: TopicDefaultEvaluationRow;
    monitorId: string;
    position: Readonly<{ window: TopicMoveBackfillWindow; after?: [number, string] }>;
  }): Promise<{ row: TopicDefaultEvaluationRow; save: TopicMoveBackfillSave }> {
    let current: TopicDefaultEvaluationRow | null = row;
    for (let attempt = 0; current && attempt < SAVE_ATTEMPTS; attempt++) {
      if (current.movedAtMs !== null || current.monitorId !== monitorId) break;
      const committed = parseBackfillCheckpoint(current.backfillAfter);
      if (current !== row && committed.window) {
        const after = committed.after ? { after: committed.after } : {};
        return {
          row: current,
          save: { kind: "adopted", position: { window: committed.window, ...after } },
        };
      }
      const result = await this.deps.defaults.save({
        ...current,
        backfillAfter: backfillCheckpointOf(position),
      });
      if (result.saved) return { row: result.row, save: { kind: "saved" } };
      current = await this.deps.defaults.find({ projectId: row.projectId });
    }
    return { row, save: { kind: "superseded" } };
  }

  /**
   * Finishes the move on the row's version, naming `monitorId` (null once the evaluation is
   * gone). True once the row is finished, by this pass or another; false when it names another.
   */
  async finish({
    row,
    monitorId,
  }: {
    row: TopicDefaultEvaluationRow;
    monitorId: string | null;
  }): Promise<boolean> {
    let current: TopicDefaultEvaluationRow | null = row;
    for (let attempt = 0; current && attempt < SAVE_ATTEMPTS; attempt++) {
      if (current.movedAtMs !== null) return true;
      if (current.monitorId !== row.monitorId) return false;
      const result = await this.deps.defaults.save({
        ...current,
        monitorId,
        movedAtMs: this.deps.now(),
      });
      if (result.saved) return true;
      current = await this.deps.defaults.find({ projectId: row.projectId });
    }
    return false;
  }

  private async evaluatorFor(projectId: string): Promise<string> {
    const found = await this.deps.evaluators.findBySlug({
      slug: TOPIC_MOVE_EVALUATOR_SLUG,
      projectId,
    });
    if (found) return found.id;
    const created = await this.deps.evaluators.create({
      id: generate(EVALUATOR_KSUID_RESOURCE).toString(),
      projectId,
      name: TOPIC_MOVE_EVALUATION_NAME,
      slug: TOPIC_MOVE_EVALUATOR_SLUG,
      type: "evaluator",
      config: { evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE, settings: {} },
      caller: { type: "system" },
    });
    return created.id;
  }

  private async createMonitor({
    projectId,
    evaluatorId,
    id,
  }: {
    projectId: string;
    evaluatorId: string;
    id: string;
  }): Promise<void> {
    const now = this.deps.now();
    const [presence, maxDailyUsd] = await Promise.all([
      this.deps.traces.readConversationPresence({
        projectId,
        occurredSinceMs: now - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS,
        occurredBeforeMs: now,
      }),
      this.deps.clustering.findMaxDailyClusteringSpend({
        projectId,
        sinceMs: now - TOPIC_MOVE_SPEND_DAYS * DAY_MS,
      }),
    ]);
    await this.deps.monitors.create({
      id,
      projectId,
      name: TOPIC_MOVE_EVALUATION_NAME,
      checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
      evaluatorId,
      preconditions: [],
      parameters: {},
      mappings: { mapping: {}, expansions: [] },
      sample: 1,
      enabled: true,
      executionMode: "ON_MESSAGE",
      level: "batch",
      query: topicMoveStatement(presence.hasConversations ? "conversation" : "trace"),
      endRule: null,
      schedule: { cron: dailySlotCron(projectId), timezone: "UTC" },
      dailyCapUsd: topicMoveDailyCapUsd(maxDailyUsd),
    });
  }

  /**
   * The evaluation a pass from before claimed ids created unsaved: a batch-level topic clustering
   * one on the move's own evaluator, whatever its name (a taken name gets a suffix). Only the move
   * creates that evaluator, so any other is never adopted.
   */
  private async adoptableMonitor({
    projectId,
    evaluatorId,
  }: {
    projectId: string;
    evaluatorId: string;
  }): Promise<string | undefined> {
    const linked = await this.deps.monitors.findByEvaluator({ projectId, evaluatorId });
    for (const { id } of linked) {
      const monitor = await this.deps.monitors.findById({ id, projectId });
      if (monitor && isTopicMoveMonitor({ monitor, evaluatorId })) return id;
    }
    return undefined;
  }
}
