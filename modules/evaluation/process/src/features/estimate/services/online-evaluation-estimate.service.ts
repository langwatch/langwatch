/**
 * The cost strip of a draft online evaluation: matched traces, judge calls and cost a day. Every
 * read runs through Analytics as the viewer under the project's LangWatchQL rate limit, bounded
 * by its window and LIMIT; answers are cached by the normalised WHERE.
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
import { HandledError } from "@langwatch/handled-error";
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
  windowParameters,
} from "../rules/online-evaluation-estimate.rules.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

type Level = OnlineEvaluationEstimateInput["level"];
type Issue = Extract<OnlineEvaluationEstimate, { valid: false }>["issues"][number];

type OnlineEvaluationEstimateDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    "resolveRunCaller" | "executeLangWatchQLPass" | "assertLangWatchQLWithinBounds"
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
const sizedSchema = z.object({
  bytes: z.number().min(0),
  sizedFrom: z.enum(["sample", "default"]),
});
type Sized = z.infer<typeof sizedSchema>;
const DEFAULT_SIZE: Sized = { bytes: ESTIMATE_DEFAULT_TEXT_BYTES, sizedFrom: "default" };
/** How long a cache read or write may take before it counts as a miss. */
const CACHE_DEADLINE_MS = 250;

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
    const described = await this.deps.monitors.describeQuery({
      projectId,
      level,
      query,
      ...(level === "batch" ? { schedule: BATCH_DESCRIBE_SCHEDULE } : {}),
    });
    if (!described.valid) return { valid: false, issues: described.issues };
    const caller = await this.deps.analytics.resolveRunCaller({ userId: by.id, projectId });
    try {
      return await this.#estimatePlan({ input, plan: described.matchPlan, caller });
    } catch (error) {
      if (!isStatementRefusal(error)) throw error;
      return { valid: false, issues: refusalIssuesOf(error) };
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
          variables: plan.variables,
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
   * who may not read the content, no match, an app function or a failed read prices the default.
   */
  async #sizeOf({
    run,
    variables,
    window,
  }: {
    run: EstimateRun;
    variables: MonitorMatchPlan["variables"];
    window: { start: Instant; end: Instant };
  }): Promise<Sized> {
    const texts = variables.map((variable) => variable.text);
    const key = estimateCacheKey(["size", run.projectId, run.viewer, run.level, texts]);
    const cached = sizedSchema.safeParse(await this.#find(key));
    if (cached.success) return cached.data;
    try {
      // A page pass hydrates no app function, so a variable that calls one is not measured.
      const sized = variables.some((variable) => variable.appFunction !== null)
        ? DEFAULT_SIZE
        : await this.#measure({ run, variables: texts, window });
      await this.#save({ key, value: sized, ttlSeconds: ESTIMATE_SIZE_TTL_SECONDS });
      return sized;
    } catch (error) {
      if (isRateLimited(error)) throw error;
      logger.info(
        { projectId: run.projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read sampled matches for the online evaluation estimate; pricing the default size",
      );
      return DEFAULT_SIZE;
    }
  }

  /** The sampled matches' variables, read as a page so no eval function is judged or paid. */
  async #measure({
    run,
    variables,
    window,
  }: {
    run: EstimateRun;
    variables: readonly string[];
    window: { start: Instant; end: Instant };
  }): Promise<Sized> {
    const traceIds = await this.#sampleTraceIds({ run, window });
    if (traceIds.length === 0) return DEFAULT_SIZE;
    const result = await this.#pass({
      run,
      sql: sizingStatement({ conditions: run.conditions, variables }),
      window,
      pass: { kind: "page", traceIds },
    });
    const bytes = averageRowBytes(result.rows);
    return bytes > 0 ? { bytes, sizedFrom: "sample" } : DEFAULT_SIZE;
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

  /** One execution, counted against the project's LangWatchQL rate limit like a member's run. */
  async #pass({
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
    await this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: run.projectId });
    return this.deps.analytics.executeLangWatchQLPass({
      project: run.caller.project,
      protections: run.caller.protections,
      sql,
      parameters: windowParameters(window),
      pass,
      isInstantEvalsEnabled: false,
    });
  }

  /** A cache that cannot be read in time is a miss: the estimate counts again, not fails. */
  async #find(key: string): Promise<unknown> {
    try {
      return await withinDeadline(this.deps.cache.find({ key }));
    } catch (error) {
      logger.warn({ error }, "Could not read the online evaluation estimate cache; counting again");
      return null;
    }
  }

  async #save(input: { key: string; value: unknown; ttlSeconds: number }): Promise<void> {
    try {
      await withinDeadline(this.deps.cache.save(input));
    } catch (error) {
      logger.warn({ error }, "Could not write the online evaluation estimate cache");
    }
  }
}

/**
 * A batch draft is judged with a nominal schedule: the estimate counts over its own window, so
 * the schedule the editor will ask for does not change the count.
 */
const BATCH_DESCRIBE_SCHEDULE = { cron: "0 0 * * *", timezone: "UTC", windowDays: 1 };

/** The operation's answer, or a rejection once the deadline passes. */
function withinDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("estimate cache did not answer in time")),
      CACHE_DEADLINE_MS,
    );
  });
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

const EDITOR_UNAVAILABLE: Issue = {
  field: "query",
  code: "online_evaluations_editor_unavailable",
  message: "Cost estimates for online evaluations are not available on this project yet.",
};

/**
 * A refusal the statement or the caller's limit caused, not the platform: a LangWatchQL code or
 * a query limit (scan, memory) below 500.
 */
function isStatementRefusal(error: unknown): error is HandledError {
  return (
    HandledError.isHandled(error) &&
    (error.code.startsWith("lwql_") || error.code.startsWith("query_")) &&
    error.httpStatus < 500
  );
}

function isRateLimited(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "lwql_rate_limited";
}

/** A LangWatchQL refusal as issues on the query: each violation, or the refusal itself. */
function refusalIssuesOf(error: HandledError): Issue[] {
  const { violations } = error.meta;
  if (!Array.isArray(violations) || violations.length === 0) {
    return [{ field: "query", code: error.code, message: error.message }];
  }
  return violations.flatMap((violation: unknown) => {
    const { code: violationCode, message } = (violation ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    return typeof violationCode === "string" && typeof message === "string"
      ? [{ field: "query", code: violationCode, message }]
      : [];
  });
}
