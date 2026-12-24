import {
  type AssignEvaluationTopicInput,
  assignEvaluationTopicInputSchema,
  type AssignTopicCommandData,
} from "@langwatch/trace-contract";

import { isWithinTraceAnchorReach } from "../../../rules/trace-anchor-reach.rules.ts";
import type { TraceAnchorService } from "../../../services/trace-anchor.service.ts";

type TraceEvaluationTopicDependencies = Readonly<{
  anchors: Pick<TraceAnchorService, "traceAnchors">;
  assign: (input: AssignTopicCommandData) => Promise<void>;
  logger: Readonly<{ warn(payload: Readonly<Record<string, unknown>>, message: string): void }>;
}>;

/**
 * Writes a topic the project's default topic evaluation found onto its trace's TopicId, at the
 * trace's OccurredAt, and clears the subtopic (ADR-266).
 * Spec: modules/trace/specs/trace-evaluation-topic.feature
 */
export class TraceEvaluationTopicService {
  private constructor(private readonly deps: TraceEvaluationTopicDependencies) {}

  static create(deps: TraceEvaluationTopicDependencies): TraceEvaluationTopicService {
    return new TraceEvaluationTopicService(deps);
  }

  async assign(input: AssignEvaluationTopicInput): Promise<void> {
    const parsed = assignEvaluationTopicInputSchema.parse(input);
    const anchors = await this.deps.anchors.traceAnchors({
      tenantId: parsed.projectId,
      traces: [{ traceId: parsed.traceId, nearMs: parsed.nearMs }],
      purpose: { kind: "event", eventId: parsed.sourceEventId },
    });
    const occurredAt = anchors.get(parsed.traceId);
    if (
      occurredAt === undefined ||
      !isWithinTraceAnchorReach({ occurredAtMs: occurredAt, nearMs: parsed.nearMs })
    ) {
      this.deps.logger.warn(
        { tenantId: parsed.projectId, traceId: parsed.traceId },
        "skipped an evaluation topic whose trace is not stored within reach",
      );
      return;
    }
    await this.deps.assign({
      tenantId: parsed.projectId,
      traceId: parsed.traceId,
      topicId: parsed.topicId,
      topicName: parsed.topicName,
      // An empty subtopic is the stored "no subtopic"; a null would keep the old one.
      subtopicId: "",
      subtopicName: null,
      isIncremental: true,
      occurredAt,
    });
  }
}
