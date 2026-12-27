import type { MonitorApi } from "@langwatch/monitor-contract";

import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import { readsEvaluationTopics } from "../rules/topic-evaluation-assignment.rules.ts";
import { isTopicMoveMonitor } from "../rules/topic-move.rules.ts";
import type { TopicMoveProvisioningService } from "./topic-move-provisioning.service.ts";

type TopicDefaultAdoptionDeps = Readonly<{
  defaults: TopicDefaultEvaluationRepository;
  provisioning: Pick<TopicMoveProvisioningService, "isActive">;
  monitors: Pick<MonitorApi, "findById">;
  now: () => number;
}>;

/** Whether the reporting evaluation is now the one the project's topics come from. */
export type TopicDefaultAdoption =
  | Readonly<{ adopted: true; row: TopicDefaultEvaluationRow }>
  | Readonly<{ adopted: false }>;

const NOT_ADOPTED: TopicDefaultAdoption = { adopted: false };

/**
 * Makes a topic clustering evaluation a member created the project's default one, once it reports
 * a topic and the project has no enabled default. A project with topics and no finished move is
 * left to the move. ADR-266, decision 11.
 * @see modules/topic/specs/topic-readers-switch.feature
 */
export class TopicDefaultAdoptionService {
  static create(deps: TopicDefaultAdoptionDeps): TopicDefaultAdoptionService {
    return new TopicDefaultAdoptionService(deps);
  }

  private constructor(private readonly deps: TopicDefaultAdoptionDeps) {}

  async adopt({
    projectId,
    monitorId,
    row,
    hasTopics,
  }: {
    projectId: string;
    /** The topic clustering evaluation that reported. */
    monitorId: string;
    row: TopicDefaultEvaluationRow | null;
    hasTopics: boolean;
  }): Promise<TopicDefaultAdoption> {
    const awaitsMove = row === null ? hasTopics : row.movedAtMs === null;
    if (awaitsMove || (await this.hasEnabledDefault(row))) return NOT_ADOPTED;
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    const evaluatorId = monitor?.evaluatorId;
    if (!monitor?.enabled || !evaluatorId || !isTopicMoveMonitor({ monitor, evaluatorId })) {
      return NOT_ADOPTED;
    }
    const adopted = {
      projectId,
      evaluatorId,
      monitorId,
      monitorCreated: true,
      backfillAfter: null,
      movedAtMs: this.deps.now(),
    };
    if (row) await this.deps.defaults.save({ ...adopted, version: row.version });
    else await this.deps.defaults.create(adopted);
    // Another result of the same run may have written the row first, so the saved one answers.
    const saved = await this.deps.defaults.find({ projectId });
    return readsEvaluationTopics(saved) && saved.monitorId === monitorId
      ? { adopted: true, row: saved }
      : NOT_ADOPTED;
  }

  private async hasEnabledDefault(row: TopicDefaultEvaluationRow | null): Promise<boolean> {
    if (!row?.monitorId) return false;
    const { projectId, monitorId, evaluatorId } = row;
    return this.deps.provisioning.isActive({ projectId, monitorId, evaluatorId });
  }
}
