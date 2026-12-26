/**
 * The reads behind an estimate: each runs through Analytics as the viewer, bounded by its
 * window and LIMIT, under the project's LangWatchQL rate limit.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type {
  AnalyticsApi,
  LangWatchQLPass,
  LangWatchQLQueryResult,
  LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import type { Instant } from "@langwatch/time";

import { type EstimateView, windowParameters } from "../rules/online-evaluation-estimate.rules.ts";

type Level = OnlineEvaluationEstimateInput["level"];
type EstimateReads = Pick<AnalyticsApi, "executeLangWatchQLPass" | "assertLangWatchQLWithinBounds">;

/** One estimate's view of the work: who reads, the WHERE it counts, and when. */
export type EstimateRun = Readonly<{
  caller: LangWatchQLRunCaller;
  viewer: string;
  projectId: string;
  level: Level;
  /** The level it is judged at: a batch over conversations is only counted as conversations. */
  judgedLevel: Level;
  view: EstimateView;
  conditions: readonly string[];
  now: Instant;
}>;

export class OnlineEvaluationEstimateReadService {
  static create({ analytics }: { analytics: EstimateReads }): OnlineEvaluationEstimateReadService {
    return new OnlineEvaluationEstimateReadService(analytics);
  }

  private constructor(private readonly analytics: EstimateReads) {}

  /** The first trace ids of the draft's matches; ids are random, so the first are a fair sample. */
  async firstTraceIds({
    limit,
    ...read
  }: {
    run: EstimateRun;
    sql: string;
    window: { start: Instant; end: Instant };
    limit: number;
  }): Promise<string[]> {
    const result = await this.pass({ ...read, pass: { kind: "keys", keyColumns: [], limit } });
    return result.rows.flatMap((row) => (typeof row.TraceId === "string" ? [row.TraceId] : []));
  }

  async count(input: {
    run: EstimateRun;
    sql: string;
    window: { start: Instant; end: Instant };
    limit: number;
  }): Promise<number> {
    const result = await this.pass({ ...input, pass: { kind: "count", limit: input.limit } });
    const total = result.rows[0]?.total;
    const parsed = typeof total === "number" ? total : Number.parseInt(String(total), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** One execution under the project LangWatchQL rate limit, binding batch periods (ADR-261). */
  async pass({
    run,
    sql,
    window,
    pass,
  }: {
    run: EstimateRun;
    sql: string;
    window: { start: Instant; end: Instant };
    pass: LangWatchQLPass;
  }): Promise<LangWatchQLQueryResult> {
    await this.analytics.assertLangWatchQLWithinBounds({ projectId: run.projectId });
    return this.analytics.executeLangWatchQLPass({
      project: run.caller.project,
      protections: run.caller.protections,
      sql,
      parameters: windowParameters(window),
      timeWindow: { start: window.start.toString(), end: window.end.toString() },
      pass,
      isInstantEvalsEnabled: false,
    });
  }
}
