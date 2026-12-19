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
  backfillCursorOf,
  parseBackfillCursor,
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
/** The app's KSUID resource for an evaluator id (`KSUID_RESOURCES.EVALUATOR`). */
const EVALUATOR_KSUID_RESOURCE = "evaluator";

type TopicMoveDeps = Readonly<{
  clustering: Pick<
    TopicClusteringRepository,
    "findSeedTopicRows" | "findMaxDailyClusteringSpend" | "findProjectsWithTopicsPage"
  >;
  evaluationTopics: Pick<EvaluationTopicRepository, "findForEvaluation" | "replaceForEvaluation">;
  defaults: TopicDefaultEvaluationRepository;
  evaluators: Pick<EvaluatorApi, "findBySlug" | "create">;
  monitors: Pick<MonitorApi, "findByEvaluator" | "create">;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  traces: Pick<TraceApi, "readConversationPresence">;
  backfill: Pick<TopicMoveBackfillService, "run">;
  now: () => number;
}>;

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
    return [{ projectId, monitorId: row.monitorId, evaluatorId: row.evaluatorId }];
  }

  async migrateTenant({
    tenantId: projectId,
    signal,
    waitForRoom,
  }: MigrateTenantArgs): Promise<TenantMigrationOutcome> {
    const gate = await this.gate(projectId);
    if (gate) return gate;
    const existing = await this.deps.defaults.find({ projectId });
    if (existing?.movedAtMs != null) {
      return { status: "finalized", report: { monitorId: existing.monitorId, alreadyMoved: true } };
    }
    const topics = await this.deps.clustering.findSeedTopicRows(projectId);
    const evaluatorId = existing?.evaluatorId ?? (await this.evaluatorFor(projectId));
    let row: TopicDefaultEvaluationRow = existing ?? {
      projectId,
      evaluatorId,
      monitorId: null,
      backfillAfter: null,
      movedAtMs: null,
    };
    await this.deps.defaults.save(row);
    if (!row.monitorId) {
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
      row = { ...row, monitorId };
      await this.deps.defaults.save(row);
    }
    const monitorId = row.monitorId!;
    const seeded = await this.seed({ projectId, monitorId, topics });
    const backfill = await this.deps.backfill.run({
      projectId,
      monitorId,
      evaluatorName: TOPIC_MOVE_EVALUATION_NAME,
      topics,
      after: parseBackfillCursor(row.backfillAfter),
      onPage: async (after) => {
        row = { ...row, backfillAfter: backfillCursorOf(after) };
        await this.deps.defaults.save(row);
      },
      ...(signal ? { signal } : {}),
      ...(waitForRoom ? { waitForRoom } : {}),
    });
    const report = { monitorId, evaluatorId, seeded, ...backfill };
    if (backfill.aborted) return { status: "migrated", heldReason: "pending", report };
    await this.deps.defaults.save({ ...row, movedAtMs: this.deps.now() });
    return { status: "finalized", report };
  }

  /** Why the project waits, or nothing when it may move now. */
  private async gate(projectId: string): Promise<TenantMigrationOutcome | undefined> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return { status: "finalized", report: { skipped: "project_not_found" } };
    const flag = await this.deps.flags.resolveEnabledState(EDITOR_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
    if (flag === "on") return undefined;
    const reason = flag === "off" ? "online_evaluations_editor_off" : "flag_unreadable";
    return {
      status: "migrated",
      heldReason: flag === "off" ? "person" : "pending",
      report: { reason },
    };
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
    const [found] = await this.deps.monitors.findByEvaluator({ projectId, evaluatorId });
    if (found) return found.id;
    const now = this.deps.now();
    const [presence, maxDailyUsd] = await Promise.all([
      this.deps.traces.readConversationPresence({
        projectId,
        occurredSinceMs: now - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS,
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
    const kept = await this.deps.evaluationTopics.findForEvaluation({ projectId, monitorId });
    const topLevel = topLevelTopicsOf(topics);
    if (kept.length > 0 || topLevel.length === 0) return 0;
    await this.deps.evaluationTopics.replaceForEvaluation({
      projectId,
      monitorId,
      topics: topLevel.map((topic) => ({
        name: topic.name,
        centroid: topic.centroid,
        p95Distance: topic.p95Distance,
        embeddingsModel: topic.embeddingsModel,
      })),
    });
    return topLevel.length;
  }
}
