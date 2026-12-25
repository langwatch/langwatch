import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import type { MicrobatchMonitorKey } from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import {
  microbatchWindowOf,
  upstreamResultsStatement,
} from "../../../rules/evaluation-microbatch.rules.ts";
import type {
  MicrobatchMonitor,
  QueuedTrace,
} from "./evaluation-microbatch-conversation-run.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-run");

type EvaluationMicrobatchUpstreamDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "hydrateLangWatchQLTextPage">;
}>;

/** Which dependent runs still wait for the upstream result they follow (ADR-254). */
export class EvaluationMicrobatchUpstreamService {
  static create(deps: EvaluationMicrobatchUpstreamDeps): EvaluationMicrobatchUpstreamService {
    return new EvaluationMicrobatchUpstreamService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchUpstreamDeps) {}

  /**
   * The slots of dependent runs whose upstream result the evaluations view does not show yet. None
   * when the read fails, so they are judged or count a tick as before.
   */
  async pendingOf({
    key,
    monitor,
    callerOf,
    candidates,
  }: {
    key: MicrobatchMonitorKey;
    monitor: MicrobatchMonitor;
    callerOf: () => Promise<LangWatchQLRunCaller>;
    candidates: readonly QueuedTrace[];
  }): Promise<ReadonlySet<string>> {
    const dependents = candidates.filter((trace) => trace.entry.data.dependency);
    if (dependents.length === 0 || monitor.matchPlan.dependsOn.length === 0) return new Set();
    try {
      const { project, protections } = await callerOf();
      const page = await this.deps.analytics.hydrateLangWatchQLTextPage({
        project,
        protections,
        sql: upstreamResultsStatement(monitor.matchPlan.dependsOn),
        calls: [],
        traceIds: dependents.map((trace) => trace.entry.data.traceId),
        window: microbatchWindowOf(dependents.map((trace) => trace.entry)),
        isInstantEvalsEnabled: false,
      });
      const readable = new Set(
        page.rows.map((row) => `${String(row.TraceId)}/${String(row.EvaluationId)}`),
      );
      const isReadable = ({ entry }: QueuedTrace) =>
        readable.has(`${entry.data.traceId}/${entry.data.dependency?.evaluationId}`);
      return new Set(dependents.filter((trace) => !isReadable(trace)).map((trace) => trace.slot));
    } catch (error) {
      logger.warn(
        { ...key, error: error instanceof Error ? error.message : error },
        "Could not read which upstream results are readable; the dependent runs count one tick",
      );
      return new Set();
    }
  }
}
