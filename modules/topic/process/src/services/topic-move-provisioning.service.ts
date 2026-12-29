import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { getEnvironment } from "@langwatch/ksuid";
import type { Monitor, MonitorApi, MonitorCreateInput } from "@langwatch/monitor-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { Temporal, toDate } from "@langwatch/time";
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
  TOPIC_MOVE_REMOVED,
  TOPIC_MOVE_REMOVING,
  TOPIC_MOVE_SPEND_DAYS,
  TOPIC_MOVE_TAKEN_OVER,
  topicMoveBackfillWindow,
  topicMoveFirstWindowStartMs,
  topicMoveDailyCapUsd,
  TOPIC_MOVE_EVALUATOR_ID_ATTEMPTS,
  topicMoveObjectId,
  type TopicMoveBackfillWindow,
  topicMoveStatement,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveBackfillSave } from "./topic-move-backfill.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Writes one pass tries before it leaves the row to the pass that keeps getting ahead. */
const SAVE_ATTEMPTS = 3;

type TopicMoveProvisioningDeps = Readonly<{
  clustering: Pick<TopicClusteringRepository, "findMaxDailyClusteringSpend">;
  defaults: TopicDefaultEvaluationRepository;
  evaluators: Pick<EvaluatorApi, "findBySlug" | "findById" | "listVersions" | "create">;
  monitors: Pick<MonitorApi, "findById" | "create">;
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
 * saved. Both objects carry ids derived from the project, so every pass targets the same ones.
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

  /** Whether the move's evaluation still exists as the move's kind and is enabled. */
  async isActive({
    projectId,
    monitorId,
    evaluatorId,
  }: {
    projectId: string;
    monitorId: string;
    evaluatorId: string;
  }): Promise<boolean> {
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    return monitor !== undefined && monitor.enabled && isTopicMoveMonitor({ monitor, evaluatorId });
  }

  /**
   * The move's row with its evaluation created and marked, or the hold when that failed. The
   * evaluation is created only while the row is unmarked, and never again once marked, so a
   * member's delete sticks (ADR-266, decision 5).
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
    if (existing && existing.backfillAfter !== TOPIC_MOVE_REMOVED) {
      const monitorId = existing.monitorId ?? this.monitorIdOf({ projectId, index: 0 });
      return this.createAndMark({ projectId, monitorId });
    }
    const evaluator = await this.evaluatorFor(projectId);
    if ("status" in evaluator) return evaluator;
    const monitorId = this.monitorIdOf({ projectId, index: evaluator.index });
    const draft = {
      projectId,
      evaluatorId: evaluator.id,
      monitorId,
      monitorCreated: false,
      backfillAfter: null,
      movedAtMs: null,
    };
    if (existing) await this.deps.defaults.save({ ...draft, version: existing.version });
    else await this.deps.defaults.create(draft);
    // Read back: another pass may have created the row, or marked its evaluation, first.
    return this.createAndMark({ projectId, monitorId });
  }

  private monitorIdOf(input: { projectId: string; index: number }): string {
    return topicMoveObjectId({ resource: "monitor", ...input, ...this.ids() });
  }

  /** Creates the evaluation while the row is unmarked and marks it, adopting what is saved. */
  private async createAndMark({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<TopicMoveProvisioned | TenantMigrationOutcome> {
    let row = await this.deps.defaults.find({ projectId });
    for (let attempt = 0; row && attempt < SAVE_ATTEMPTS; attempt++) {
      if (row.movedAtMs !== null || isRemovedRow(row)) return TOPIC_MOVE_TAKEN_OVER;
      if (row.monitorId && row.monitorCreated) return { row, monitorId: row.monitorId };
      const created = await this.createUnlessMarked({ row, monitorId });
      if ("status" in created) return created;
      if ("stale" in created) {
        row = created.stale;
        continue;
      }
      // The backfill's window is fixed with the mark: it ends where the first live window starts.
      const window = topicMoveBackfillWindow({ beforeMs: created.firstStartMs });
      const result = await this.deps.defaults.save({
        ...row,
        monitorId,
        monitorCreated: true,
        backfillAfter: row.backfillAfter ?? backfillCheckpointOf({ window }),
      });
      row = result.saved ? result.row : await this.deps.defaults.find({ projectId });
    }
    return TOPIC_MOVE_TAKEN_OVER;
  }

  /**
   * Creates the evaluation unless it exists, right after reading the row again, and answers when
   * it was created: a pass whose read is out of date creates nothing and answers the saved row as
   * `stale`. The hold when it failed.
   */
  private async createUnlessMarked({
    row,
    monitorId,
  }: {
    row: TopicDefaultEvaluationRow;
    monitorId: string;
  }): Promise<
    { firstStartMs: number } | { stale: TopicDefaultEvaluationRow } | TenantMigrationOutcome
  > {
    const { projectId, evaluatorId } = row;
    const existing = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (existing) return { firstStartMs: firstStartOf({ projectId, monitor: existing }) };
    const input = await this.monitorInput({ projectId, evaluatorId, id: monitorId });
    const current = await this.deps.defaults.find({ projectId });
    if (!current) return TOPIC_MOVE_TAKEN_OVER;
    if (current.version !== row.version) return { stale: current };
    const created = await this.deps.monitors.create(input).then(
      (monitor) => monitor,
      (error: unknown) => error as Error,
    );
    if (!(created instanceof Error)) {
      return { firstStartMs: firstStartOf({ projectId, monitor: created }) };
    }
    // A pass creating under the same id at once wins the insert; the other then finds it.
    const raced = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (raced) return { firstStartMs: firstStartOf({ projectId, monitor: raced }) };
    if (isEvaluatorGone(created)) return this.finishWithoutEvaluation(current);
    return {
      status: "migrated",
      heldReason: "proof",
      report: { reason: "online_evaluation_not_saved", error: created.message },
    };
  }

  /** A member archived the move's evaluator before its evaluation existed: every retry fails. */
  private async finishWithoutEvaluation(
    row: TopicDefaultEvaluationRow,
  ): Promise<TenantMigrationOutcome> {
    if (!(await this.finish({ row, monitorId: null }))) return TOPIC_MOVE_TAKEN_OVER;
    return { status: "finalized", report: { skipped: "evaluator_archived" } };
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

  /** The id environment every pass of this deployment derives the move's ids in. */
  private ids(): { environment: string } {
    return { environment: getEnvironment() };
  }

  /**
   * The move's evaluator: found by its system slug, else the first derived id in the walk that is
   * this project's evaluator of the move's making or is free to create. Every pass walks the same
   * ids, so two passes land on one evaluator (ADR-266, decision 5).
   */
  private async evaluatorFor(
    projectId: string,
  ): Promise<{ id: string; index: number } | TenantMigrationOutcome> {
    const found = await this.deps.evaluators.findBySlug({
      slug: TOPIC_MOVE_EVALUATOR_SLUG,
      projectId,
    });
    const walk = Array.from({ length: TOPIC_MOVE_EVALUATOR_ID_ATTEMPTS }, (_, index) => ({
      id: topicMoveObjectId({ resource: "evaluator", projectId, index, ...this.ids() }),
      index,
    }));
    if (found) return walk.find(({ id }) => id === found.id) ?? { id: found.id, index: 0 };
    for (const step of walk) {
      if (await this.claimsEvaluatorId({ projectId, id: step.id })) return step;
    }
    return { status: "finalized", report: { skipped: "evaluator_id_taken" } };
  }

  /**
   * Whether `evaluator` is the move's: under its system slug, or one the move made while an
   * archived evaluator held that slug, which nobody changed since.
   */
  private async isOwnEvaluator({ id, projectId, slug, name, config }: Evaluator): Promise<boolean> {
    if (slug === TOPIC_MOVE_EVALUATOR_SLUG) return true;
    if (name !== TOPIC_MOVE_EVALUATION_NAME) return false;
    const { evaluatorType } = (config ?? {}) as { evaluatorType?: unknown };
    if (evaluatorType !== TOPIC_CLUSTERING_EVALUATOR_TYPE) return false;
    const { versions } = await this.deps.evaluators.listVersions({ projectId, evaluatorId: id });
    return versions.every(({ authorKind }) => authorKind === "system");
  }

  /** Whether the move's evaluator holds `id`: one of its making, or just created. */
  private async claimsEvaluatorId({ projectId, id }: { projectId: string; id: string }) {
    const held = await this.deps.evaluators.findById({ id, projectId });
    if (held) return this.isOwnEvaluator(held);
    const created = await this.deps.evaluators
      .create({
        id,
        projectId,
        name: TOPIC_MOVE_EVALUATION_NAME,
        slug: TOPIC_MOVE_EVALUATOR_SLUG,
        type: "evaluator",
        config: { evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE, settings: {} },
        caller: { type: "system" },
      })
      .catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== "evaluator_id_taken") throw error;
      });
    if (created) return true;
    // Taken: by another pass at once, or by an older evaluator.
    const raced = await this.deps.evaluators.findById({ id, projectId });
    return raced ? this.isOwnEvaluator(raced) : false;
  }

  private async monitorInput({
    projectId,
    evaluatorId,
    id,
  }: {
    projectId: string;
    evaluatorId: string;
    id: string;
  }): Promise<MonitorCreateInput> {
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
    return {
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
      batchStartsAt: toDate(
        Temporal.Instant.fromEpochMilliseconds(
          topicMoveFirstWindowStartMs({ projectId, createdAtMs: now }),
        ),
      ),
      systemCreated: true,
      dailyCapUsd: topicMoveDailyCapUsd(maxDailyUsd),
    };
  }
}

/** A row that names the clean-up's evaluator: a new evaluation on it would have no evaluator. */
function isRemovedRow({ backfillAfter }: TopicDefaultEvaluationRow): boolean {
  return backfillAfter === TOPIC_MOVE_REMOVING || backfillAfter === TOPIC_MOVE_REMOVED;
}

/** The monitor refused its evaluator as archived or gone (ADR-266, decision 5). */
function isEvaluatorGone(error: Error): boolean {
  return (error as { code?: unknown }).code === "evaluator_not_found";
}

/** The first window start saved on the evaluation; one saved without it reads its creation. */
function firstStartOf({
  projectId,
  monitor,
}: {
  projectId: string;
  monitor: Pick<Monitor, "batchStartsAt" | "createdAt">;
}): number {
  return (
    monitor.batchStartsAt?.getTime() ??
    topicMoveFirstWindowStartMs({ projectId, createdAtMs: monitor.createdAt.getTime() })
  );
}
