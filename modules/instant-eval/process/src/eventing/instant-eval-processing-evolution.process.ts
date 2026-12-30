/**
 * The Instant Eval run process: pure state logic, no effects. Requested plans,
 * planned judges page one, a judged page judges the next or finishes.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type {
  EventHandler,
  IntentSpec,
  ProcessEvolution,
  ProcessHandlerContext,
  ProcessIntent,
  WakeHandler,
} from "@langwatch/eventing";
import type { InstantEvalProcessingEvent } from "@langwatch/instant-eval-contract";
import {
  instantEvalSpentCostUsd,
  NANO_USD_PER_USD,
  pickInstantEvalRoutedSpend,
} from "@langwatch/instant-eval-judge-contract";
import type { z } from "zod";

import {
  INSTANT_EVAL_CANCEL_GRACE_MS,
  INSTANT_EVAL_LATE_PAGE_HOLD_MS,
  INSTANT_EVAL_STALL_THRESHOLD_MS,
  type instantEvalBillLatePageIntentSchema,
  type instantEvalFinishIntentSchema,
  type instantEvalJudgePageIntentSchema,
  type instantEvalPlanIntentSchema,
  type InstantEvalProcessEventView,
  instantEvalProcessEventViewSchema,
  type InstantEvalProcessState,
} from "./instant-eval-processing-data.process.ts";

/** The intents this process may emit, typed so handlers get `ctx.intents.plan`. */
export type InstantEvalIntents = {
  plan: IntentSpec<typeof instantEvalPlanIntentSchema>;
  judgePage: IntentSpec<typeof instantEvalJudgePageIntentSchema>;
  finish: IntentSpec<typeof instantEvalFinishIntentSchema>;
  billLatePage: IntentSpec<typeof instantEvalBillLatePageIntentSchema>;
};

type InstantEvalContext = ProcessHandlerContext<InstantEvalIntents>;

/** Deterministic outbox identities, unique per process instance. */
const instantEvalPlanKey = (runId: string): string => `plan:${runId}`;

const instantEvalPageIntentKey = ({ runId, page }: { runId: string; page: number }): string =>
  `page:${runId}:${page}`;

const instantEvalFinishKey = ({ runId, reason }: { runId: string; reason: string }): string =>
  `finish:${runId}:${reason}`;

const instantEvalLatePageKey = ({ runId, page }: { runId: string; page: number }): string =>
  `late-page:${runId}:${page}`;

type InstantEvalLatePage = InstantEvalProcessState["unbilledLatePages"][number];

function instantEvalBillLatePage({
  ctx,
  runId,
  late,
  isFinishMissing = false,
}: {
  ctx: InstantEvalContext;
  runId: string;
  late: InstantEvalLatePage;
  isFinishMissing?: boolean;
}): ProcessIntent {
  return ctx.intent("billLatePage", instantEvalLatePageKey({ runId, page: late.page }), {
    ...late,
    runId,
    projectId: ctx.projectId,
    ...(isFinishMissing ? { isFinishMissing } : {}),
  });
}

/**
 * A page that reports after the run ended: the finish already summed the run without it. A routed
 * page is paid for, so it is billed on its own once the finish has landed, never dropped. A page
 * with no routed spend changes nothing, as before the router (the finish never bills it).
 */
function instantEvalLatePageJudged({
  state,
  data,
  ctx,
}: {
  state: InstantEvalProcessState;
  data: InstantEvalProcessEventView;
  ctx: InstantEvalContext;
}): ProcessEvolution<InstantEvalProcessState> {
  if (data.page <= state.page) return instantEvalUnchanged(state);
  if (!pickInstantEvalRoutedSpend(data)) return instantEvalUnchanged(state);
  const late: InstantEvalLatePage = {
    page: data.page,
    inputTokens: data.inputTokens,
    outputTokens: data.outputTokens,
    requests: data.requests,
    costNanoUsd: data.costNanoUsd,
    routedInputTokens: data.routedInputTokens,
  };
  const counted = { ...state, page: data.page };
  if (!state.isFinishRecorded) {
    // A wake ends the hold, so a finish that never lands cannot strand the page.
    const lateHoldUntilMs =
      state.lateHoldUntilMs ?? instantEvalSchedulingRef(ctx) + INSTANT_EVAL_LATE_PAGE_HOLD_MS;
    return {
      state: { ...counted, unbilledLatePages: [...state.unbilledLatePages, late], lateHoldUntilMs },
      nextWakeAt: lateHoldUntilMs,
    };
  }
  return {
    state: counted,
    ...instantEvalWakeFor(counted),
    intents: [instantEvalBillLatePage({ ctx, runId: data.runId, late })],
  };
}

/** Schedule from the later of the input's instant and now. */
function instantEvalSchedulingRef(ctx: InstantEvalContext): number {
  return Math.max(ctx.at, ctx.now);
}

/**
 * The wake a no-op has to keep, stated explicitly because the runtime maps an
 * omitted `nextWakeAt` to null: "leave the wake alone" is a value here, never
 * an omission.
 */
function instantEvalWakeFor(
  state: InstantEvalProcessState,
): Pick<ProcessEvolution<InstantEvalProcessState>, "nextWakeAt"> {
  switch (state.phase) {
    case "terminal":
      // Held late pages keep their hold's wake, so a later no-op cannot strand them.
      return { nextWakeAt: state.unbilledLatePages.length > 0 ? state.lateHoldUntilMs : null };
    case "idle":
      return { nextWakeAt: null };
    case "cancelling":
      return {
        nextWakeAt:
          state.cancelRequestedAtMs === null
            ? null
            : state.cancelRequestedAtMs + INSTANT_EVAL_CANCEL_GRACE_MS,
      };
    default:
      return { nextWakeAt: state.lastActivityAtMs + INSTANT_EVAL_STALL_THRESHOLD_MS };
  }
}

/** A commit that moved the run on, with the stall wake re-armed. */
function instantEvalActive({
  state,
  refMs,
  intents,
}: {
  state: InstantEvalProcessState;
  refMs: number;
  intents?: ProcessEvolution<InstantEvalProcessState>["intents"];
}): ProcessEvolution<InstantEvalProcessState> {
  const next = { ...state, lastActivityAtMs: refMs };

  return {
    state: next,
    ...instantEvalWakeFor(next),
    ...(intents ? { intents } : {}),
  };
}

/** A commit that changed nothing, keeping whatever wake was armed. */
function instantEvalUnchanged(
  state: InstantEvalProcessState,
): ProcessEvolution<InstantEvalProcessState> {
  return { state, ...instantEvalWakeFor(state) };
}

/**
 * A routed run's part of a judgePage intent: its frozen ceiling, what it has spent and what sends
 * with no usage back used up, from the pages counted so far. Nothing, not a null, for an unrouted
 * run, so its intent is today's.
 */
function instantEvalRoutedPartOf(
  state: InstantEvalProcessState,
): Pick<z.infer<typeof instantEvalJudgePageIntentSchema>, "routed"> {
  if (state.routedCeilingNanoUsd === null) return {};
  const spentUsd = instantEvalSpentCostUsd({
    inputTokens: state.inputTokens,
    costNanoUsd: state.costNanoUsd,
    routedInputTokens: state.routedInputTokens,
  });
  return {
    routed: {
      ceilingNanoUsd: state.routedCeilingNanoUsd,
      spentNanoUsd: Math.round(spentUsd * NANO_USD_PER_USD),
      ...(state.unbilledNanoUsd > 0 ? { unbilledNanoUsd: state.unbilledNanoUsd } : {}),
    },
  };
}

/** Rows one page judges, bounded by what the run may still judge. */
function instantEvalPageSizeFor(state: InstantEvalProcessState): number {
  return Math.max(1, Math.min(state.pageSize, state.remaining));
}

export const handleInstantEvalRequested: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, payload, ctx) => {
  const data = instantEvalProcessEventViewSchema.parse(payload);
  // A redelivered request must not re-plan a run already under way: the
  // aggregate is the run, so anything past idle has already been planned.
  if (state.phase !== "idle") return instantEvalUnchanged(state);
  // A request held back past the stall bound (a paused or drained queue) has
  // already read as stalled to its caller, so it ends that way rather than start.
  if (ctx.now - ctx.at >= INSTANT_EVAL_STALL_THRESHOLD_MS) {
    return instantEvalStalled({ state, ctx, runId: data.runId });
  }

  return instantEvalActive({
    state: { ...state, phase: "planning", routedCeilingNanoUsd: data.routedCeilingNanoUsd },
    refMs: instantEvalSchedulingRef(ctx),
    intents: [
      ctx.intent("plan", instantEvalPlanKey(data.runId), {
        runId: data.runId,
        projectId: ctx.projectId,
      }),
    ],
  });
};

export const handleInstantEvalPlanned: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, payload, ctx) => {
  const data = instantEvalProcessEventViewSchema.parse(payload);
  if (state.phase === "terminal") return instantEvalUnchanged(state);
  if (instantEvalHasStalled({ state, ctx }))
    return instantEvalStalled({ state, ctx, runId: data.runId });
  const refMs = instantEvalSchedulingRef(ctx);

  // A statement that matched nothing is a finished run, not a failed one: the
  // question was asked and nothing was there to judge.
  if (data.total <= 0) {
    return instantEvalActive({
      state: { ...state, phase: "terminal" },
      refMs,
      intents: [
        ctx.intent("finish", instantEvalFinishKey({ runId: data.runId, reason: "empty" }), {
          runId: data.runId,
          projectId: ctx.projectId,
          outcome: "finished",
          errorCode: null,
          inputTokens: state.inputTokens,
          outputTokens: state.outputTokens,
          requests: state.requests,
          costNanoUsd: state.costNanoUsd,
          routedInputTokens: state.routedInputTokens,
        }),
      ],
    });
  }

  const planned: InstantEvalProcessState = {
    ...state,
    phase: state.phase === "cancelling" ? "cancelling" : "running",
    pageSize: data.pageSize,
    keyColumns: data.keyColumns,
    remaining: data.total,
    page: 0,
    cursor: null,
    cursorSpanId: null,
  };

  // A run cancelled while it was still planning never judges a page.
  if (planned.phase === "cancelling") {
    return instantEvalActive({
      state: { ...planned, phase: "terminal" },
      refMs,
      intents: [
        ctx.intent("finish", instantEvalFinishKey({ runId: data.runId, reason: "cancelled" }), {
          runId: data.runId,
          projectId: ctx.projectId,
          outcome: "cancelled",
          errorCode: null,
          inputTokens: state.inputTokens,
          outputTokens: state.outputTokens,
          requests: state.requests,
          costNanoUsd: state.costNanoUsd,
          routedInputTokens: state.routedInputTokens,
        }),
      ],
    });
  }

  return instantEvalActive({
    state: planned,
    refMs,
    intents: [
      ctx.intent("judgePage", instantEvalPageIntentKey({ runId: data.runId, page: 1 }), {
        runId: data.runId,
        projectId: ctx.projectId,
        page: 1,
        afterTraceId: null,
        afterSpanId: null,
        pageSize: instantEvalPageSizeFor(planned),
        remaining: planned.remaining,
        keyColumns: [...planned.keyColumns],
        ...instantEvalRoutedPartOf(planned),
      }),
    ],
  });
};

export const handleInstantEvalPageJudged: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, payload, ctx) => {
  const data = instantEvalProcessEventViewSchema.parse(payload);
  if (state.phase === "terminal") return instantEvalLatePageJudged({ state, data, ctx });
  // A page the run already counted: the inbox dedups an exact redelivery, and
  // this catches the rest, so a page arriving twice cannot advance the cursor
  // twice or spend the run's remaining rows twice.
  if (data.page <= state.page) return instantEvalUnchanged(state);

  const refMs = instantEvalSchedulingRef(ctx);
  const advanced: InstantEvalProcessState = {
    ...state,
    page: data.page,
    cursor: data.cursor,
    cursorSpanId: data.cursorSpanId,
    remaining: Math.max(0, state.remaining - data.rows),
    inputTokens: state.inputTokens + data.inputTokens,
    outputTokens: state.outputTokens + data.outputTokens,
    requests: state.requests + data.requests,
    costNanoUsd: state.costNanoUsd + data.costNanoUsd,
    routedInputTokens: state.routedInputTokens + data.routedInputTokens,
    unbilledNanoUsd: state.unbilledNanoUsd + data.unbilledNanoUsd,
  };
  // The page's spend is counted into the stall's finish, so it is billed once.
  if (instantEvalHasStalled({ state, ctx })) {
    return instantEvalStalled({ state: advanced, ctx, runId: data.runId });
  }

  const isCancelling = state.phase === "cancelling";
  const isDone = !data.hasNextPage || advanced.remaining <= 0;
  if (isCancelling || isDone) {
    return instantEvalActive({
      state: { ...advanced, phase: "terminal" },
      refMs,
      intents: [
        ctx.intent(
          "finish",
          instantEvalFinishKey({
            runId: data.runId,
            reason: isCancelling ? "cancelled" : "done",
          }),
          {
            runId: data.runId,
            projectId: ctx.projectId,
            outcome: isCancelling ? "cancelled" : "finished",
            errorCode: null,
            inputTokens: advanced.inputTokens,
            outputTokens: advanced.outputTokens,
            requests: advanced.requests,
            costNanoUsd: advanced.costNanoUsd,
            routedInputTokens: advanced.routedInputTokens,
          },
        ),
      ],
    });
  }

  const nextPage = data.page + 1;

  return instantEvalActive({
    state: advanced,
    refMs,
    intents: [
      ctx.intent("judgePage", instantEvalPageIntentKey({ runId: data.runId, page: nextPage }), {
        runId: data.runId,
        projectId: ctx.projectId,
        page: nextPage,
        afterTraceId: advanced.cursor,
        afterSpanId: advanced.cursorSpanId,
        pageSize: instantEvalPageSizeFor(advanced),
        remaining: advanced.remaining,
        keyColumns: [...advanced.keyColumns],
        ...instantEvalRoutedPartOf(advanced),
      }),
    ],
  });
};

/**
 * A page failed for good. The run ends as failed with what its judged pages summed, the same
 * finish the stall wake asks for, so the finish bills them once and drops the hold (ADR-174
 * decision 24). A page the run already counted, or a run already ended, changes nothing.
 */
export const handleInstantEvalPageFailed: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, payload, ctx) => {
  const data = instantEvalProcessEventViewSchema.parse(payload);
  if (state.phase === "terminal" || state.phase === "idle") return instantEvalUnchanged(state);
  if (data.page <= state.page) return instantEvalUnchanged(state);

  return instantEvalActive({
    state: { ...state, phase: "terminal" },
    refMs: instantEvalSchedulingRef(ctx),
    intents: [
      ctx.intent("finish", instantEvalFinishKey({ runId: data.runId, reason: "failed" }), {
        runId: data.runId,
        projectId: ctx.projectId,
        outcome: "failed",
        errorCode: data.errorCode ?? "internal_error",
        inputTokens: state.inputTokens,
        outputTokens: state.outputTokens,
        requests: state.requests,
        costNanoUsd: state.costNanoUsd,
        routedInputTokens: state.routedInputTokens,
      }),
    ],
  });
};

export const handleInstantEvalCancelRequested: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, _payload, ctx) => {
  if (state.phase === "terminal") return instantEvalUnchanged(state);
  const refMs = instantEvalSchedulingRef(ctx);
  // No intent: the page in flight reads the cancellation itself and stops
  // between chunks, and the next page is simply never emitted. The wake below
  // is the backstop for a page that never reports back.
  const cancelling: InstantEvalProcessState = {
    ...state,
    phase: "cancelling",
    cancelRequestedAtMs: refMs,
    lastActivityAtMs: refMs,
  };

  return { state: cancelling, ...instantEvalWakeFor(cancelling) };
};

/**
 * The run's outcome landed: nothing more is judged, and routed pages that reported after it ended
 * are billed now, so their cost lands on the finished row after the finish set its total.
 */
export const handleInstantEvalFinished: EventHandler<
  InstantEvalProcessState,
  unknown,
  InstantEvalIntents
> = (state, payload, ctx) => {
  const finished: InstantEvalProcessState = {
    ...state,
    phase: "terminal",
    isFinishRecorded: true,
    unbilledLatePages: [],
    lateHoldUntilMs: null,
  };
  if (state.unbilledLatePages.length === 0) return { state: finished, nextWakeAt: null };
  const { runId } = instantEvalProcessEventViewSchema.parse(payload);
  return {
    state: finished,
    nextWakeAt: null,
    intents: state.unbilledLatePages.map((late) => instantEvalBillLatePage({ ctx, runId, late })),
  };
};

/**
 * The run's finish never landed within the hold, so its held routed pages are billed without it
 * rather than stranded. Each keeps its own late-page message key and spend request id, so a finish
 * that lands after all finds nothing held and bills none of them twice.
 */
function instantEvalLatePageHoldEnded({
  state,
  ctx,
  runId,
}: {
  state: InstantEvalProcessState;
  ctx: InstantEvalContext;
  runId: string;
}): ProcessEvolution<InstantEvalProcessState> {
  if (state.lateHoldUntilMs !== null && ctx.now < state.lateHoldUntilMs) {
    return { state, nextWakeAt: state.lateHoldUntilMs };
  }
  return {
    state: { ...state, unbilledLatePages: [], lateHoldUntilMs: null },
    nextWakeAt: null,
    intents: state.unbilledLatePages.map((late) =>
      instantEvalBillLatePage({ ctx, runId, late, isFinishMissing: true }),
    ),
  };
}

export const instantEvalWake: WakeHandler<InstantEvalProcessState, InstantEvalIntents> = (
  state,
  ctx,
) => {
  const runId = ctx.key;
  if (state.phase === "terminal" && state.unbilledLatePages.length > 0) {
    return instantEvalLatePageHoldEnded({ state, ctx, runId });
  }
  // A wake for a run nothing ever touched has to clear itself, or the wake
  // worker re-finds it for ever.
  if (state.phase === "terminal" || state.phase === "idle") {
    return { state, nextWakeAt: null };
  }

  if (state.phase === "cancelling") {
    const requestedAtMs = state.cancelRequestedAtMs ?? ctx.now;
    if (ctx.now - requestedAtMs < INSTANT_EVAL_CANCEL_GRACE_MS) {
      return { state, nextWakeAt: requestedAtMs + INSTANT_EVAL_CANCEL_GRACE_MS };
    }

    // The page in flight never reported back. The same message key the normal
    // cancelled path uses, so the outbox dedups if that one did dispatch.
    return {
      state: { ...state, phase: "terminal" },
      nextWakeAt: null,
      intents: [
        ctx.intent("finish", instantEvalFinishKey({ runId, reason: "cancelled" }), {
          runId,
          projectId: ctx.projectId,
          outcome: "cancelled",
          errorCode: null,
          inputTokens: state.inputTokens,
          outputTokens: state.outputTokens,
          requests: state.requests,
          costNanoUsd: state.costNanoUsd,
          routedInputTokens: state.routedInputTokens,
        }),
      ],
    };
  }

  if (ctx.now - state.lastActivityAtMs < INSTANT_EVAL_STALL_THRESHOLD_MS) {
    return { state, nextWakeAt: state.lastActivityAtMs + INSTANT_EVAL_STALL_THRESHOLD_MS };
  }

  return instantEvalStalled({ state, ctx, runId });
};

/** Activity past the stall bound: callers already read the run as stalled. */
function instantEvalHasStalled({
  state,
  ctx,
}: {
  state: InstantEvalProcessState;
  ctx: InstantEvalContext;
}): boolean {
  return (
    state.phase !== "idle" && ctx.now - state.lastActivityAtMs >= INSTANT_EVAL_STALL_THRESHOLD_MS
  );
}

/**
 * The stall as a durable outcome, so a run that stopped says so instead of
 * reading as still running once its commands flow again.
 */
function instantEvalStalled({
  state,
  ctx,
  runId,
}: {
  state: InstantEvalProcessState;
  ctx: InstantEvalContext;
  runId: string;
}): ProcessEvolution<InstantEvalProcessState> {
  return {
    state: { ...state, phase: "terminal" },
    nextWakeAt: null,
    intents: [
      ctx.intent("finish", instantEvalFinishKey({ runId, reason: "stalled" }), {
        runId,
        projectId: ctx.projectId,
        outcome: "failed",
        errorCode: "instant_eval_stalled",
        inputTokens: state.inputTokens,
        outputTokens: state.outputTokens,
        requests: state.requests,
        costNanoUsd: state.costNanoUsd,
        routedInputTokens: state.routedInputTokens,
      }),
    ],
  };
}

/**
 * The view of an event the process is given: ids, counts and nothing else.
 * Built field by field rather than spread, because the default view is the raw
 * event data and `requested` carries the caller's whole statement.
 */
export function buildInstantEvalProcessEventView(
  event: InstantEvalProcessingEvent,
): InstantEvalProcessEventView {
  const data = event.data as Record<string, unknown>;
  const number = (key: string): number => (typeof data[key] === "number" ? data[key] : 0);

  return {
    runId: typeof data.runId === "string" ? data.runId : String(event.aggregateId),
    rowLimit: number("rowLimit"),
    questions: Array.isArray(data.questions) ? data.questions.length : 0,
    total: number("total"),
    pageSize: number("pageSize"),
    keyColumns: Array.isArray(data.keyColumns) ? data.keyColumns.map(String) : [],
    page: number("page"),
    rows: number("rows"),
    failed: number("failed"),
    skipped: number("skipped"),
    inputTokens: number("inputTokens"),
    outputTokens: number("outputTokens"),
    requests: number("requests"),
    costNanoUsd: number("costNanoUsd"),
    routedInputTokens: number("routedInputTokens"),
    unbilledNanoUsd: number("unbilledNanoUsd"),
    routedCeilingNanoUsd:
      typeof data.routedCeilingNanoUsd === "number" ? data.routedCeilingNanoUsd : null,
    cursor: typeof data.cursor === "string" ? data.cursor : null,
    cursorSpanId: typeof data.cursorSpanId === "string" ? data.cursorSpanId : null,
    hasNextPage: data.hasNextPage === true,
    errorCode: typeof data.errorCode === "string" ? data.errorCode : null,
  };
}
