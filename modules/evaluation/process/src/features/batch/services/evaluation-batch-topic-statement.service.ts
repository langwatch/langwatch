import {
  classifyLangWatchQLRunRefusal,
  type AnalyticsApi,
  type LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import type { MonitorMatchPlan, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import { batchItemIsSystemCreated } from "../../../rules/evaluation-batch.rules.ts";
import { topicTraceReadOf } from "../../../rules/evaluation-topic-clustering.rules.ts";
import { EvaluationRunCallerService } from "../../../services/evaluation-run-caller.service.ts";

const logger = createLogger("langwatch:evaluation:batch-topic-statement");

/** What a batch-level evaluation reads its windows with. */
export type BatchStatement = Readonly<{
  monitor: MonitorWithEvaluator;
  query: string;
  plan: MonitorMatchPlan;
  byConversation: boolean;
}>;

/** The batch as its windows run it and who they read as, or that they wait for a later tick. */
type BatchReading<Batch> =
  | Readonly<{ kind: "reads"; batch: Batch; callerOf: () => Promise<LangWatchQLRunCaller> }>
  | Readonly<{ kind: "waits" }>;

type EvaluationBatchTopicStatementDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveSavedBackgroundQueryProtections"
    | "resolveSystemStatementProtections"
    | "validateLangWatchQL"
  >;
}>;

/** Resolved on the first call and kept for the run. */
function once<Value>(resolve: () => Promise<Value>): () => Promise<Value> {
  let held: Promise<Value> | undefined;
  return () => (held ??= resolve());
}

/**
 * Which statement a batch run reads with, and as whom. A topic evaluation LangWatch made reads
 * each trace's input, as the daily clustering does, only where a Data privacy rule would refuse
 * its saved statement in the run itself (ADR-266).
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
export class EvaluationBatchTopicStatementService {
  static create(deps: EvaluationBatchTopicStatementDeps): EvaluationBatchTopicStatementService {
    return new EvaluationBatchTopicStatementService(deps);
  }

  private readonly callers: EvaluationRunCallerService;

  private constructor(private readonly deps: EvaluationBatchTopicStatementDeps) {
    this.callers = EvaluationRunCallerService.create(deps);
  }

  async read<Batch extends BatchStatement>(batch: Batch): Promise<BatchReading<Batch>> {
    const { monitor, query: sql } = batch;
    const { projectId, id: monitorId } = monitor;
    const asProject = once(() => this.callers.asProject({ projectId }));
    const saved = { kind: "reads", batch, callerOf: asProject } as const;
    if (!batchItemIsSystemCreated(monitor)) return saved;
    let caller: LangWatchQLRunCaller;
    try {
      caller = await asProject();
    } catch (error) {
      logger.warn({ projectId, monitorId, error }, "The topic windows wait: no caller resolved");
      return { kind: "waits" };
    }
    const { project, protections } = caller;
    try {
      const statement = { projectId, protections, sql, isInstantEvalsEnabled: false };
      this.deps.analytics.validateLangWatchQL(statement);
      return saved;
    } catch (error) {
      const refusal = classifyLangWatchQLRunRefusal({ error, protections });
      if (refusal.kind === "other") return saved;
      if (refusal.kind === "unverified") {
        logger.warn({ projectId, monitorId }, "The topic windows wait: privacy policy unreadable");
        return { kind: "waits" };
      }
      return {
        kind: "reads",
        batch: { ...batch, ...topicTraceReadOf(batch.plan), byConversation: false },
        callerOf: once(() => this.callers.asSystem({ project })),
      };
    }
  }
}
