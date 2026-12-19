import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import type { TopicDefaultEvaluation } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopicRepository } from "../repositories/evaluation-topic.repository.ts";
import type {
  TopicClusteringRepository,
  TopicClusteringSeedTopicRow,
} from "../repositories/topic-clustering.repository.ts";
import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import { dailySlotCron } from "../rules/topic-clustering-process.rules.ts";
import {
  backfillCheckpointOf,
  parseBackfillCheckpoint,
  TOPIC_MOVE_BACKFILL_DAYS,
  TOPIC_MOVE_EVALUATION_NAME,
  TOPIC_MOVE_EVALUATOR_SLUG,
  TOPIC_MOVE_SPEND_DAYS,
  topicMoveDailyCapUsd,
  topicMoveStatement,
  topLevelTopicsOf,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveBackfillService } from "./topic-move-backfill.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const EDITOR_FLAG = "release_online_evaluations_editor" as const;
/** Turned on once a release that keeps backfill results out of bills and reactions serves. */
const BACKFILL_FLAG = "release_topic_move_backfill" as const;
/** The app's KSUID resource for an evaluator id (`KSUID_RESOURCES.EVALUATOR`). */
const EVALUATOR_KSUID_RESOURCE = "evaluator";

type TopicMoveDeps = Readonly<{
  clustering: Pick<
    TopicClusteringRepository,
    "findSeedTopicRows" | "findMaxDailyClusteringSpend" | "findProjectsWithTopicsPage"
  >;
  evaluationTopics: Pick<EvaluationTopicRepository, "seedIfEmpty">;
  defaults: TopicDefaultEvaluationRepository;
  evaluators: Pick<EvaluatorApi, "findBySlug" | "create">;
  monitors: Pick<MonitorApi, "findByEvaluator" | "findById" | "create">;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  traces: Pick<TraceApi, "readConversationPresence">;
  backfill: Pick<TopicMoveBackfillService, "run">;
  now: () => number;
}>;

type FlagHold = {
  status: "migrated";
  heldReason: "person" | "pending";
  report: Record<string, unknown>;
};

type MigrateTenantArgs = Readonly<{
  tenantId: string;
  signal?: AbortSignal;
  waitForRoom?: () => Promise<void>;
}>;

/**
 * Moves one project from the daily topic clustering to a topic clustering online evaluation. Each
 * part is found again on a re-run, so a pass picks up where the last stopped. ADR-266.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicMoveService {
  static create(deps: TopicMoveDeps): TopicMoveService {
    return new TopicMoveService(deps);
  }

  private constructor(private readonly deps: TopicMoveDeps) {}

  /** Projects with any Topic row, the only ones the move concerns. */
  readonly candidateTenants = {
    findTenantIdsAfter: async ({
      cursor,
      limit,
    }: {
      cursor: string | null;
      limit: number;
    }): Promise<string[]> =>
      (await this.deps.clustering.findProjectsWithTopicsPage({ afterId: cursor, take: limit })).map(
        ({ id }) => id,
      ),
  };

  async findDefaultEvaluations({
    projectId,
  }: {
    projectId: string;
  }): Promise<TopicDefaultEvaluation[]> {
    const row = await this.deps.defaults.find({ projectId });
    if (!row?.monitorId) return [];
    const monitor = await this.deps.monitors.findById({ id: row.monitorId, projectId });
    if (!monitor) return [];
    return [{ projectId, monitorId: row.monitorId, evaluatorId: row.evaluatorId }];
  }

  async migrateTenant({
    tenantId: projectId,
    signal,
    waitForRoom,
  }: MigrateTenantArgs): Promise<TenantMigrationOutcome> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return { status: "finalized", report: { skipped: "project_not_found" } };
    const scope = { projectId, organizationId };
    const editorHold = await this.flagHold({
      ...scope,
      flag: EDITOR_FLAG,
      offReason: "online_evaluations_editor_off",
    });
    if (editorHold) return editorHold;
    const existing = await this.deps.defaults.find({ projectId });
    const settled = await this.settledOutcome({ projectId, existing });
    if (settled) return settled;
    const topics = await this.deps.clustering.findSeedTopicRows(projectId);
    const saved = await this.savedRow({ projectId, existing });
    if ("status" in saved) return saved;
    let row = saved.row;
    const { evaluatorId } = row;
    const { monitorId } = saved;
    const seeded = await this.seed({ projectId, monitorId, topics });
    const backfillHold = await this.flagHold({
      ...scope,
      flag: BACKFILL_FLAG,
      offReason: "backfill_off",
    });
    if (backfillHold) {
      return {
        ...backfillHold,
        report: { ...backfillHold.report, monitorId, evaluatorId, seeded },
      };
    }
    const backfill = await this.deps.backfill.run({
      projectId,
      monitorId,
      evaluatorName: TOPIC_MOVE_EVALUATION_NAME,
      topics,
      resumeFrom: parseBackfillCheckpoint(row.backfillAfter),
      onPage: async (checkpoint) => {
        row = { ...row, backfillAfter: backfillCheckpointOf(checkpoint) };
        await this.deps.defaults.save(row);
      },
      isLive: async () => Boolean(await this.deps.monitors.findById({ id: monitorId, projectId })),
      ...(signal ? { signal } : {}),
      ...(waitForRoom ? { waitForRoom } : {}),
    });
    const report = { monitorId, evaluatorId, seeded, ...backfill };
    if (backfill.aborted) return { status: "migrated", heldReason: "pending", report };
    if (backfill.evaluationGone) {
      await this.deps.defaults.save({ ...row, monitorId: null, movedAtMs: this.deps.now() });
      return { status: "finalized", report: { ...report, skipped: "evaluation_deleted" } };
    }
    await this.deps.defaults.save({ ...row, movedAtMs: this.deps.now() });
    return { status: "finalized", report };
  }

  /** The outcome when an earlier pass already finished, or the evaluation was deleted meanwhile. */
  private async settledOutcome({
    projectId,
    existing,
  }: {
    projectId: string;
    existing: TopicDefaultEvaluationRow | null;
  }): Promise<TenantMigrationOutcome | undefined> {
    if (existing?.movedAtMs != null) {
      return { status: "finalized", report: { monitorId: existing.monitorId, alreadyMoved: true } };
    }
    if (!existing?.monitorId) return undefined;
    const monitor = await this.deps.monitors.findById({ id: existing.monitorId, projectId });
    if (monitor) return undefined;
    // A member deleted the evaluation before the move finished: it stays deleted.
    await this.deps.defaults.save({ ...existing, monitorId: null, movedAtMs: this.deps.now() });
    return { status: "finalized", report: { skipped: "evaluation_deleted" } };
  }

  /** The move's row saved with its evaluator and evaluation, or the hold when saving it failed. */
  private async savedRow({
    projectId,
    existing,
  }: {
    projectId: string;
    existing: TopicDefaultEvaluationRow | null;
  }): Promise<{ row: TopicDefaultEvaluationRow; monitorId: string } | TenantMigrationOutcome> {
    const evaluatorId = existing?.evaluatorId ?? (await this.evaluatorFor(projectId));
    const row: TopicDefaultEvaluationRow = existing ?? {
      projectId,
      evaluatorId,
      monitorId: null,
      backfillAfter: null,
      movedAtMs: null,
    };
    await this.deps.defaults.save(row);
    if (row.monitorId) return { row, monitorId: row.monitorId };
    const monitorId = await this.monitorFor({ projectId, evaluatorId }).catch(
      (error: unknown) => error as Error,
    );
    if (monitorId instanceof Error) {
      return {
        status: "migrated",
        heldReason: "proof",
        report: { reason: "online_evaluation_not_saved", error: monitorId.message },
      };
    }
    const withMonitor = { ...row, monitorId };
    await this.deps.defaults.save(withMonitor);
    return { row: withMonitor, monitorId };
  }

  /** The hold while a flag is off (a person turns it on) or unreadable, or nothing when on. */
  private async flagHold({
    projectId,
    organizationId,
    flag,
    offReason,
  }: {
    projectId: string;
    organizationId: string;
    flag: typeof EDITOR_FLAG | typeof BACKFILL_FLAG;
    offReason: string;
  }): Promise<FlagHold | undefined> {
    const state = await this.deps.flags.resolveEnabledState(flag, {
      kind: "project",
      projectId,
      organizationId,
    });
    if (state === "on") return undefined;
    return state === "off"
      ? { status: "migrated", heldReason: "person", report: { reason: offReason } }
      : { status: "migrated", heldReason: "pending", report: { reason: "flag_unreadable", flag } };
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
  }): Promise<string> {
    const adopted = await this.adoptableMonitor({ projectId, evaluatorId });
    if (adopted) return adopted;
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
    return created.id;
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
      if (monitor?.level === "batch" && monitor.checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE) {
        return id;
      }
    }
    return undefined;
  }

  /** Carries the old top-level topics over, only into an evaluation that keeps none yet. */
  private async seed({
    projectId,
    monitorId,
    topics,
  }: {
    projectId: string;
    monitorId: string;
    topics: readonly TopicClusteringSeedTopicRow[];
  }): Promise<number> {
    return this.deps.evaluationTopics.seedIfEmpty({
      projectId,
      monitorId,
      topics: topLevelTopicsOf(topics).map((topic) => ({
        name: topic.name,
        centroid: topic.centroid,
        p95Distance: topic.p95Distance,
        embeddingsModel: topic.embeddingsModel,
      })),
    });
  }
}
