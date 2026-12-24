/**
 * A background backtest's process: one page at a time, the next one only once the last is
 * recorded. Pure, and its state holds ids and counts only (ADR-281).
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type {
  EventHandler,
  IntentSpec,
  ProcessEvolution,
  ProcessHandlerContext,
  WakeHandler,
} from "@langwatch/eventing";
import { z } from "zod";

import {
  BACKTEST_STALLED_CODE,
  BACKTEST_STALL_MS,
} from "../rules/evaluation-backtest-run.rules.ts";
import type { EvaluationBacktestEvent } from "./evaluation-backtest.events.ts";

export const EVALUATION_BACKTEST_PROCESS_NAME = "evaluationBacktest";

export const backtestProcessStateSchema = z.object({
  phase: z.enum(["idle", "running", "stopping", "terminal"]),
  /** The last page judged; 0 before the first. */
  page: z.number(),
  pages: z.number(),
  lastActivityAtMs: z.number(),
});
export type BacktestProcessState = z.infer<typeof backtestProcessStateSchema>;

export const BACKTEST_PROCESS_INITIAL_STATE: BacktestProcessState = {
  phase: "idle",
  page: 0,
  pages: 0,
  lastActivityAtMs: 0,
};

export const judgeBacktestPageSchema = z.object({
  backtestId: z.string(),
  page: z.number().int().positive(),
});
export type JudgeBacktestPage = z.infer<typeof judgeBacktestPageSchema>;

export const finishBacktestSchema = z.object({
  backtestId: z.string(),
  outcome: z.enum(["finished", "stopped", "failed"]),
  errorCode: z.string().nullable(),
});
export type FinishBacktest = z.infer<typeof finishBacktestSchema>;

export type BacktestIntents = {
  judgePage: IntentSpec<typeof judgeBacktestPageSchema>;
  finish: IntentSpec<typeof finishBacktestSchema>;
};
type Context = ProcessHandlerContext<BacktestIntents>;
type Evolution = ProcessEvolution<BacktestProcessState>;

/** What the process reads of an event: never the draft, which the default view would persist. */
export const backtestEventViewSchema = z.object({
  backtestId: z.string(),
  pages: z.number().default(0),
  page: z.number().default(0),
});
export type BacktestEventView = z.infer<typeof backtestEventViewSchema>;

export function backtestEventViewOf(event: EvaluationBacktestEvent): BacktestEventView {
  const { data } = event;
  return {
    backtestId: data.backtestId,
    pages: "pages" in data ? data.pages : 0,
    page: "page" in data ? data.page : 0,
  };
}

const nowOf = (ctx: Context): number => Math.max(ctx.at, ctx.now);

/** The wake is stated on every commit: the runtime clears one left out. */
function unchanged(state: BacktestProcessState): Evolution {
  const isWaiting = state.phase === "running" || state.phase === "stopping";
  return { state, nextWakeAt: isWaiting ? state.lastActivityAtMs + BACKTEST_STALL_MS : null };
}

function finish({
  state,
  ctx,
  outcome,
  errorCode = null,
}: {
  state: BacktestProcessState;
  ctx: Context;
  outcome: FinishBacktest["outcome"];
  errorCode?: string | null;
}): Evolution {
  return {
    state: { ...state, phase: "terminal", lastActivityAtMs: nowOf(ctx) },
    nextWakeAt: null,
    intents: [
      ctx.intent("finish", `finish:${ctx.key}`, { backtestId: ctx.key, outcome, errorCode }),
    ],
  };
}

/** A run asked to stop ends as stopped, whatever kept its last page from answering. */
function stalled({ state, ctx }: { state: BacktestProcessState; ctx: Context }): Evolution {
  return state.phase === "stopping"
    ? finish({ state, ctx, outcome: "stopped" })
    : finish({ state, ctx, outcome: "failed", errorCode: BACKTEST_STALLED_CODE });
}

function judge({
  state,
  ctx,
  page,
}: {
  state: BacktestProcessState;
  ctx: Context;
  page: number;
}): Evolution {
  const lastActivityAtMs = nowOf(ctx);
  return {
    state: { ...state, lastActivityAtMs },
    nextWakeAt: lastActivityAtMs + BACKTEST_STALL_MS,
    intents: [ctx.intent("judgePage", `page:${ctx.key}:${page}`, { backtestId: ctx.key, page })],
  };
}

type Handler = EventHandler<BacktestProcessState, unknown, BacktestIntents>;

export const onBacktestStarted: Handler = (state, payload, ctx) => {
  const { pages } = backtestEventViewSchema.parse(payload);
  if (state.phase !== "idle") return unchanged(state);
  const started: BacktestProcessState = { ...state, phase: "running", pages };
  // Held back past the stall bound, it already reads as stalled; it must not start spending.
  if (ctx.now - ctx.at >= BACKTEST_STALL_MS) return stalled({ state: started, ctx });
  return judge({ state: started, ctx, page: 1 });
};

export const onBacktestPageJudged: Handler = (state, payload, ctx) => {
  const { page } = backtestEventViewSchema.parse(payload);
  if (state.phase === "terminal" || page <= state.page) return unchanged(state);
  const judged: BacktestProcessState = { ...state, page };
  if (state.phase === "stopping") return finish({ state: judged, ctx, outcome: "stopped" });
  if (page >= state.pages) return finish({ state: judged, ctx, outcome: "finished" });
  return judge({ state: judged, ctx, page: page + 1 });
};

/** The page under way is kept: its calls are paid for. The next one is never asked for. */
export const onBacktestStopRequested: Handler = (state) =>
  unchanged(state.phase === "running" ? { ...state, phase: "stopping" } : state);

export const onBacktestFinished: Handler = (state) => unchanged({ ...state, phase: "terminal" });

export const backtestWake: WakeHandler<BacktestProcessState, BacktestIntents> = (state, ctx) => {
  if (state.phase !== "running" && state.phase !== "stopping") return unchanged(state);
  if (ctx.now - state.lastActivityAtMs < BACKTEST_STALL_MS) return unchanged(state);
  return stalled({ state, ctx });
};
