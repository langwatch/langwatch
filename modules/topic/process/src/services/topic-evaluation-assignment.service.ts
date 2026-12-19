/**
 * Projects the results of a project's default topic evaluation into the topic read model the
 * readers already use: the topic's name into the Topic table, the topic onto the trace's TopicId.
 * ADR-266, decision 10.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import { getEnvironment } from "@langwatch/ksuid";
import type { Topic } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopicRepository } from "../repositories/evaluation-topic.repository.ts";
import type { TopicDefaultEvaluationRepository } from "../repositories/topic-default-evaluation.repository.ts";
import {
  evaluationTopicIdOf,
  readsEvaluationTopics,
  type ReportedTopicResult,
  topicResultLabelOf,
} from "../rules/topic-evaluation-assignment.rules.ts";
import { isSameTopicName } from "../rules/topic-hierarchy.rules.ts";
import type { EventingTopicClusteringCommandsService } from "./topic-clustering-commands.service.ts";

type TopicEvaluationAssignmentDeps = Readonly<{
  defaults: Pick<TopicDefaultEvaluationRepository, "find">;
  topics: { findAll(input: { projectId: string }): Promise<Topic[]> };
  evaluationTopics: Pick<EvaluationTopicRepository, "findForEvaluation">;
  /** Puts the project's pre-ownership topics on its stream before anything merges into it. */
  seed: { seedProjectTopicModel(projectId: string): Promise<"seeded" | "skipped"> };
  commands: Pick<EventingTopicClusteringCommandsService, "recordTopics">;
  traces: Pick<TraceApi, "assignEvaluationTopic">;
  now: () => number;
  environment?: () => string;
}>;

/** The evaluation event a result arrived on. */
export type TopicResultEvent = Readonly<{
  projectId: string;
  eventId: string;
  occurredAt: number;
  result: ReportedTopicResult;
}>;

export class TopicEvaluationAssignmentService {
  private constructor(private readonly deps: TopicEvaluationAssignmentDeps) {}

  static create(deps: TopicEvaluationAssignmentDeps): TopicEvaluationAssignmentService {
    return new TopicEvaluationAssignmentService(deps);
  }

  /** Whether the project's topics come from its evaluation, so the daily clustering writes none. */
  async readsFromEvaluation({ projectId }: { projectId: string }): Promise<boolean> {
    return readsEvaluationTopics(await this.deps.defaults.find({ projectId }));
  }

  async assign({ projectId, eventId, occurredAt, result }: TopicResultEvent): Promise<void> {
    const label = topicResultLabelOf(result);
    if (label.kind === "none") return;
    const row = await this.deps.defaults.find({ projectId });
    if (!readsEvaluationTopics(row) || row.monitorId !== result.evaluatorId) return;
    const monitorId = row.monitorId;

    const topics = await this.deps.topics.findAll({ projectId });
    const { id, carriedOver } = evaluationTopicIdOf({
      name: label.name,
      monitorId,
      projectId,
      environment: (this.deps.environment ?? getEnvironment)(),
      topLevelTopics: topics.filter((topic) => topic.parentId === null),
    });
    if (!carriedOver && !topics.some((topic) => topic.id === id)) {
      await this.recordTopic({ projectId, monitorId, id, name: label.name });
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

  /** Merges a topic the evaluation found into the project's topic model, under its derived id. */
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
  }): Promise<void> {
    const kept = await this.deps.evaluationTopics.findForEvaluation({ projectId, monitorId });
    const topic = kept.find((each) => isSameTopicName(each.name, name));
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
          name: topic?.name ?? name,
          parentId: null,
          embeddingsModel: topic?.embeddingsModel ?? "",
          centroid: topic?.centroid ?? [],
          p95Distance: topic?.p95Distance ?? 0,
          automaticallyGenerated: true,
        },
      ],
    });
  }
}
