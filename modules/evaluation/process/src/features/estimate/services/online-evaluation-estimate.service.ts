/**
 * The cost strip of a draft online evaluation: matched traces, judge calls and cost a day. Every
 * read runs through Analytics as the viewer under the project's LangWatchQL rate limit, bounded
 * by its window and LIMIT; answers are cached by the normalised WHERE.
 * @see dev/docs/adr/243-online-evaluation-cost-estimate.md
 */
import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import type {
  OnlineEvaluationEstimate,
  OnlineEvaluationEstimateInput,
  OnlineEvaluationReader,
} from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { z } from "zod";

import type { OnlineEvaluationEstimateCacheRepository } from "../../../repositories/online-evaluation-estimate-cache.repository.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationDraftPreconditionService } from "../../execution/services/evaluation-draft-precondition.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import {
  engineReadsContent,
  estimatedEngineOf,
  estimateCallsOf,
  UNPRICED_CALL,
} from "../rules/online-evaluation-estimate-pricing.rules.ts";
import {
  isRateLimited,
  isStatementRefusal,
  refusalIssuesOf,
} from "../rules/online-evaluation-estimate-refusal.rules.ts";
import {
  averageRowBytes,
  averageRowMedia,
  BATCH_DESCRIBE_SCHEDULE,
  conversationTurnsStatement,
  countedConditions,
  estimateCountLevelOf,
  estimateViewOf,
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
  meetingConditions,
  protectionsFingerprint,
  sampleStatement,
  sizingStatement,
  trafficStatement,
  turnsPerConversation,
  usuallyFilledOf,
} from "../rules/online-evaluation-estimate.rules.ts";
import { OnlineEvaluationEstimateCacheService } from "./online-evaluation-estimate-cache.service.ts";
import { OnlineEvaluationEstimateConditionsService } from "./online-evaluation-estimate-conditions.service.ts";
import { OnlineEvaluationEstimateLastPriceService } from "./online-evaluation-estimate-last-price.service.ts";
import {
  OnlineEvaluationEstimatePricingService,
  type OnlineEvaluationEstimatePricingDeps,
} from "./online-evaluation-estimate-pricing.service.ts";
import {
  type EstimateRun,
  OnlineEvaluationEstimateReadService,
} from "./online-evaluation-estimate-read.service.ts";

const logger = createLogger("langwatch:evaluation:online-estimate");

type Issue = Extract<OnlineEvaluationEstimate, { valid: false }>["issues"][number];

type OnlineEvaluationEstimateDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "executeLangWatchQLPass" | "assertLangWatchQLWithinBounds">;
  /** Who the counts run as: a member, or the key asking. */
  readers: Pick<OnlineEvaluationReaderService, "queryCallerOf">;
  monitors: Pick<MonitorApi, "describeQuery">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  /** Which matches the draft's kept conditions let through, as a live run decides it. */
  preconditions: Pick<EvaluationDraftPreconditionService, "pickInTime">;
  cache: OnlineEvaluationEstimateCacheRepository;
  now?: () => Instant;
}> &
  OnlineEvaluationEstimatePricingDeps;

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
  /** The images and audio clips a sampled trace holds, on average. */
  images: z.number().min(0),
  clips: z.number().min(0),
  sizedFrom: z.enum(["sample", "default"]),
  /** The variables most sampled rows hold a value of; null when that was not measured. */
  filled: z.array(z.string()).nullable(),
});
type Sized = z.infer<typeof sizedSchema>;
const DEFAULT_SIZE: Sized = {
  bytes: ESTIMATE_DEFAULT_TEXT_BYTES,
  images: 0,
  clips: 0,
  sizedFrom: "default",
  filled: null,
};

export class OnlineEvaluationEstimateService {
  static create(deps: OnlineEvaluationEstimateDeps): OnlineEvaluationEstimateService {
    return new OnlineEvaluationEstimateService(deps);
  }

  readonly #cache: OnlineEvaluationEstimateCacheService;
  readonly #conditions: OnlineEvaluationEstimateConditionsService;
  readonly #lastPrices: OnlineEvaluationEstimateLastPriceService;
  readonly #pricing: OnlineEvaluationEstimatePricingService;
  readonly #reads: OnlineEvaluationEstimateReadService;

  private constructor(private readonly deps: OnlineEvaluationEstimateDeps) {
    this.#cache = OnlineEvaluationEstimateCacheService.create({ cache: deps.cache });
    this.#lastPrices = OnlineEvaluationEstimateLastPriceService.create({ cache: this.#cache });
    this.#pricing = OnlineEvaluationEstimatePricingService.create(deps);
    this.#reads = OnlineEvaluationEstimateReadService.create({ analytics: deps.analytics });
    this.#conditions = OnlineEvaluationEstimateConditionsService.create({
      preconditions: deps.preconditions,
      cache: this.#cache,
      reads: this.#reads,
    });
  }

  /** The draft's daily figures, or the issues that keep it from being counted. */
  async estimate(
    input: OnlineEvaluationEstimateInput,
    by: OnlineEvaluationReader,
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
    const caller = await this.deps.readers.queryCallerOf({ projectId, by });
    try {
      const estimate = await this.#estimatePlan({ input, plan: described.matchPlan, caller });
      await this.#lastPrices.remember({ input, by, estimate });
      return estimate;
    } catch (error) {
      if (!isStatementRefusal(error)) throw error;
      return { valid: false, issues: refusalIssuesOf(error) };
    }
  }

  /** Whether LangWatch learns what a call of this engine costs, read without counting traces. */
  isCallCostKnown(
    input: Pick<OnlineEvaluationEstimateInput, "projectId" | "engine">,
  ): Promise<boolean> {
    return this.#pricing.isCallCostKnown(input);
  }

  /** What this asker was quoted for this exact draft in the last 5 minutes; counts nothing. */
  async findLastPrices(
    input: OnlineEvaluationEstimateInput,
    by: Readonly<{ askerId: string }>,
  ): Promise<{ costPerDayUsd: number; isAtLeast: boolean }[]> {
    return this.#lastPrices.find({ input, askerId: by.askerId });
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
      judgedLevel: input.level,
      view: estimateViewOf(input.query),
      conditions: countedConditions(plan.conditions),
      now: this.deps.now?.() ?? nowInstant(),
    };
    const traffic = await this.#traffic(run);
    const counted = await this.#matched({ run, tracesLastDay: traffic });
    const isCached = counted.cached;
    const { days } = counted.value;
    const matched = meetingConditions({
      matched: dailyOf({ count: counted.value.count, limit: ESTIMATE_MATCH_COUNT_LIMIT, days }),
      count: counted.value.count,
      ...(await this.#conditions.countMet({
        run,
        counted: counted.value,
        preconditions: input.preconditions,
      })),
    });
    const calls = estimateCallsOf({ engine: input.engine, matched, sample: input.sample });
    const window = {
      start: Temporal.Instant.from(counted.value.start),
      end: Temporal.Instant.from(counted.value.end),
    };
    const isSized = engineReadsContent(input.engine);
    const hasCondition = input.engine.prompt?.includes("{%") ?? false;
    const sized = isSized
      ? await this.#sizeOf({ run, variables: plan.variables, window, hasCondition })
      : null;
    const turns =
      isSized && run.level === "conversation"
        ? await this.#turnsPerConversation({ run, window, counted: counted.value })
        : 1;
    const names = plan.variables.map((variable) => variable.name);
    const given = names.length === 0 ? undefined : (sized?.filled ?? names);
    const price =
      turns === null
        ? UNPRICED_CALL
        : await this.#pricing.priceCall({
            input: { ...input, engine: estimatedEngineOf({ engine: input.engine, given }) },
            textBytes:
              Math.round((sized?.bytes ?? ESTIMATE_DEFAULT_TEXT_BYTES) * turns) +
              (input.engine.examplesBytes ?? 0),
            media: { images: (sized?.images ?? 0) * turns, clips: (sized?.clips ?? 0) * turns },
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
        ...(price.detail ? { detail: price.detail } : {}),
        tokensPerCall: price.tokensPerCall,
        sizedFrom: sized === null ? null : sized.sizedFrom,
      },
      countedAt: counted.value.countedAt,
      isCached,
    };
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
      const turns = await this.#reads.count({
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
        { projectId: run.projectId, error },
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
    const count = await this.#reads.count({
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
    const count = await this.#reads.count({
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
    hasCondition,
  }: {
    run: EstimateRun;
    variables: MonitorMatchPlan["variables"];
    window: { start: Instant; end: Instant };
    /** Whether the judge's prompt holds a condition, which reads what the variables hold. */
    hasCondition: boolean;
  }): Promise<Sized> {
    const texts = variables.map((variable) => variable.text);
    // A prompt's condition is priced on what the filter's own traces hold; a size is reused.
    const sampled = hasCondition ? [run.conditions, run.view] : [];
    const key = estimateCacheKey(["size", run.projectId, run.viewer, run.level, sampled, texts]);
    const cached = sizedSchema.safeParse(await this.#cache.find(key));
    if (cached.success) return cached.data;
    try {
      // A page pass hydrates no app function, so a variable that calls one is not measured.
      const sized = variables.some((variable) => variable.appFunction !== null)
        ? DEFAULT_SIZE
        : await this.#measure({ run, variables, window });
      await this.#cache.save({ key, value: sized, ttlSeconds: ESTIMATE_SIZE_TTL_SECONDS });
      return sized;
    } catch (error) {
      if (isRateLimited(error)) throw error;
      logger.info(
        { projectId: run.projectId, error },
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
    variables: MonitorMatchPlan["variables"];
    window: { start: Instant; end: Instant };
  }): Promise<Sized> {
    const texts = variables.map((variable) => variable.text);
    const traceIds = await this.#reads.firstTraceIds({
      run,
      sql: sampleStatement({ conditions: run.conditions, view: run.view }),
      window,
      limit: ESTIMATE_SAMPLE_ROWS,
    });
    if (traceIds.length === 0) return DEFAULT_SIZE;
    const result = await this.#reads.pass({
      run,
      sql: sizingStatement({ conditions: run.conditions, variables: texts, view: run.view }),
      window,
      pass: { kind: "page", traceIds },
    });
    const bytes = averageRowBytes(result.rows);
    const media = averageRowMedia(result.rows);
    const isEmpty = bytes === 0 && media.images === 0 && media.clips === 0;
    if (isEmpty) return DEFAULT_SIZE;
    // Over conversations the sample holds each turn's text, not the variables.
    const filled =
      run.view === "conversations"
        ? null
        : usuallyFilledOf({ rows: result.rows, names: variables.map(({ name }) => name) });
    return { bytes, ...media, sizedFrom: "sample", filled };
  }
}

const EDITOR_UNAVAILABLE: Issue = {
  field: "query",
  code: "online_evaluations_editor_unavailable",
  message: "Cost estimates for online evaluations are not available on this project yet.",
};
