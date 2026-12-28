/**
 * Projects the results of a project's default topic evaluation into the topic read model the
 * readers already use: the topic's name into the Topic table, the topic onto the trace's TopicId.
 * ADR-266, decision 10.
 * @see modules/topic/specs/topic-readers-switch.feature
 */
import { getEnvironment } from "@langwatch/ksuid";
import type { Topic } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopicRepository } from "../repositories/evaluation-topic.repository.ts";
import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../repositories/topic-default-evaluation.repository.ts";
import {
  evaluationTopicIdOf,
  readsEvaluationTopics,
  type ReportedTopicResult,
  topicResultLabelOf,
} from "../rules/topic-evaluation-assignment.rules.ts";
import { isSameTopicName } from "../rules/topic-hierarchy.rules.ts";
import type { EventingTopicClusteringCommandsService } from "./topic-clustering-commands.service.ts";
import type { TopicDefaultAdoptionService } from "./topic-default-adoption.service.ts";

type TopicEvaluationAssignmentDeps = Readonly<{
  defaults: Pick<TopicDefaultEvaluationRepository, "find">;
  adoption: Pick<TopicDefaultAdoptionService, "adopt">;
  topics: { findAll(input: { projectId: string }): Promise<Topic[]> };
  evaluationTopics: Pick<EvaluationTopicRepository, "findForEvaluation">;
  /** Puts the project's pre-ownership topics on its stream before anything merges into it. */
  seed: { seedProjectTopicModel(projectId: string): Promise<"seeded" | "skipped"> };
  commands: Pick<EventingTopicClusteringCommandsService, "recordTopics">;
  traces: Pick<TraceApi, "assignEvaluationTopic">;
  now: () => number;
  environment?: () => string;
}>;

/** How long one project's move row and topics are reused across its results. */
export const TOPIC_ASSIGNMENT_CACHE_MS = 60_000;

/** What a window's results share: the project's move row and topics, read once. */
type ProjectTopics = {
  readAtMs: number;
  row: TopicDefaultEvaluationRow | null;
  topics: Topic[];
  /** Topic evaluations found not to be the project's default since the read. */
  others: Set<string>;
};

/** The evaluation event a result arrived on. */
export type TopicResultEvent = Readonly<{
  projectId: string;
  eventId: string;
  occurredAt: number;
  result: ReportedTopicResult;
}>;

export class TopicEvaluationAssignmentService {
  private readonly projects = new Map<string, ProjectTopics>();

  private constructor(private readonly deps: TopicEvaluationAssignmentDeps) {}

  static create(deps: TopicEvaluationAssignmentDeps): TopicEvaluationAssignmentService {
    return new TopicEvaluationAssignmentService(deps);
  }

  async assign({ projectId, eventId, occurredAt, result }: TopicResultEvent): Promise<void> {
    const label = topicResultLabelOf(result);
    if (label.kind === "none") return;
    const project = await this.projectTopics({ projectId });
    const monitorId = result.evaluatorId;
    if (!(await this.isDefault({ projectId, monitorId, project }))) return;
    const { topics } = project;

    const { id, carriedOver } = evaluationTopicIdOf({
      name: label.name,
      monitorId,
      projectId,
      environment: (this.deps.environment ?? getEnvironment)(),
      topLevelTopics: topics.filter((topic) => topic.parentId === null),
    });
    if (!carriedOver && !topics.some((topic) => topic.id === id)) {
      const recorded = await this.recordTopic({ projectId, monitorId, id, name: label.name });
      if (recorded.kind === "not_kept") return;
      project.topics = [...topics, recorded.topic];
    }

    await this.deps.traces.assignEvaluationTopic({
      projectId,
      traceId: label.traceId,
      topicId: id,
      topicName: label.name,
      nearMs: occurredAt,
      sourceEventId: eventId,
    });
  }

  /** Whether the project's topics come from this evaluation, adopted when no other gives them. */
  private async isDefault({
    projectId,
    monitorId,
    project,
  }: {
    projectId: string;
    monitorId: string;
    project: ProjectTopics;
  }): Promise<boolean> {
    if (readsEvaluationTopics(project.row) && project.row.monitorId === monitorId) return true;
    if (project.others.has(monitorId)) return false;
    const adoption = await this.deps.adoption.adopt({
      projectId,
      monitorId,
      row: project.row,
      hasTopics: project.topics.length > 0,
    });
    if (adoption.adopted) project.row = adoption.row;
    else project.others.add(monitorId);
    return adoption.adopted;
  }

  /** The project's move row and topics, read again once they are older than the cache. */
  private async projectTopics({ projectId }: { projectId: string }): Promise<ProjectTopics> {
    const nowMs = this.deps.now();
    const cached = this.projects.get(projectId);
    if (cached && nowMs - cached.readAtMs < TOPIC_ASSIGNMENT_CACHE_MS) return cached;
    const [row, topics] = await Promise.all([
      this.deps.defaults.find({ projectId }),
      this.deps.topics.findAll({ projectId }),
    ]);
    for (const [key, entry] of this.projects) {
      if (nowMs - entry.readAtMs >= TOPIC_ASSIGNMENT_CACHE_MS) this.projects.delete(key);
    }
    const read = { readAtMs: nowMs, row, topics, others: new Set<string>() };
    this.projects.set(projectId, read);
    return read;
  }

  /**
   * Merges a topic the evaluation keeps into the project's topic model, under its derived id. A
   * name the evaluation no longer keeps has no centroid to give it, so nothing is recorded.
   */
  private async recordTopic({
    projectId,
    monitorId,
    id,
    name,
  }: {
    projectId: string;
    monitorId: string;
    id: string;
    name: string;
  }): Promise<{ kind: "recorded"; topic: Topic } | { kind: "not_kept" }> {
    const kept = await this.deps.evaluationTopics.findForEvaluation({ projectId, monitorId });
    const topic = kept.find((each) => isSameTopicName(each.name, name));
    if (!topic || topic.centroid.length === 0) return { kind: "not_kept" };
    await this.deps.seed.seedProjectTopicModel(projectId);
    await this.deps.commands.recordTopics({
      tenantId: projectId,
      occurredAt: this.deps.now(),
      mode: "merge",
      source: "clustering",
      dedupeKey: `evaluation:${monitorId}:${id}`,
      topics: [
        {
          id,
          name: topic.name,
          parentId: null,
          embeddingsModel: topic.embeddingsModel,
          centroid: topic.centroid,
          p95Distance: topic.p95Distance,
          automaticallyGenerated: true,
        },
      ],
    });
    return {
      kind: "recorded",
      topic: { id, name: topic.name, parentId: null, automaticallyGenerated: true },
    };
  }
}
