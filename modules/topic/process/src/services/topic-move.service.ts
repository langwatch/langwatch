import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import type { TopicDefaultEvaluation } from "@langwatch/topic-contract";

import type { EvaluationTopicRepository } from "../repositories/evaluation-topic.repository.ts";
import type {
  TopicClusteringRepository,
  TopicClusteringSeedTopicRow,
} from "../repositories/topic-clustering.repository.ts";
import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import {
  backfillCheckpointOf,
  parseBackfillCheckpoint,
  TOPIC_MOVE_EVALUATION_NAME,
  TOPIC_MOVE_TAKEN_OVER,
  topLevelTopicsOf,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveBackfillService } from "./topic-move-backfill.service.ts";
import type {
  TopicMoveMonitorState,
  TopicMoveProvisioningService,
} from "./topic-move-provisioning.service.ts";

const EDITOR_FLAG = "release_online_evaluations_editor" as const;
/** Turned on once a release that keeps backfill results out of bills and reactions serves. */
const BACKFILL_FLAG = "release_topic_move_backfill" as const;

type TopicMoveDeps = Readonly<{
  clustering: Pick<TopicClusteringRepository, "findSeedTopicRows" | "findProjectsWithTopicsPage">;
  evaluationTopics: Pick<EvaluationTopicRepository, "seedIfEmpty">;
  defaults: TopicDefaultEvaluationRepository;
  provisioning: Pick<TopicMoveProvisioningService, "provision" | "monitorState">;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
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

const GONE_REASON: Record<Exclude<TopicMoveMonitorState, "live">, string> = {
  deleted: "evaluation_deleted",
  changed: "evaluation_changed",
};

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

  /** The move's evaluation while it still is a topic clustering one on the move's evaluator. */
  async findDefaultEvaluations({
    projectId,
  }: {
    projectId: string;
  }): Promise<TopicDefaultEvaluation[]> {
    const row = await this.deps.defaults.find({ projectId });
    if (!row?.monitorId) return [];
    const { monitorId, evaluatorId } = row;
    const state = await this.deps.provisioning.monitorState({ projectId, monitorId, evaluatorId });
    return state === "live" ? [{ projectId, monitorId, evaluatorId }] : [];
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
    const saved = await this.deps.provisioning.provision({ projectId, existing });
    if ("status" in saved) return saved;
    const { row, monitorId } = saved;
    const seeded = await this.seed({ projectId, monitorId, topics });
    const reported = { monitorId, evaluatorId: row.evaluatorId, seeded };
    const backfillHold = await this.flagHold({
      ...scope,
      flag: BACKFILL_FLAG,
      offReason: "backfill_off",
    });
    if (backfillHold) {
      return { ...backfillHold, report: { ...backfillHold.report, ...reported } };
    }
    return this.backfill({
      row,
      monitorId,
      topics,
      reported,
      ...(signal ? { signal } : {}),
      ...(waitForRoom ? { waitForRoom } : {}),
    });
  }

  /** Sends the history, then finishes the move, or holds it when cut short or taken over. */
  private async backfill({
    row: start,
    monitorId,
    topics,
    reported,
    signal,
    waitForRoom,
  }: {
    row: TopicDefaultEvaluationRow;
    monitorId: string;
    topics: readonly TopicClusteringSeedTopicRow[];
    reported: Record<string, unknown>;
    signal?: AbortSignal;
    waitForRoom?: () => Promise<void>;
  }): Promise<TenantMigrationOutcome> {
    const { projectId, evaluatorId } = start;
    let row = start;
    const seen: { state: TopicMoveMonitorState } = { state: "live" };
    const backfill = await this.deps.backfill.run({
      projectId,
      monitorId,
      evaluatorName: TOPIC_MOVE_EVALUATION_NAME,
      topics,
      resumeFrom: parseBackfillCheckpoint(row.backfillAfter),
      onPage: (checkpoint) => {
        row = { ...row, backfillAfter: backfillCheckpointOf(checkpoint) };
        return this.deps.defaults.save(row);
      },
      isLive: async () => {
        seen.state = await this.deps.provisioning.monitorState({
          projectId,
          monitorId,
          evaluatorId,
        });
        return seen.state === "live";
      },
      ...(signal ? { signal } : {}),
      ...(waitForRoom ? { waitForRoom } : {}),
    });
    const report = { ...reported, ...backfill };
    if (backfill.superseded) {
      return { ...TOPIC_MOVE_TAKEN_OVER, report: { ...report, ...TOPIC_MOVE_TAKEN_OVER.report } };
    }
    if (backfill.aborted) return { status: "migrated", heldReason: "pending", report };
    if (backfill.evaluationGone && seen.state !== "live") {
      await this.deps.defaults.save({ ...row, monitorId: null, movedAtMs: this.deps.now() });
      return { status: "finalized", report: { ...report, skipped: GONE_REASON[seen.state] } };
    }
    await this.deps.defaults.save({ ...row, movedAtMs: this.deps.now() });
    return { status: "finalized", report };
  }

  /**
   * The outcome when an earlier pass already finished, or the evaluation was deleted or turned
   * into another kind of evaluation meanwhile: it is then no default and gets no history.
   */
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
    const state = await this.deps.provisioning.monitorState({
      projectId,
      monitorId: existing.monitorId,
      evaluatorId: existing.evaluatorId,
    });
    if (state === "live") return undefined;
    await this.deps.defaults.save({ ...existing, monitorId: null, movedAtMs: this.deps.now() });
    return { status: "finalized", report: { skipped: GONE_REASON[state] } };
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
