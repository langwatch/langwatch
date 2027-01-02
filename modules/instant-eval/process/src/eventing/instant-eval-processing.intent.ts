/**
 * The run's effects: plan it, judge a page, finish it. Below the attempt cap a step rethrows;
 * on its last attempt a plan or finish fails the run, and a page records its failure.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import { setTimeout as delay } from "node:timers/promises";

import { isOutboxRetryRefused, type IntentContext, type IntentExecutor } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import type { InstantEvalOutcome } from "@langwatch/instant-eval-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  InstantEvalBillLatePageIntent,
  InstantEvalFinishIntent,
  InstantEvalJudgePageIntent,
  InstantEvalPlanIntent,
} from "./instant-eval-processing-data.process.ts";

const logger = createLogger("langwatch:instant-eval:intents");

/**
 * Attempts one intent gets before the run is failed. Three, matching the
 * outbox cap declared on the pipeline: enough for a provider blip, few enough
 * that a statement which cannot run fails in under a minute.
 */
export const INSTANT_EVAL_MAX_ATTEMPTS = 3;

/**
 * How long a leased intent may hold its message. Ten minutes, which outlives
 * the slowest healthy page by a wide margin — the lease has to, or a second
 * dispatcher re-leases mid-flight and judges the same page concurrently.
 */
export const INSTANT_EVAL_OUTBOX_LEASE_MS = 10 * 60 * 1000;

/**
 * The waits between sends of a judged page's record: 15 seconds in all, enough for a queue
 * failover and well inside the minute a page keeps back from its lease to settle.
 */
const PAGE_RECORD_RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000];

/** Pages in flight per pod, and messages leased per drain. */
export const INSTANT_EVAL_OUTBOX_BATCH_SIZE = 4;

/** What the plan pass learned about a run before it spent anything. */
export interface InstantEvalPlan {
  readonly total: number;
  readonly pageSize: number;
  readonly isCapped: boolean;
  readonly keyColumns: readonly string[];
}

/** What one judged page added to the run. */
export interface InstantEvalPageOutcome {
  readonly rows: number;
  /** Boolean matches, or null when the run asked no boolean question. */
  readonly matched: number | null;
  readonly matchedByQuestion: Readonly<Record<string, number>>;
  readonly failed: number;
  readonly skipped: number;
  readonly inputTokens: number;
  readonly requests: number;
  /** What the page's routed calls cost us, and the input tokens that cost covers. */
  readonly costNanoUsd: number;
  readonly routedInputTokens: number;
  /** Output tokens the page's judgements reported: stored, never priced. */
  readonly outputTokens: number;
  /** What sends with no usage back used up on a routed run's ceiling; absent when none did. */
  readonly unbilledNanoUsd?: number;
  /** The last trace id of the page, or null when it judged nothing. */
  readonly cursor: string | null;
  /** The last span id of the page, for a statement keyed by the pair. */
  readonly cursorSpanId: string | null;
  readonly hasNextPage: boolean;
  /** The run already reads as stalled, so the page judged nothing and the run fails as stalled. */
  readonly stalled?: true;
}

/** What finishing a run cost. */
export interface InstantEvalSpend {
  readonly costUsd: number;
  readonly priceUsd: number;
}

/** The domain work this pipeline drives, carried out by the module's services. */
export interface InstantEvalRunExecutor {
  plan(input: { runId: string; projectId: string }): Promise<InstantEvalPlan>;
  judgePage(input: {
    runId: string;
    projectId: string;
    page: number;
    afterTraceId: string | null;
    afterSpanId: string | null;
    pageSize: number;
    remaining: number;
    keyColumns: readonly string[];
    /** A routed run's frozen ceiling and spend so far; absent judges unrouted. */
    routed?:
      | { ceilingNanoUsd: number; spentNanoUsd: number; unbilledNanoUsd?: number | undefined }
      | undefined;
    /**
     * The instant the delivery's outbox lease lapses, or null where nothing
     * leased it. A page still judging past it would be judged a second time by
     * whoever leases the message next, so the executor stops before it.
     */
    deadlineAt: number | null;
  }): Promise<InstantEvalPageOutcome>;
  /** Records the run's spend and answers what it came to. */
  finish(input: {
    runId: string;
    projectId: string;
    outcome: InstantEvalOutcome;
    inputTokens: number;
    outputTokens: number;
    requests: number;
    costNanoUsd: number;
    routedInputTokens: number;
  }): Promise<InstantEvalSpend>;
  /** Records a routed page that reported after the run finished, and answers what it came to. */
  billLatePage(input: InstantEvalBillLatePageIntent): Promise<InstantEvalSpend>;
}

/** This same pipeline's write surface, resolved after `.build()`. */
export interface InstantEvalOutcomeCommands {
  recordPlanned(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    total: number;
    pageSize: number;
    isCapped: boolean;
    keyColumns: string[];
  }): Promise<unknown>;
  recordPageJudged(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    page: number;
    rows: number;
    matched: number | null;
    matchedByQuestion: Record<string, number>;
    failed: number;
    skipped: number;
    inputTokens: number;
    outputTokens: number;
    requests: number;
    costNanoUsd: number;
    routedInputTokens: number;
    cursor: string | null;
    cursorSpanId: string | null;
    hasNextPage: boolean;
  }): Promise<unknown>;
  recordFinished(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    outcome: InstantEvalOutcome;
    errorCode: string | null;
    inputTokens: number;
    requests: number;
    costNanoUsd: number;
    costUsd: number;
    priceUsd: number;
  }): Promise<unknown>;
  recordLatePageBilled(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    page: number;
    inputTokens: number;
    requests: number;
    costNanoUsd: number;
    routedInputTokens: number;
    costUsd: number;
    priceUsd: number;
  }): Promise<unknown>;
  /** Adds spend billed beside the run to its row; sent by the spend service, not by an intent. */
  recordSpendBesideBilled(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    besideId: string;
    costUsd: number;
    priceUsd: number;
  }): Promise<unknown>;
  recordPageFailed(args: {
    tenantId: string;
    occurredAt: number;
    runId: string;
    page: number;
    errorCode: string;
  }): Promise<unknown>;
}

export interface InstantEvalDispatchDeps {
  executor: InstantEvalRunExecutor;
  /**
   * Late-bound on purpose: the executors are declared while the pipeline is
   * being built, and these are the SAME pipeline's commands, which exist only
   * after `.build()`.
   */
  commands: () => InstantEvalOutcomeCommands;
  maxAttempts?: number;
  clock?: () => number;
  /** Where final-attempt failures are logged; the module's own logger when absent. */
  logger?: Pick<Logger, "error">;
  /** Between two sends of a judged page's record. */
  wait?: (ms: number) => Promise<unknown>;
}

/**
 * The code a failed run carries: a handled error's own, because it names
 * something a caller can act on. Anything else is `internal_error`.
 */
function instantEvalFailureCode(error: unknown): string {
  return error instanceof HandledError ? error.code : "internal_error";
}

/**
 * Records a run as failed, best-effort, for a plan or a finish; a page failure goes through
 * the run's process instead. The spend carries through: a finish that cannot write its cost
 * row still reports what the run's pages spent, rather than zeroing it.
 */
async function recordInstantEvalFailure({
  deps,
  payload,
  code,
  context,
  spend,
}: {
  deps: InstantEvalDispatchDeps;
  payload: { runId: string; projectId: string };
  code: string;
  context: Record<string, unknown>;
  /** What the run had spent by the time it failed, when the intent knows. */
  spend?: { inputTokens: number; requests: number; costNanoUsd?: number };
}): Promise<void> {
  try {
    await deps.commands().recordFinished({
      tenantId: payload.projectId,
      occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
      runId: payload.runId,
      outcome: "failed",
      errorCode: code,
      inputTokens: spend?.inputTokens ?? 0,
      requests: spend?.requests ?? 0,
      costNanoUsd: spend?.costNanoUsd ?? 0,
      costUsd: 0,
      priceUsd: 0,
    });
  } catch (error) {
    // Rethrowing would hand the message back to the outbox, which redelivers
    // the whole intent. The stall wake covers a run still planning or running;
    // a terminal run has no wake.
    logger.error({ ...context, error }, "Instant Eval run failure could not be recorded");
  }
}

/**
 * Records a page that failed for good, best-effort. The run's process turns it into a failed
 * finish carrying what the judged pages summed, which the page alone does not know (ADR-174
 * decision 24). Lost, it leaves the run to the stall wake, which bills the same totals.
 */
async function recordInstantEvalPageFailure({
  deps,
  payload,
  code,
  context,
}: {
  deps: InstantEvalDispatchDeps;
  payload: { runId: string; projectId: string; page: number };
  code: string;
  context: Record<string, unknown>;
}): Promise<void> {
  try {
    await deps.commands().recordPageFailed({
      tenantId: payload.projectId,
      occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
      runId: payload.runId,
      page: payload.page,
      errorCode: code,
    });
  } catch (error) {
    logger.error(
      { ...context, error },
      "Instant Eval page failure could not be recorded; the stall wake will fail the run",
    );
  }
}

/**
 * Sends a judged page's record, again after each wait while it fails. Only the send repeats: the
 * outbox would deliver the whole intent, and a page judged again pays for what was not kept and
 * reports kept answers as free. The event is keyed by run and page, so a repeat counts once.
 */
async function sendInstantEvalPageRecord({
  deps,
  context,
  send,
}: {
  deps: InstantEvalDispatchDeps;
  context: Record<string, unknown>;
  send: () => Promise<unknown>;
}): Promise<void> {
  const { wait = delay } = deps;
  for (const waitMs of PAGE_RECORD_RETRY_WAITS_MS) {
    try {
      await send();
      return;
    } catch (error) {
      logger.warn(
        { ...context, waitMs, error },
        "Instant Eval judged page could not be recorded; sending it again",
      );
      await wait(waitMs);
    }
  }
  await send();
}

/**
 * Rethrows while the outbox will retry; on the last chance, logs `finalAttemptMessage` and
 * returns. A caller that records nothing afterwards passes its own message.
 */
function rethrowWhileRetried({
  deps,
  error,
  intentContext,
  context,
  finalAttemptMessage = "Instant Eval step failed on its final attempt; recording the failure",
}: {
  deps: InstantEvalDispatchDeps;
  error: unknown;
  intentContext: IntentContext;
  context: Record<string, unknown>;
  finalAttemptMessage?: string;
}): void {
  const maxAttempts = deps.maxAttempts ?? INSTANT_EVAL_MAX_ATTEMPTS;
  // An error the outbox will not retry retires the message now: the last chance to record it.
  if (intentContext.attempt < maxAttempts && !isOutboxRetryRefused(error)) {
    logger.warn(
      { ...context, attempt: intentContext.attempt, error },
      "Instant Eval step failed; the outbox will retry",
    );
    throw error;
  }
  (deps.logger ?? logger).error({ ...context, error }, finalAttemptMessage);
}

/**
 * The shared failure branch: retry while attempts remain, otherwise record the
 * failure and retire the message.
 */
async function handleInstantEvalIntentFailure({
  deps,
  payload,
  error,
  intentContext,
  context,
  spend,
}: {
  deps: InstantEvalDispatchDeps;
  payload: { runId: string; projectId: string };
  error: unknown;
  intentContext: IntentContext;
  context: Record<string, unknown>;
  spend?: { inputTokens: number; requests: number; costNanoUsd?: number };
}): Promise<void> {
  rethrowWhileRetried({ deps, error, intentContext, context });
  await recordInstantEvalFailure({
    deps,
    payload,
    code: instantEvalFailureCode(error),
    context,
    ...(spend ? { spend } : {}),
  });
}

export function createInstantEvalPlanHandler(
  deps: InstantEvalDispatchDeps,
): IntentExecutor<InstantEvalPlanIntent> {
  return async (payload, intentContext) => {
    const context = { runId: payload.runId, projectId: payload.projectId };
    let plan: InstantEvalPlan;
    try {
      plan = await deps.executor.plan(payload);
    } catch (error) {
      await handleInstantEvalIntentFailure({ deps, payload, error, intentContext, context });

      return;
    }

    try {
      await deps.commands().recordPlanned({
        tenantId: payload.projectId,
        occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
        runId: payload.runId,
        total: plan.total,
        pageSize: plan.pageSize,
        isCapped: plan.isCapped,
        keyColumns: [...plan.keyColumns],
      });
    } catch (error) {
      // The plan succeeded and cost nothing; losing the record leaves a run the
      // stall wake finishes, which is cheaper than replanning.
      logger.error({ ...context, error }, "Instant Eval plan could not be recorded");
    }
  };
}

export function createInstantEvalJudgePageHandler(
  deps: InstantEvalDispatchDeps,
): IntentExecutor<InstantEvalJudgePageIntent> {
  return async (payload, intentContext) => {
    const context = {
      runId: payload.runId,
      projectId: payload.projectId,
      page: payload.page,
    };
    let outcome: InstantEvalPageOutcome;
    try {
      outcome = await deps.executor.judgePage({
        ...payload,
        keyColumns: payload.keyColumns,
        // The page stops before its lease lapses, so no paid judgment runs twice.
        deadlineAt: intentContext.leaseExpiresAt ?? null,
      });
    } catch (error) {
      rethrowWhileRetried({ deps, error, intentContext, context });
      await recordInstantEvalPageFailure({
        deps,
        payload,
        code: instantEvalFailureCode(error),
        context,
      });

      return;
    }
    if (outcome.stalled) {
      await recordInstantEvalPageFailure({ deps, payload, code: "instant_eval_stalled", context });
      return;
    }

    const counted = {
      rows: outcome.rows,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      requests: outcome.requests,
      costNanoUsd: outcome.costNanoUsd,
      routedInputTokens: outcome.routedInputTokens,
    };
    const record = {
      ...counted,
      tenantId: payload.projectId,
      occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
      runId: payload.runId,
      page: payload.page,
      matched: outcome.matched,
      matchedByQuestion: { ...outcome.matchedByQuestion },
      failed: outcome.failed,
      skipped: outcome.skipped,
      ...(outcome.unbilledNanoUsd ? { unbilledNanoUsd: outcome.unbilledNanoUsd } : {}),
      cursor: outcome.cursor,
      cursorSpanId: outcome.cursorSpanId,
      hasNextPage: outcome.hasNextPage,
    };
    try {
      await sendInstantEvalPageRecord({
        deps,
        context,
        send: async () => deps.commands().recordPageJudged(record),
      });
    } catch (error) {
      // Its judgements are written but the run never counts it: the stall wake fails the run,
      // billing the pages before it, and this names what was spent and not billed.
      (deps.logger ?? logger).error(
        { ...context, ...counted, error },
        "Instant Eval judged page could not be recorded; its spend is not billed and the stall wake will fail the run",
      );
    }
  };
}

export function createInstantEvalFinishHandler(
  deps: InstantEvalDispatchDeps,
): IntentExecutor<InstantEvalFinishIntent> {
  return async (payload, intentContext) => {
    const context = {
      runId: payload.runId,
      projectId: payload.projectId,
      outcome: payload.outcome,
    };
    let spend: InstantEvalSpend;
    try {
      spend = await deps.executor.finish({
        runId: payload.runId,
        projectId: payload.projectId,
        outcome: payload.outcome,
        inputTokens: payload.inputTokens,
        outputTokens: payload.outputTokens,
        requests: payload.requests,
        costNanoUsd: payload.costNanoUsd,
        routedInputTokens: payload.routedInputTokens,
      });
    } catch (error) {
      // The payload already carries what every judged page spent, so a finish
      // that cannot write its cost row still reports the run's tokens.
      await handleInstantEvalIntentFailure({
        deps,
        payload,
        error,
        intentContext,
        context,
        spend: {
          inputTokens: payload.inputTokens,
          requests: payload.requests,
          costNanoUsd: payload.costNanoUsd,
        },
      });

      return;
    }

    try {
      await deps.commands().recordFinished({
        tenantId: payload.projectId,
        occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
        runId: payload.runId,
        outcome: payload.outcome,
        errorCode: payload.errorCode,
        inputTokens: payload.inputTokens,
        requests: payload.requests,
        costNanoUsd: payload.costNanoUsd,
        costUsd: spend.costUsd,
        priceUsd: spend.priceUsd,
      });
    } catch (error) {
      // Retrying is safe: the spend row and the FINISHED event are keyed per run.
      rethrowWhileRetried({
        deps,
        error,
        intentContext,
        context,
        finalAttemptMessage:
          "Instant Eval run outcome was not recorded on its final attempt; the run may stay RUNNING",
      });
    }
  };
}

/**
 * A routed page that reported after its run finished. Its spend row and its run-row update retry
 * like a finish, idempotent per page, so a retry bills nothing twice. Past the last attempt it is
 * logged with what it spent, never silently dropped. The run is over, so nothing here fails it.
 */
export function createInstantEvalBillLatePageHandler(
  deps: InstantEvalDispatchDeps,
): IntentExecutor<InstantEvalBillLatePageIntent> {
  return async (payload, intentContext) => {
    const log = deps.logger ?? logger;
    const context = { runId: payload.runId, projectId: payload.projectId, page: payload.page };
    const amounts = {
      inputTokens: payload.inputTokens,
      requests: payload.requests,
      costNanoUsd: payload.costNanoUsd,
      routedInputTokens: payload.routedInputTokens,
    };
    const isFinalAttempt = intentContext.attempt >= (deps.maxAttempts ?? INSTANT_EVAL_MAX_ATTEMPTS);
    if (payload.isFinishMissing && intentContext.attempt === 1) {
      // The run's finished event never landed, so its row stays unfinished; the page is billed
      // on its own spend row regardless, and this names what it came to.
      log.error(
        { ...context, ...amounts },
        "Instant Eval run finish never landed; billing its held late page without it",
      );
    }
    let spend: InstantEvalSpend;
    try {
      spend = await deps.executor.billLatePage(payload);
    } catch (error) {
      if (!isFinalAttempt) throw error;
      log.error(
        { ...context, ...amounts, error },
        "Instant Eval late page spend could not be recorded on its final attempt",
      );

      return;
    }

    try {
      await deps.commands().recordLatePageBilled({
        tenantId: payload.projectId,
        occurredAt: deps.clock?.() ?? nowInstant().epochMilliseconds,
        runId: payload.runId,
        page: payload.page,
        inputTokens: payload.inputTokens,
        requests: payload.requests,
        costNanoUsd: payload.costNanoUsd,
        routedInputTokens: payload.routedInputTokens,
        costUsd: spend.costUsd,
        priceUsd: spend.priceUsd,
      });
    } catch (error) {
      // The spend row is written; retrying writes it again under the same request id, which is
      // one row, and gives the run row its second chance to match it.
      if (!isFinalAttempt) throw error;
      log.error(
        { ...context, ...amounts, ...spend, error },
        "Instant Eval late page was billed but could not be added to the run row",
      );
    }
  };
}
