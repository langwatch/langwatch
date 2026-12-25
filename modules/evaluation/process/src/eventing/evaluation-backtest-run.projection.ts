/** The background backtest's run row, folded from its events (ADR-284). */
import type { StateProjectionDefinition, StateProjectionStore } from "@langwatch/eventing";

import {
  countBacktestPage,
  emptyBacktestRun,
  endBacktestRun,
  type EvaluationBacktestRunState,
  isBacktestOver,
  startBacktestRun,
} from "../rules/evaluation-backtest-run.rules.ts";
import {
  EVALUATION_BACKTEST_EVENT_TYPES,
  EVALUATION_BACKTEST_EVENT_VERSION,
  type EvaluationBacktestEvent,
} from "./evaluation-backtest.events.ts";

export function applyBacktestEvent({
  state,
  event,
}: {
  state: EvaluationBacktestRunState;
  event: EvaluationBacktestEvent;
}): EvaluationBacktestRunState {
  switch (event.type) {
    case EVALUATION_BACKTEST_EVENT_TYPES.STARTED:
      return startBacktestRun({ state, data: event.data, at: event.occurredAt });
    case EVALUATION_BACKTEST_EVENT_TYPES.PAGE_JUDGED:
      return countBacktestPage({ state, data: event.data });
    case EVALUATION_BACKTEST_EVENT_TYPES.STOP_REQUESTED:
      return isBacktestOver(state.status) ? state : { ...state, status: "stopping" };
    case EVALUATION_BACKTEST_EVENT_TYPES.FINISHED:
      return endBacktestRun({ state, data: event.data, at: event.occurredAt });
  }
}

export function evaluationBacktestRunProjection({
  store,
}: {
  store: StateProjectionStore<EvaluationBacktestRunState>;
}): StateProjectionDefinition<EvaluationBacktestRunState, EvaluationBacktestEvent> {
  return {
    name: "evaluationBacktestRun",
    version: EVALUATION_BACKTEST_EVENT_VERSION,
    eventTypes: Object.values(EVALUATION_BACKTEST_EVENT_TYPES),
    init: emptyBacktestRun,
    apply: (state, event) => applyBacktestEvent({ state, event }),
    store,
  };
}
