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
  OnlineEvaluationEstimateReader,
} from "@langwatch/evaluation-contract";
import {
  customRateAttributesOf,
  type ModelCostRate,
  type ModelProviderApi,
  modelCostRatesOf,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { z } from "zod";

import type { OnlineEvaluationEstimateCacheRepository } from "../../../repositories/online-evaluation-estimate-cache.repository.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import {
  engineReadsContent,
  estimateCallsOf,
  priceEstimateCall,
  UNPRICED_CALL,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";
import {
  isRateLimited,
  isStatementRefusal,
  refusalIssuesOf,
} from "../rules/online-evaluation-estimate-refusal.rules.ts";
import {
  averageRowBytes,
  BATCH_DESCRIBE_SCHEDULE,
  conversationTurnsStatement,
  countedConditions,
  estimateCountLevelOf,
  estimateViewOf,
  type EstimateView,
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
  sampleStatement,
  sizingStatement,
  trafficStatement,
  turnsPerConversation,
  windowParameters,
} from "../rules/online-evaluation-estimate.rules.ts";
import { OnlineEvaluationEstimateCacheService } from "./online-evaluation-estimate-cache.service.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

type Level = OnlineEvaluationEstimateInput["level"];
type Issue = Extract<OnlineEvaluationEstimate, { valid: false }>["issues"][number];

type OnlineEvaluationEstimateDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    | "resolveRunCaller"
    | "resolveApiKeyRunCaller"
    | "resolveApiKeyProtections"
    | "executeLangWatchQLPass"
    | "assertLangWatchQLWithinBounds"
  >;
  monitors: Pick<MonitorApi, "describeQuery">;
  modelProviders: Pick<ModelProviderApi, "estimateCost" | "listCosts" | "isManagedProvider">;
  projects: Pick<ProjectApi, "findOrganizationId">;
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
  view: EstimateView;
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
const turnsSchema = z.object({ perConversation: z.number().min(1).nullable() });

const sizedSchema = z.object({
  bytes: z.number().min(0),
  sizedFrom: z.enum(["sample", "default"]),
});
type Sized = z.infer<typeof sizedSchema>;
const DEFAULT_SIZE: Sized = { bytes: ESTIMATE_DEFAULT_TEXT_BYTES, sizedFrom: "default" };

export class OnlineEvaluationEstimateService {
  static create(deps: OnlineEvaluationEstimateDeps): OnlineEvaluationEstimateService {
    return new OnlineEvaluationEstimateService(deps);
  }

  readonly #cache: OnlineEvaluationEstimateCacheService;

  private constructor(private readonly deps: OnlineEvaluationEstimateDeps) {
    this.#cache = OnlineEvaluationEstimateCacheService.create({ cache: deps.cache });
  }

  /** The draft's daily figures, or the issues that keep it from being counted. */
  async estimate(
    input: OnlineEvaluationEstimateInput,
    by: OnlineEvaluationEstimateReader,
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
    const caller = await this.#callerOf({ projectId, by });
    try {
      return await this.#estimatePlan({ input, plan: described.matchPlan, caller });
    } catch (error) {
      if (!isStatementRefusal(error)) throw error;
      return { valid: false, issues: refusalIssuesOf(error) };
    }
  }

  /** The project and what the asker may read of it: a member's grants, or the credential's. */
  async #callerOf({
    projectId,
    by,
  }: {
    projectId: string;
    by: OnlineEvaluationEstimateReader;
  }): Promise<LangWatchQLRunCaller> {
    const { analytics } = this.deps;
    if ("id" in by) return analytics.resolveRunCaller({ userId: by.id, projectId });
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId }),
      analytics.resolveApiKeyProtections({ projectId, credential: by.credential }),
    ]);
    return { project, protections };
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
      level: estimateCountLevelOf(input),
      view: estimateViewOf(input.query),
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
    const calls = estimateCallsOf({ engine: input.engine, matched, sample: input.sample });
    const window = {
      start: Temporal.Instant.from(counted.value.start),
      end: Temporal.Instant.from(counted.value.end),
    };
    const isSized = engineReadsContent(input.engine);
    const sized = isSized ? await this.#sizeOf({ run, variables: plan.variables, window }) : null;
    const turns =
      isSized && run.level === "conversation"
        ? await this.#turnsPerConversation({ run, window, counted: counted.value })
        : 1;
    const rates =
      input.engine.kind === "llm_judge" && input.engine.model !== undefined
        ? await this.#projectRates({ projectId: run.projectId, model: input.engine.model })
        : [];
    const price =
      turns === null
        ? UNPRICED_CALL
        : priceEstimateCall({
            engine: input.engine,
            textBytes: Math.round((sized?.bytes ?? ESTIMATE_DEFAULT_TEXT_BYTES) * turns),
            priceModelCall: (call) =>
              rates === null ? null : this.#priceModelCall({ ...call, rates }),
          });
    return {
      valid: true,
      window: { days, start: counted.value.start, end: counted.value.end },
      traces: dailyOf({ count: traffic, limit: ESTIMATE_DAILY_TRACE_LIMIT, days: 1 }),
      matched,
      matchedUnit: run.level === "conversation" ? "conversation" : "trace",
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

  /** One call at the project's cost rule for the model, else the catalogue's (0: unknown). */
  #priceModelCall({
    model,
    promptTokens,
    completionTokens,
    rates,
  }: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    rates: readonly ModelCostRate[];
  }): number | null {
    const attrs = customRateAttributesOf({ model, rates });
    const providers = this.deps.modelProviders;
    const cost = providers.estimateCost({ attrs, model, promptTokens, completionTokens });
    // A rule pricing the call below 0 is ignored, as the call ignores it: spend never drops.
    if (cost < 0) return this.#priceModelCall({ model, promptTokens, completionTokens, rates: [] });
    return Object.keys(attrs).length > 0 || cost > 0 ? cost : null;
  }

  /**
   * The project's cost rules, or null when they cannot be read: a rule may name the model, so
   * the catalogue price could be wrong and the call is left unpriced, as the judge leaves it.
   */
  async #projectRates({
    projectId,
    model,
  }: {
    projectId: string;
    model: string;
  }): Promise<ModelCostRate[] | null> {
    try {
      const rates = modelCostRatesOf(await this.deps.modelProviders.listCosts({ projectId }));
      if (rates.length === 0) return rates;
      return (await this.#runsOnManagedProvider({ projectId, model })) ? [] : rates;
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read the project's cost rules for the online evaluation estimate; unpriced",
      );
      return null;
    }
  }

  /** A provider LangWatch supplies charges the catalogue price, so the call skips project rules. */
  async #runsOnManagedProvider({
    projectId,
    model,
  }: {
    projectId: string;
    model: string;
  }): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    const provider = model.split("/")[0] ?? "";
    return this.deps.modelProviders.isManagedProvider({ organizationId, provider });
  }

  /**
   * The traces a matched conversation holds, for a conversation-level call that reads them all.
   * Best effort like the size: a failed read counts one trace a conversation; null when the
   * count saturated and no average is known.
   */
  async #turnsPerConversation({
    run,
    window,
    counted,
  }: {
    run: EstimateRun;
    window: { start: Instant; end: Instant };
    counted: Counted;
  }): Promise<number | null> {
    if (counted.count === 0) return 1;
    const key = estimateCacheKey([
      "turns",
      run.projectId,
      run.viewer,
      counted.days,
      run.conditions,
    ]);
    const cached = turnsSchema.safeParse(await this.#cache.find(key));
    if (cached.success) return cached.data.perConversation;
    try {
      const turns = await this.#count({
        run,
        sql: conversationTurnsStatement({ conditions: run.conditions, view: run.view }),
        window,
        limit: ESTIMATE_MATCH_COUNT_LIMIT + 1,
      });
      const average = turnsPerConversation({
        turns,
        conversations: Math.min(counted.count, ESTIMATE_MATCH_COUNT_LIMIT),
      });
      const perConversation = average.kind === "saturated" ? null : average.perConversation;
      await this.#cache.save({
        key,
        value: { perConversation },
        ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS,
      });
      return perConversation;
    } catch (error) {
      if (isRateLimited(error)) throw error;
      logger.info(
        { projectId: run.projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not count the turns of the matched conversations; sizing one trace a call",
      );
      return 1;
    }
  }

  /** Traces the project sent in the last day, counted at most one past the window limit. */
  async #traffic(run: EstimateRun): Promise<number> {
    const key = estimateCacheKey(["traffic", run.projectId, run.viewer]);
    const cached = trafficSchema.safeParse(await this.#cache.find(key));
    if (cached.success) return cached.data.count;
    const count = await this.#count({
      run,
      sql: trafficStatement(),
      window: lastDayWindow(run.now),
      limit: ESTIMATE_DAILY_TRACE_LIMIT + 1,
    });
    await this.#cache.save({ key, value: { count }, ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS });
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
      `${run.level}:${run.view}`,
      window.days,
      run.conditions,
    ]);
    const cached = countedSchema.safeParse(await this.#cache.find(key));
    if (cached.success) return { value: cached.data, cached: true };
    const count = await this.#count({
      run,
      sql: matchStatement({ conditions: run.conditions, level: run.level, view: run.view }),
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
    await this.#cache.save({ key, value, ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS });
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
    const cached = sizedSchema.safeParse(await this.#cache.find(key));
    if (cached.success) return cached.data;
    try {
      // A page pass hydrates no app function, so a variable that calls one is not measured.
      const sized = variables.some((variable) => variable.appFunction !== null)
        ? DEFAULT_SIZE
        : await this.#measure({ run, variables: texts, window });
      await this.#cache.save({ key, value: sized, ttlSeconds: ESTIMATE_SIZE_TTL_SECONDS });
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
      sql: sizingStatement({ conditions: run.conditions, variables, view: run.view }),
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
      sql: sampleStatement({ conditions: run.conditions, view: run.view }),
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
    const parsed = typeof total === "number" ? total : Number.parseInt(String(total), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** One execution under the project LangWatchQL rate limit, binding batch periods (ADR-261). */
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
      timeWindow: { start: window.start.toString(), end: window.end.toString() },
      pass,
      isInstantEvalsEnabled: false,
    });
  }
}

const EDITOR_UNAVAILABLE: Issue = {
  field: "query",
  code: "online_evaluations_editor_unavailable",
  message: "Cost estimates for online evaluations are not available on this project yet.",
};
