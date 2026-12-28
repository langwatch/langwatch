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
  parseBackfillCheckpoint,
  TOPIC_MOVE_EVALUATION_NAME,
  TOPIC_MOVE_REMOVING,
  TOPIC_MOVE_TAKEN_OVER,
  topLevelTopicsOf,
} from "../rules/topic-move.rules.ts";
import type { TopicMoveBackfillService } from "./topic-move-backfill.service.ts";
import type { TopicMovePaceService } from "./topic-move-pace.service.ts";
import type {
  TopicMoveMonitorState,
  TopicMoveProvisioningService,
} from "./topic-move-provisioning.service.ts";
import type { TopicRecentUseService } from "./topic-recent-use.service.ts";

const EDITOR_FLAG = "release_online_evaluations_editor" as const;

type TopicMoveDeps = Readonly<{
  clustering: Pick<TopicClusteringRepository, "findSeedTopicRows" | "findProjectsWithTopicsPage">;
  evaluationTopics: Pick<EvaluationTopicRepository, "seedIfEmpty">;
  defaults: Pick<TopicDefaultEvaluationRepository, "find">;
  provisioning: Pick<
    TopicMoveProvisioningService,
    "provision" | "monitorState" | "isActive" | "savePosition" | "finish"
  >;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  backfill: Pick<TopicMoveBackfillService, "run">;
  /** Whether the project's topics are in use, which a project not moved yet must show. */
  recentUse: Pick<TopicRecentUseService, "read">;
  /** The sending time of one pass, which every project it walks shares. */
  pace: Pick<TopicMovePaceService, "startPass" | "isPassSpent">;
  /** The NLP service the new clustering's model calls need; absent, the project is not moved. */
  nlpServiceUrl: string | undefined;
}>;

type MoveHold = {
  status: "migrated";
  heldReason: "person" | "pending";
  report: Record<string, unknown>;
};

/** The daily clustering runs on LangEvals, so without the NLP service it keeps the project. */
const NLP_SERVICE_HOLD: MoveHold = {
  status: "migrated",
  heldReason: "person",
  report: { reason: "nlp_service_not_configured" },
};

/** Created and seeded by this pass; its history waits for the next, so every project is created. */
const HISTORY_WAITS = "history_waits";

/** Its evaluation exists; its history waits, as this pass has no sending time left. */
const PASS_TIME_HOLD: MoveHold = {
  status: "migrated",
  heldReason: "pending",
  report: { reason: "history_pass_time_used" },
};

/** Nothing to move: settled, and read again by each pass, so topics that start later move it. */
const NO_RECENT_TOPICS: TenantMigrationOutcome = {
  status: "migrated",
  report: { reason: "no_recent_topics" },
};

const RECENT_TOPICS_UNREADABLE: MoveHold = {
  status: "migrated",
  heldReason: "pending",
  report: { reason: "recent_topics_unreadable" },
};

export type MigrateTenantArgs = Readonly<{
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

  /** Projects with any Topic row, which only those with recent topics leave moved. */
  readonly candidateTenants = {
    findTenantIdsAfter: async ({
      cursor,
      limit,
    }: {
      cursor: string | null;
      limit: number;
    }): Promise<string[]> => {
      if (cursor === null) this.deps.pace.startPass();
      const page = { afterId: cursor, take: limit };
      return (await this.deps.clustering.findProjectsWithTopicsPage(page)).map(({ id }) => id);
    },
  };

  /** The move's evaluation while it still is a topic clustering one on the move's evaluator. */
  async findDefaultEvaluations({
    projectId,
  }: {
    projectId: string;
  }): Promise<TopicDefaultEvaluation[]> {
    const row = await this.deps.defaults.find({ projectId });
    if (!row?.monitorId || !row.monitorCreated) return [];
    const { monitorId, evaluatorId } = row;
    const state = await this.deps.provisioning.monitorState({ projectId, monitorId, evaluatorId });
    return state === "live" ? [{ projectId, monitorId, evaluatorId }] : [];
  }

  /**
   * The default topic evaluation while the project's topics come from it and the daily clustering
   * writes none. Deleted, paused or with the editor flag off its windows never run, so the daily
   * clustering resumes; an unreadable flag changes nothing.
   */
  async findActiveDefaultEvaluations({
    projectId,
  }: {
    projectId: string;
  }): Promise<TopicDefaultEvaluation[]> {
    const row = await this.deps.defaults.find({ projectId });
    if (!row?.monitorId || !row.monitorCreated) return [];
    const { monitorId, evaluatorId } = row;
    const active = await this.deps.provisioning.isActive({ projectId, monitorId, evaluatorId });
    if (!active || (await this.isEditorOff(projectId))) return [];
    return [{ projectId, monitorId, evaluatorId }];
  }

  async migrateTenant({
    tenantId: projectId,
    signal,
    waitForRoom,
  }: MigrateTenantArgs): Promise<TenantMigrationOutcome> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return { status: "finalized", report: { skipped: "project_not_found" } };
    const existing = await this.deps.defaults.find({ projectId });
    const unused = await this.unusedOutcome({ projectId, existing });
    if (unused) return unused;
    const editorHold = await this.editorFlagHold({ projectId, organizationId });
    if (editorHold) return editorHold;
    if (existing?.movedAtMs != null) {
      return { status: "finalized", report: { monitorId: existing.monitorId, alreadyMoved: true } };
    }
    if (!this.deps.nlpServiceUrl) return NLP_SERVICE_HOLD;
    const isCreated = existing?.monitorCreated === true;
    if (isCreated && (await this.deps.pace.isPassSpent())) return PASS_TIME_HOLD;
    const topics = await this.deps.clustering.findSeedTopicRows(projectId);
    const saved = await this.deps.provisioning.provision({ projectId, existing });
    if ("status" in saved) return saved;
    const gone = await this.goneOutcome(saved);
    if (gone) return gone;
    const { row, monitorId } = saved;
    const seeded = await this.seed({ projectId, monitorId, topics });
    const reported = { monitorId, evaluatorId: row.evaluatorId, seeded };
    if (!isCreated) {
      const report = { ...reported, reason: HISTORY_WAITS };
      return { status: "migrated", heldReason: "pending", report };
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

  /** The outcome of a project with no evaluation yet and no topics in use, or no answer to that. */
  private async unusedOutcome({
    projectId,
    existing,
  }: {
    projectId: string;
    existing: TopicDefaultEvaluationRow | null;
  }): Promise<TenantMigrationOutcome | undefined> {
    if (existing?.monitorCreated || existing?.movedAtMs != null) return undefined;
    // The clean-up finishes its removal first; it hands the project back once topics are in use.
    if (existing?.backfillAfter === TOPIC_MOVE_REMOVING) return TOPIC_MOVE_TAKEN_OVER;
    const use = await this.deps.recentUse.read({ projectId });
    if (use === "used") return undefined;
    return use === "unreadable" ? RECENT_TOPICS_UNREADABLE : NO_RECENT_TOPICS;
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
      onPage: async (position) => {
        const saved = await this.deps.provisioning.savePosition({ row, monitorId, position });
        row = saved.row;
        return saved.save;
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
    const takenOver = {
      ...TOPIC_MOVE_TAKEN_OVER,
      report: { ...report, reason: "move_taken_over" },
    };
    if (backfill.superseded) return takenOver;
    if (backfill.aborted) return { status: "migrated", heldReason: "pending", report };
    const gone = backfill.evaluationGone && seen.state !== "live" ? seen.state : undefined;
    const finished = await this.deps.provisioning.finish({
      row,
      monitorId: gone ? null : monitorId,
    });
    if (!finished) return takenOver;
    if (gone) return { status: "finalized", report: { ...report, skipped: GONE_REASON[gone] } };
    return { status: "finalized", report };
  }

  /**
   * The outcome when the evaluation was deleted or turned into another kind of evaluation, checked
   * once it is created and before seeding: it is then no default and gets no history.
   */
  private async goneOutcome({
    row,
    monitorId,
  }: {
    row: TopicDefaultEvaluationRow;
    monitorId: string;
  }): Promise<TenantMigrationOutcome | undefined> {
    const state = await this.deps.provisioning.monitorState({
      projectId: row.projectId,
      monitorId,
      evaluatorId: row.evaluatorId,
    });
    if (state === "live") return undefined;
    const finished = await this.deps.provisioning.finish({ row, monitorId: null });
    if (!finished) return TOPIC_MOVE_TAKEN_OVER;
    return { status: "finalized", report: { skipped: GONE_REASON[state] } };
  }

  /** Whether the editor flag is off for the project, which stops its batch windows (ADR-261). */
  private async isEditorOff(projectId: string): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return true;
    return (await this.editorFlagState({ projectId, organizationId })) === "off";
  }

  private editorFlagState(scope: { projectId: string; organizationId: string }) {
    return this.deps.flags.resolveEnabledState(EDITOR_FLAG, { kind: "project", ...scope });
  }

  /** The hold while the editor flag is off (a person turns it on) or unreadable; none when on. */
  private async editorFlagHold({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string;
  }): Promise<MoveHold | undefined> {
    const state = await this.editorFlagState({ projectId, organizationId });
    if (state === "on") return undefined;
    return state === "off"
      ? {
          status: "migrated",
          heldReason: "person",
          report: { reason: "online_evaluations_editor_off" },
        }
      : {
          status: "migrated",
          heldReason: "pending",
          report: { reason: "flag_unreadable", flag: EDITOR_FLAG },
        };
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
