/**
 * Judging one page of a run: what it reads, what it judges, and where it says
 * the next page starts. The only step that spends money, and the only one a
 * cancel or an expiring lease may stop part way.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  InstantEvalDecisionModelKeyInvalidError,
  InstantEvalDecisionModelNotFoundError,
} from "@langwatch/instant-eval-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, Temporal } from "@langwatch/time";

import type { InstantEvalJudgeChannel } from "../channels/instant-eval-judging.channel.ts";
import { INSTANT_EVAL_STALL_THRESHOLD_MS } from "../eventing/instant-eval-processing-data.process.ts";
import type {
  InstantEvalPageOutcome,
  InstantEvalRunExecutor,
} from "../eventing/instant-eval-processing.intent.ts";
import type { InstantEvalCancellationRepository } from "../repositories/instant-eval-cancellation.repository.ts";
import type { InstantEvalJudgmentsRepository } from "../repositories/instant-eval-judgments.repository.ts";
import type { InstantEvalPageAttemptsRepository } from "../repositories/instant-eval-page-attempts.repository.ts";
import {
  emptyInstantEvalJudgeUsage,
  instantEvalOwnModelRefusal,
} from "../rules/instant-eval-judge-page.rules.ts";
import type { InstantEvalPageCounters } from "../rules/instant-eval-judgments.rules.ts";
import {
  cutPageAtStop,
  EMPTY_INSTANT_EVAL_PAGE,
  pageDeadlineMs,
  pageOutcomeFor,
  pageStopFor,
  pageStopReason,
  type InstantEvalPageStop,
} from "../rules/instant-eval-page-stop.rules.ts";
import {
  instantEvalOwnedRows,
  type InstantEvalKeyPage,
} from "../rules/instant-eval-row-keys.rules.ts";
import { instantEvalHydrationPlan } from "../rules/instant-eval-run-sizing.rules.ts";
import { isInstantEvalRunStalled } from "../rules/instant-eval-run-stall.rules.ts";
import type { EvalResultsRecallService } from "./eval-results-recall.service.ts";
import { InstantEvalCancellationWatchService } from "./instant-eval-cancellation-watch.service.ts";
import type { InstantEvalTextSource } from "./instant-eval-estimate.service.ts";
import type { InstantEvalFreeBudgetService } from "./instant-eval-free-budget.service.ts";
import type { InstantEvalGatewayBudgetService } from "./instant-eval-gateway-budget.service.ts";
import { InstantEvalJudgePageRoutingService } from "./instant-eval-judge-page-routing.service.ts";
import {
  INSTANT_EVAL_JUDGE_CONCURRENCY,
  InstantEvalJudgeRowsService,
  type InstantEvalRowsJudgement,
} from "./instant-eval-judge-rows.service.ts";
import type { InstantEvalJudgedSpendService } from "./instant-eval-judged-spend.service.ts";
import { InstantEvalPageWriteService } from "./instant-eval-page-write.service.ts";
import type { InstantEvalQueryCostCeilingService } from "./instant-eval-query-cost-ceiling.service.ts";
import {
  InstantEvalReadAheadService,
  type InstantEvalReadPage,
} from "./instant-eval-read-ahead.service.ts";
import type { InstantEvalRowSourceService } from "./instant-eval-row-source.service.ts";
import type {
  InstantEvalLoadedRun,
  InstantEvalRunContextService,
} from "./instant-eval-run-context.service.ts";

const logger = createLogger("langwatch:instant-eval:judge-page");

type InstantEvalJudgePageInput = Parameters<InstantEvalRunExecutor["judgePage"]>[0];

/** Whether a project judges on its own decision model rather than LangWatch's. */
type InstantEvalOwnDecisionModels = {
  isOwnDecisionModel(input: { projectId: string }): Promise<boolean>;
  /** Own and resolved, so a "not found" came from its provider, not from a missing setting. */
  isReachableOwnDecisionModel(input: { projectId: string }): Promise<boolean>;
};

type InstantEvalJudgePageDeps = {
  context: InstantEvalRunContextService;
  rowSource: Pick<InstantEvalRowSourceService, "keys">;
  textSource: InstantEvalTextSource;
  judge: InstantEvalJudgeChannel;
  judgments: Pick<InstantEvalJudgmentsRepository, "insert">;
  cancellation: InstantEvalCancellationRepository;
  /** What failed attempts used up of the run's ceiling, which the next attempt reads. */
  pageAttempts: InstantEvalPageAttemptsRepository;
  budget: Pick<InstantEvalFreeBudgetService, "assertWithinBudget">;
  gatewayBudget: Pick<InstantEvalGatewayBudgetService, "assertWithinGatewayBudget">;
  /** The next page of each run, read while the current one judges. */
  readAhead?: InstantEvalReadAheadService;
  /** Only an own model's refused key fails a run; LangWatch's is not the customer's to fix. */
  ownModels: InstantEvalOwnDecisionModels;
  /** The leaf's routed read, asked again before a routed page sends its route. */
  routing: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  /** Bills what a page spent that its run never counts. */
  spend: Pick<InstantEvalJudgedSpendService, "recordBeside">;
  concurrency?: number;
  /** Recalls a page's texts before judging and keeps what it judged (ADR-189). */
  results?: Pick<EvalResultsRecallService, "recall" | "write">;
  now?: () => number;
};

export class InstantEvalJudgePageService {
  private readonly context: InstantEvalRunContextService;
  private readonly rowSource: Pick<InstantEvalRowSourceService, "keys">;
  private readonly textSource: InstantEvalTextSource;
  private readonly pageWrites: InstantEvalPageWriteService;
  private readonly cancellation: InstantEvalCancellationRepository;
  private readonly cancellationWatch: InstantEvalCancellationWatchService;
  private readonly budget: Pick<InstantEvalFreeBudgetService, "assertWithinBudget">;
  private readonly gatewayBudget: InstantEvalJudgePageDeps["gatewayBudget"];
  private readonly readAhead: InstantEvalReadAheadService;
  private readonly judgeRows: InstantEvalJudgeRowsService;
  private readonly ownModels: InstantEvalOwnDecisionModels;
  private readonly pageRouting: InstantEvalJudgePageRoutingService;
  private readonly spend: InstantEvalJudgePageDeps["spend"];
  private readonly now: () => number;

  private constructor(
    options: Required<Omit<InstantEvalJudgePageDeps, "results">> & {
      results: InstantEvalJudgePageDeps["results"] | undefined;
    },
  ) {
    this.context = options.context;
    this.rowSource = options.rowSource;
    this.textSource = options.textSource;
    this.cancellation = options.cancellation;
    this.cancellationWatch = InstantEvalCancellationWatchService.create({
      cancellation: options.cancellation,
    });
    this.budget = options.budget;
    this.gatewayBudget = options.gatewayBudget;
    this.readAhead = options.readAhead;
    this.ownModels = options.ownModels;
    this.pageRouting = InstantEvalJudgePageRoutingService.create({
      judge: options.judge,
      ownModels: options.ownModels,
      routing: options.routing,
      attempts: options.pageAttempts,
      spend: options.spend,
    });
    this.judgeRows = InstantEvalJudgeRowsService.create({
      judge: options.judge,
      concurrency: options.concurrency,
      ...(options.results ? { results: options.results } : {}),
    });
    this.spend = options.spend;
    this.now = options.now;
    this.pageWrites = InstantEvalPageWriteService.create({
      judgments: options.judgments,
      now: options.now,
    });
  }

  static create({
    context,
    rowSource,
    textSource,
    judge,
    judgments,
    cancellation,
    pageAttempts,
    budget,
    gatewayBudget,
    readAhead = InstantEvalReadAheadService.create(),
    ownModels,
    routing,
    spend,
    concurrency = INSTANT_EVAL_JUDGE_CONCURRENCY,
    results,
    now = () => nowInstant().epochMilliseconds,
  }: InstantEvalJudgePageDeps): InstantEvalJudgePageService {
    return new InstantEvalJudgePageService({
      context,
      rowSource,
      textSource,
      judge,
      judgments,
      cancellation,
      pageAttempts,
      budget,
      gatewayBudget,
      readAhead,
      ownModels,
      routing,
      spend,
      concurrency,
      results,
      now,
    });
  }

  /** One page: its keys, its verdicts, and what it added to the run. */
  async judgePage(input: InstantEvalJudgePageInput): Promise<InstantEvalPageOutcome> {
    try {
      return await this.#judgePageOrThrow(input);
    } catch (error) {
      // What was read ahead belongs to a loop that just broke; the retry
      // starts from the recorded cursor and reads for itself.
      this.readAhead.discard({ runId: input.runId });
      throw error;
    }
  }

  /** Drops what a run read ahead, once the run is finishing. */
  discardReadAhead({ runId }: { runId: string }): void {
    this.readAhead.discard({ runId });
  }

  async #judgePageOrThrow(input: InstantEvalJudgePageInput): Promise<InstantEvalPageOutcome> {
    const { projectId, runId, page } = input;
    // Before anything is read: a lease with no room left is a page not started
    // at all, and the throw is retried under a fresh one.
    this.#leaseMsLeft(input);
    const loaded = await this.context.load({ projectId, runId });

    const stopped = await this.#stoppedBeforeStart({ loaded, runId });
    if (stopped) return stopped;

    // Thrown rather than answered empty: a run stopped by the budget did not finish its
    // selection, and recording it as complete would report a partial answer as the whole one.
    const inFlightUsd = this.pageRouting.inFlightUsd({ row: loaded.row, routed: input.routed });
    await this.budget.assertWithinBudget({ projectId, reservationId: runId, inFlightUsd });
    await this.gatewayBudget.assertWithinGatewayBudget({ projectId, inFlightUsd });

    const startedPage = this.now();
    const { keyPage, rows, isReadAhead } = await this.#takePageAndReadAhead({ loaded, input });
    if (keyPage.keys.length === 0) return EMPTY_INSTANT_EVAL_PAGE;

    const judging = await this.#judgeKeys({ loaded, rows, input });
    const { judged, stop } = judging;
    try {
      const { counters, cut } = await this.#keepJudged({ loaded, input, keyPage, ...judging });
      // A run slower than its judging is explained per page, not by the total.
      logger.debug(
        {
          projectId,
          runId,
          page,
          rows: counters.rows,
          inputTokens: judged.usage.inputTokens,
          isReadAhead,
          limiterWaitMs: judged.usage.limiterWaitMs,
          pageMs: this.now() - startedPage,
        },
        "Instant Eval page profile",
      );
      const outcome = pageOutcomeFor({ input, cut, keyPage, counters, usage: judged.usage, stop });
      const { unbilledNanoUsd } = judging;
      return unbilledNanoUsd > 0 ? { ...outcome, unbilledNanoUsd } : outcome;
    } catch (error) {
      const { costCeiling } = judging;
      await this.pageRouting.billFailedAttempt({ input, costCeiling, spent: judged.usage });
      throw error;
    }
  }

  /** The judged page written with its counters, unless the run's own model refused every row. */
  async #keepJudged({
    loaded,
    input,
    keyPage,
    judged,
    stop,
  }: {
    loaded: InstantEvalLoadedRun;
    input: InstantEvalJudgePageInput;
    keyPage: InstantEvalKeyPage;
    judged: InstantEvalRowsJudgement;
    stop: InstantEvalPageStop | null;
  }): Promise<{ counters: InstantEvalPageCounters; cut: ReturnType<typeof cutPageAtStop> }> {
    const { projectId, runId, page } = input;
    // A run whose own model refused every row cannot judge anything; a stopped page is cut instead.
    const refusal = stop === null ? instantEvalOwnModelRefusal(judged) : "none";
    if (refusal === "key_invalid" && (await this.ownModels.isOwnDecisionModel({ projectId }))) {
      throw new InstantEvalDecisionModelKeyInvalidError();
    }
    if (
      refusal === "not_found" &&
      (await this.ownModels.isReachableOwnDecisionModel({ projectId }))
    ) {
      throw new InstantEvalDecisionModelNotFoundError();
    }
    const cut = cutPageAtStop({ judged, keys: keyPage.keys });
    const counters = await this.pageWrites.write({
      loaded,
      input,
      judged,
      rows: cut.rows,
      keys: keyPage.keys,
      ...(stop && cut.unjudgedIndexes.size > 0
        ? { unjudgedRows: { indexes: cut.unjudgedIndexes, reason: pageStopReason(stop) } }
        : {}),
    });
    if (stop) {
      logger.info(
        { projectId, runId, page, stop, rows: cut.rows.length },
        "Instant Eval page stopped part way; what was judged is written",
      );
    }
    return { counters, cut };
  }

  /**
   * Checked before the page rather than during it: a page is seconds of judging, and stopping
   * between pages is what the cancel contract promises. A run its callers already read as
   * stalled spends nothing more; the process stalls it.
   */
  async #stoppedBeforeStart({
    loaded,
    runId,
  }: {
    loaded: InstantEvalLoadedRun;
    runId: string;
  }): Promise<InstantEvalPageOutcome | undefined> {
    const isCancelled = await this.cancellation.isRequested({ runId });
    const isStalled = isInstantEvalRunStalled({
      row: loaded.row,
      now: Temporal.Instant.fromEpochMilliseconds(this.now()),
      stallThresholdMs: INSTANT_EVAL_STALL_THRESHOLD_MS,
    });
    if (!isCancelled && !isStalled) return undefined;
    this.readAhead.discard({ runId });
    return isCancelled ? EMPTY_INSTANT_EVAL_PAGE : { ...EMPTY_INSTANT_EVAL_PAGE, stalled: true };
  }

  /**
   * The page this intent asked for, off the read-ahead when it read this very
   * page, and the next one started behind it: by the time this returns, the
   * next page's reads are under way against services the judge does not use.
   */
  async #takePageAndReadAhead({
    loaded,
    input,
  }: {
    loaded: InstantEvalLoadedRun;
    input: InstantEvalJudgePageInput;
  }): Promise<InstantEvalReadPage & { isReadAhead: boolean }> {
    const cursor = {
      afterTraceId: input.afterTraceId,
      afterSpanId: input.afterSpanId,
      limit: input.pageSize,
    };
    const [taken] = await this.readAhead.take({ runId: input.runId, ...cursor });
    const current = taken ?? (await this.#readPage({ loaded, input, ...cursor }));

    const last = current.keyPage.keys.at(-1);
    const remaining = input.remaining - current.keyPage.keys.length;
    if (current.keyPage.hasMore && remaining > 0 && last) {
      // The limit the next intent asks for when every key became a judged
      // row, the common case; one asking for anything else misses.
      const next = {
        afterTraceId: last.traceId,
        afterSpanId: last.spanId ? last.spanId : null,
        limit: Math.max(1, Math.min(input.pageSize, remaining)),
      };
      this.readAhead.start({
        key: { runId: input.runId, ...next },
        read: () => this.#readPage({ loaded, input, ...next }),
      });
    }
    return { ...current, isReadAhead: taken !== undefined };
  }

  /** One page's keys, and the rows it owns with their texts in place. */
  async #readPage({
    loaded,
    input,
    afterTraceId,
    afterSpanId,
    limit,
  }: {
    loaded: InstantEvalLoadedRun;
    input: InstantEvalJudgePageInput;
    afterTraceId: string | null;
    afterSpanId: string | null;
    limit: number;
  }): Promise<InstantEvalReadPage> {
    const keyPage = await this.rowSource.keys({
      caller: loaded.caller,
      protections: loaded.protections,
      sql: loaded.row.sql,
      parameters: loaded.parameters,
      keyColumns: input.keyColumns,
      limit,
      ...(afterTraceId === null ? {} : { after: { traceId: afterTraceId, spanId: afterSpanId } }),
    });
    if (keyPage.keys.length === 0) return { keyPage, rows: [] };

    return {
      keyPage,
      rows: instantEvalOwnedRows({
        rows: await this.#readTexts({ loaded, keyPage }),
        keys: keyPage.keys,
      }),
    };
  }

  /** The page's texts, judged, with a cancel or the lease able to stop it. */
  async #judgeKeys({
    loaded,
    rows,
    input,
  }: {
    loaded: InstantEvalLoadedRun;
    rows: readonly Record<string, unknown>[];
    input: InstantEvalJudgePageInput;
  }): Promise<{
    judged: InstantEvalRowsJudgement;
    stop: InstantEvalPageStop | null;
    unbilledNanoUsd: number;
    costCeiling: InstantEvalQueryCostCeilingService | undefined;
  }> {
    // Measured again after the reads, which spent part of the same lease.
    const deadlineMs = this.#leaseMsLeft(input);
    const deadline = Number.isFinite(deadlineMs) ? AbortSignal.timeout(deadlineMs) : null;
    const watch = this.cancellationWatch.watch(input);
    const stops = [watch.signal, deadline].filter((candidate) => candidate !== null);
    const signal = stops.length > 0 ? AbortSignal.any(stops) : null;
    const spentBy = { projectId: input.projectId, runId: input.runId };
    let costCeiling: InstantEvalQueryCostCeilingService | undefined;
    const usage = emptyInstantEvalJudgeUsage();
    try {
      const routing = await this.pageRouting.routingOf({
        ...input,
        routed: input.routed,
        questions: loaded.questions,
        requestTokens: () =>
          this.judgeRows.sizeOf({ rows, questions: loaded.questions }).requestTokens,
      });
      costCeiling = routing.costCeiling;
      // A recalled verdict is still written to the run's own judgements, so its page stays whole.
      const judged = await this.judgeRows.judgeRows({
        projectId: input.projectId,
        rows,
        questions: loaded.questions,
        signal,
        usage,
        source: { kind: "run", id: input.runId },
        onLateSpend: (spent) => void this.spend.recordBeside({ ...spentBy, spent }),
        isReasked: true,
        ...routing,
      });

      const unbilledNanoUsd = this.pageRouting.unbilledNanoUsd({
        costCeiling,
        usage: judged.usage,
      });
      const stopped = pageStopFor({ watch: watch.signal, deadline });
      return { judged, unbilledNanoUsd, costCeiling, ...stopped };
    } catch (error) {
      await this.pageRouting.billFailedAttempt({ input, costCeiling, spent: usage });
      throw error;
    } finally {
      watch.stop();
    }
  }

  /**
   * How long the page may judge before its lease is at risk, unbounded where
   * nothing leased the delivery. Judging past the lease is a page another
   * dispatcher may start again, and pay for twice, so it is refused instead.
   */
  #leaseMsLeft(input: InstantEvalJudgePageInput): number {
    const deadlineMs = pageDeadlineMs({ deadlineAt: input.deadlineAt, now: this.now() });
    if (deadlineMs > 0) return deadlineMs;

    throw new Error(
      `instant eval page ${input.page} of run ${input.runId} has no lease left to judge under; retrying under a fresh one`,
    );
  }

  /** The page's rows with the judged columns holding text, nothing judged yet. */
  async #readTexts({
    loaded,
    keyPage,
  }: {
    loaded: InstantEvalLoadedRun;
    keyPage: InstantEvalKeyPage;
  }): Promise<readonly Record<string, unknown>[]> {
    const traceIds = [...new Set(keyPage.keys.map((key) => key.traceId))];
    if (traceIds.length === 0) return [];

    return this.textSource.texts({
      project: loaded.caller,
      protections: loaded.protections,
      sql: loaded.row.sql,
      parameters: loaded.parameters,
      calls: instantEvalHydrationPlan(loaded.row.plan),
      traceIds,
    });
  }
}
