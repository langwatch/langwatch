import { classifyLangWatchQLRunRefusal, type AnalyticsApi } from "@langwatch/analytics-contract";
import type { MonitorMatchPlan, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { TOPIC_TRACE_INPUT, TOPIC_TRACE_STATEMENT } from "@langwatch/topic-contract";

import { batchItemIsSystemCreated } from "../../../rules/evaluation-batch.rules.ts";

const logger = createLogger("langwatch:evaluation:batch-topic-statement");

/** What a batch-level evaluation reads its windows with. */
export type BatchStatement = Readonly<{
  monitor: MonitorWithEvaluator;
  query: string;
  plan: MonitorMatchPlan;
  byConversation: boolean;
  /** Whether the query is LangWatch's own text, read as the system rather than the project. */
  isSystemStatement: boolean;
}>;

type EvaluationBatchTopicStatementDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "resolveProjectProtections" | "validateLangWatchQL">;
}>;

/**
 * Which statement a topic evaluation LangWatch made reads with. Where a Data privacy rule stops
 * the project reading the saved one, it reads each trace's input with LangWatch's own statement, as
 * the daily clustering does, so a rule never stops a project's topics (ADR-266).
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
export class EvaluationBatchTopicStatementService {
  static create(deps: EvaluationBatchTopicStatementDeps): EvaluationBatchTopicStatementService {
    return new EvaluationBatchTopicStatementService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchTopicStatementDeps) {}

  /** The batch with the statement it runs on; it waits while the privacy policy cannot be read. */
  async read<Batch extends BatchStatement>(
    batch: Batch,
  ): Promise<{ kind: "reads"; batch: Batch } | { kind: "waits" }> {
    const { monitor, query: sql } = batch;
    if (!batchItemIsSystemCreated(monitor)) return { kind: "reads", batch };
    const { projectId, id: monitorId } = monitor;
    const protections = await this.deps.analytics.resolveProjectProtections({ projectId });
    try {
      this.deps.analytics.validateLangWatchQL({
        projectId,
        protections,
        sql,
        isInstantEvalsEnabled: false,
      });
      return { kind: "reads", batch };
    } catch (error) {
      const refusal = classifyLangWatchQLRunRefusal({ error, protections });
      if (refusal.kind === "other") return { kind: "reads", batch };
      if (refusal.kind === "unverified") {
        logger.warn(
          { projectId, monitorId },
          "The privacy policy could not be read; the topic windows run on a later tick",
        );
        return { kind: "waits" };
      }
      const own = {
        ...batch,
        query: TOPIC_TRACE_STATEMENT,
        plan: { ...batch.plan, variables: [TRACE_INPUT_VARIABLE] },
        byConversation: false,
        isSystemStatement: true,
      };
      return { kind: "reads", batch: own };
    }
  }
}

const TRACE_INPUT_VARIABLE: MonitorMatchPlan["variables"][number] = {
  name: TOPIC_TRACE_INPUT.name,
  appFunction: null,
  text: TOPIC_TRACE_INPUT.column,
  source: null,
};
