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

type TopicMoveProvisioningDeps = Readonly<{
  clustering: Pick<TopicClusteringRepository, "findMaxDailyClusteringSpend">;
  defaults: TopicDefaultEvaluationRepository;
  evaluators: Pick<EvaluatorApi, "findBySlug" | "create">;
  monitors: Pick<MonitorApi, "findByEvaluator" | "findById" | "create" | "delete">;
  traces: Pick<TraceApi, "readConversationPresence">;
  now: () => number;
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

  /** The move's row saved with its evaluator and evaluation, or the hold when that failed. */
  async provision({
    projectId,
    existing,
  }: {
    projectId: string;
    existing: TopicDefaultEvaluationRow | null;
  }): Promise<TopicMoveProvisioned | TenantMigrationOutcome> {
    if (existing?.monitorId) return { row: existing, monitorId: existing.monitorId };
    if (!existing) {
      const evaluatorId = await this.evaluatorFor(projectId);
      await this.deps.defaults.create({
        projectId,
        evaluatorId,
        monitorId: null,
        backfillAfter: null,
        movedAtMs: null,
      });
    }
    // Read back: another pass may have created the row, or saved its evaluation, first.
    const row = await this.deps.defaults.find({ projectId });
    if (!row || row.movedAtMs !== null) return TOPIC_MOVE_TAKEN_OVER;
    if (row.monitorId) return { row, monitorId: row.monitorId };
    const monitor = await this.monitorFor({ projectId, evaluatorId: row.evaluatorId }).catch(
      (error: unknown) => error as Error,
    );
    if (monitor instanceof Error) {
      return {
        status: "migrated",
        heldReason: "proof",
        report: { reason: "online_evaluation_not_saved", error: monitor.message },
      };
    }
    return this.saveMonitor({ row, monitor });
  }

  /**
   * Saves the evaluation on the row's version. When another write got ahead, the pass adopts the
   * saved row; it deletes its evaluation only when it created it and the saved row names another.
   */
  private async saveMonitor({
    row: read,
    monitor,
  }: {
    row: TopicDefaultEvaluationRow;
    monitor: { id: string; created: boolean };
  }): Promise<TopicMoveProvisioned | TenantMigrationOutcome> {
    const { projectId } = read;
    let row: TopicDefaultEvaluationRow | null = read;
    for (let attempt = 0; row && attempt < SAVE_ATTEMPTS; attempt++) {
      if (row.monitorId === null && row.movedAtMs === null) {
        const result = await this.deps.defaults.save({ ...row, monitorId: monitor.id });
        if (result.saved) return { row: result.row, monitorId: monitor.id };
        row = await this.deps.defaults.find({ projectId });
        continue;
      }
      const ours = row.monitorId === monitor.id;
      if (!ours && monitor.created) await this.deps.monitors.delete({ id: monitor.id, projectId });
      if (row.monitorId && row.movedAtMs === null) return { row, monitorId: row.monitorId };
      return TOPIC_MOVE_TAKEN_OVER;
    }
    // Still unsaved: the evaluation stays, and the next pass adopts it as a cut-short pass's.
    return TOPIC_MOVE_TAKEN_OVER;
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

  private async monitorFor({
    projectId,
    evaluatorId,
  }: {
    projectId: string;
    evaluatorId: string;
  }): Promise<{ id: string; created: boolean }> {
    const adopted = await this.adoptableMonitor({ projectId, evaluatorId });
    if (adopted) return { id: adopted, created: false };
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
    const created = await this.deps.monitors.create({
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
    return { id: created.id, created: true };
  }

  /**
   * The evaluation a cut-short pass created before saving its id: a batch-level topic clustering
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
