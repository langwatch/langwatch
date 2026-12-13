/**
 * The cost strip of a draft online evaluation: matched traces, judge calls and cost a day. The
 * monitor module judges the draft and derives its plan; every count runs through Analytics as
 * the viewer, bounded by its window and its LIMIT; answers are cached by the normalised WHERE.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type {
  AnalyticsApi,
  LangWatchQLPass,
  LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import type {
  OnlineEvaluationEstimate,
  OnlineEvaluationEstimateInput,
} from "@langwatch/evaluation-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { z } from "zod";

import type { OnlineEvaluationEstimateCacheRepository } from "../../../repositories/online-evaluation-estimate-cache.repository.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import {
  engineReadsContent,
  priceEstimateCall,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";
import {
  averageRowBytes,
  countedConditions,
  dailyOf,
  ESTIMATE_COUNT_TTL_SECONDS,
  ESTIMATE_DAILY_TRACE_LIMIT,
  ESTIMATE_DEFAULT_TEXT_BYTES,
  ESTIMATE_MATCH_COUNT_LIMIT,
  ESTIMATE_SAMPLE_ROWS,
  ESTIMATE_SIZE_TTL_SECONDS,
  estimateCacheKey,
  estimateWindow,
  lastDayWindow,
  matchStatement,
  protectionsFingerprint,
  sizingStatement,
  trafficStatement,
  traceIdsParameters,
  windowParameters,
} from "../rules/online-evaluation-estimate.rules.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

type Level = OnlineEvaluationEstimateInput["level"];
type Issue = Extract<OnlineEvaluationEstimate, { valid: false }>["issues"][number];

type OnlineEvaluationEstimateDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    "resolveRunCaller" | "executeLangWatchQLPass" | "executeLangWatchQL"
  >;
  monitors: Pick<MonitorApi, "describeQuery">;
  modelProviders: Pick<ModelProviderApi, "estimateCost">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  cache: OnlineEvaluationEstimateCacheRepository;
  now?: () => Instant;
}>;

/** One estimate's view of the work: who reads, the WHERE it counts, and when. */
type EstimateRun = Readonly<{
  caller: LangWatchQLRunCaller;
  viewer: string;
  projectId: string;
  level: Level;
  conditions: readonly string[];
  now: Instant;
}>;

const countedSchema = z.object({
  count: z.number().min(0),
  countedAt: z.string(),
  start: z.string(),
  end: z.string(),
  days: z.union([z.literal(1), z.literal(7)]),
});
type Counted = z.infer<typeof countedSchema>;
const trafficSchema = z.object({ count: z.number().min(0) });
const sizedSchema = z.object({ bytes: z.number().min(0) });

export class OnlineEvaluationEstimateService {
  static create(deps: OnlineEvaluationEstimateDeps): OnlineEvaluationEstimateService {
    return new OnlineEvaluationEstimateService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationEstimateDeps) {}

  /** The draft's daily figures, or the issues that keep it from being counted. */
  async estimate(
    input: OnlineEvaluationEstimateInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationEstimate> {
    const { projectId, level, query } = input;
    if (!(await this.deps.editorFlag.isOn(projectId))) {
      return { valid: false, issues: [EDITOR_UNAVAILABLE] };
    }
    const described = await this.deps.monitors.describeQuery({ projectId, level, query });
    if (!described.valid) return { valid: false, issues: described.issues };
    const caller = await this.deps.analytics.resolveRunCaller({ userId: by.id, projectId });
    try {
      return await this.#estimatePlan({ input, plan: described.matchPlan, caller });
    } catch (error) {
      const issues = refusalIssuesOf(error);
      if (issues.length > 0) return { valid: false, issues };
      throw error;
    }
  }

  async #estimatePlan({
    input,
    plan,
    caller,
  }: {
    input: OnlineEvaluationEstimateInput;
    plan: MonitorMatchPlan;
    caller: LangWatchQLRunCaller;
  }): Promise<OnlineEvaluationEstimate> {
    const run: EstimateRun = {
      caller,
      viewer: protectionsFingerprint(caller.protections),
      projectId: input.projectId,
      level: input.level,
      conditions: countedConditions(plan.conditions),
      now: this.deps.now?.() ?? nowInstant(),
    };
    const traffic = await this.#traffic(run);
    const counted = await this.#matched({ run, tracesLastDay: traffic });
    const isCached = counted.cached;
    const { days } = counted.value;
    const matched = dailyOf({
      count: counted.value.count,
      limit: ESTIMATE_MATCH_COUNT_LIMIT,
      days,
    });
    const calls = { perDay: matched.perDay * (input.sample ?? 1), isAtLeast: matched.isAtLeast };
    const sized = engineReadsContent(input.engine)
      ? await this.#sizeOf({
          run,
          variables: plan.variables.map((variable) => variable.text),
          window: {
            start: Temporal.Instant.from(counted.value.start),
            end: Temporal.Instant.from(counted.value.end),
          },
        })
      : null;
    const price = priceEstimateCall({
      engine: input.engine,
      textBytes: sized?.bytes ?? ESTIMATE_DEFAULT_TEXT_BYTES,
      priceModelCall: ({ model, promptTokens, completionTokens }) =>
        this.deps.modelProviders.estimateCost({ attrs: {}, model, promptTokens, completionTokens }),
    });
    return {
      valid: true,
      window: { days, start: counted.value.start, end: counted.value.end },
      traces: dailyOf({ count: traffic, limit: ESTIMATE_DAILY_TRACE_LIMIT, days: 1 }),
      matched,
      calls,
      costPerCallUsd: price.costPerCallUsd,
      costPerDayUsd: price.costPerCallUsd === null ? null : price.costPerCallUsd * calls.perDay,
      pricing: {
        basis: price.basis,
        tokensPerCall: price.tokensPerCall,
        sizedFrom: sized === null ? null : sized.sizedFrom,
      },
      countedAt: counted.value.countedAt,
      isCached,
    };
  }

  /** Traces the project sent in the last day, counted at most one past the window limit. */
  async #traffic(run: EstimateRun): Promise<number> {
    const key = estimateCacheKey(["traffic", run.projectId, run.viewer]);
    const cached = trafficSchema.safeParse(await this.#find(key));
    if (cached.success) return cached.data.count;
    const count = await this.#count({
      run,
      sql: trafficStatement(),
      window: lastDayWindow(run.now),
      limit: ESTIMATE_DAILY_TRACE_LIMIT + 1,
    });
    await this.#save({ key, value: { count }, ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS });
    return count;
  }

  /** The draft's matches over the window the traffic picks, from the cache when it holds them. */
  async #matched({
    run,
    tracesLastDay,
  }: {
    run: EstimateRun;
    tracesLastDay: number;
  }): Promise<{ value: Counted; cached: boolean }> {
    const window = estimateWindow({ tracesLastDay, now: run.now });
    const key = estimateCacheKey([
      "count",
      run.projectId,
      run.viewer,
      run.level,
      window.days,
      run.conditions,
    ]);
    const cached = countedSchema.safeParse(await this.#find(key));
    if (cached.success) return { value: cached.data, cached: true };
    const count = await this.#count({
      run,
      sql: matchStatement({ conditions: run.conditions, level: run.level }),
      window,
      limit: ESTIMATE_MATCH_COUNT_LIMIT + 1,
    });
    const value: Counted = {
      count,
      countedAt: run.now.toString(),
      start: window.start.toString(),
      end: window.end.toString(),
      days: window.days,
    };
    await this.#save({ key, value, ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS });
    return { value, cached: false };
  }

  /**
   * The bytes one call's variables carry, averaged over sampled matches. Best effort: a viewer
   * who may not read the content, no match, or a failed read prices at the default size.
   */
  async #sizeOf({
    run,
    variables,
    window,
  }: {
    run: EstimateRun;
    variables: readonly string[];
    window: { start: Instant; end: Instant };
  }): Promise<{ bytes: number; sizedFrom: "sample" | "default" }> {
    const key = estimateCacheKey(["size", run.projectId, run.viewer, run.level, variables]);
    const cached = sizedSchema.safeParse(await this.#find(key));
    if (cached.success) return { bytes: cached.data.bytes, sizedFrom: "sample" };
    try {
      const traceIds = await this.#sampleTraceIds({ run, window });
      if (traceIds.length === 0)
        return { bytes: ESTIMATE_DEFAULT_TEXT_BYTES, sizedFrom: "default" };
      const result = await this.deps.analytics.executeLangWatchQL({
        project: run.caller.project,
        protections: run.caller.protections,
        sql: sizingStatement({ conditions: run.conditions, variables }),
        parameters: { ...windowParameters(window), ...traceIdsParameters(traceIds) },
      });
      if (result.rows.length === 0) {
        return { bytes: ESTIMATE_DEFAULT_TEXT_BYTES, sizedFrom: "default" };
      }
      const bytes = averageRowBytes(result.rows);
      await this.#save({ key, value: { bytes }, ttlSeconds: ESTIMATE_SIZE_TTL_SECONDS });
      return { bytes, sizedFrom: "sample" };
    } catch (error) {
      logger.info(
        { projectId: run.projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read sampled matches for the online evaluation estimate; pricing the default size",
      );
      return { bytes: ESTIMATE_DEFAULT_TEXT_BYTES, sizedFrom: "default" };
    }
  }

  /** The first trace ids of the draft's matches; ids are random, so the first are a fair sample. */
  async #sampleTraceIds({
    run,
    window,
  }: {
    run: EstimateRun;
    window: { start: Instant; end: Instant };
  }): Promise<string[]> {
    const result = await this.#pass({
      run,
      sql: matchStatement({ conditions: run.conditions, level: "trace" }),
      window,
      pass: { kind: "keys", keyColumns: [], limit: ESTIMATE_SAMPLE_ROWS },
    });
    return result.rows.flatMap((row) => (typeof row.TraceId === "string" ? [row.TraceId] : []));
  }

  async #count(input: {
    run: EstimateRun;
    sql: string;
    window: { start: Instant; end: Instant };
    limit: number;
  }): Promise<number> {
    const result = await this.#pass({ ...input, pass: { kind: "count", limit: input.limit } });
    const total = result.rows[0]?.total;
    // ClickHouse renders a UInt64 as a decimal string in JSON.
    const parsed = typeof total === "number" ? total : Number.parseInt(String(total), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  #pass({
    run,
    sql,
    window,
    pass,
  }: {
    run: EstimateRun;
    sql: string;
    window: { start: Instant; end: Instant };
    pass: LangWatchQLPass;
  }) {
    return this.deps.analytics.executeLangWatchQLPass({
      project: run.caller.project,
      protections: run.caller.protections,
      sql,
      parameters: windowParameters(window),
      pass,
      isInstantEvalsEnabled: false,
    });
  }

  /** A cache that cannot be read is a miss: the estimate counts again rather than failing. */
  async #find(key: string): Promise<unknown> {
    try {
      return await this.deps.cache.find({ key });
    } catch (error) {
      logger.warn({ error }, "Could not read the online evaluation estimate cache; counting again");
      return null;
    }
  }

  async #save(input: { key: string; value: unknown; ttlSeconds: number }): Promise<void> {
    try {
      await this.deps.cache.save(input);
    } catch (error) {
      logger.warn({ error }, "Could not write the online evaluation estimate cache");
    }
  }
}

const EDITOR_UNAVAILABLE: Issue = {
  field: "query",
  code: "online_evaluations_editor_unavailable",
  message: "Cost estimates for online evaluations are not available on this project yet.",
};

/** A count LangWatchQL refused for this viewer, as issues on the query; empty for anything else. */
function refusalIssuesOf(error: unknown): Issue[] {
  if (typeof error !== "object" || error === null) return [];
  const { code, meta } = error as { code?: unknown; meta?: { violations?: unknown } };
  if (code !== "lwql_not_permitted" || !Array.isArray(meta?.violations)) return [];
  return meta.violations.flatMap((violation: unknown) => {
    const { code: violationCode, message } = (violation ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    return typeof violationCode === "string" && typeof message === "string"
      ? [{ field: "query", code: violationCode, message }]
      : [];
  });
}
