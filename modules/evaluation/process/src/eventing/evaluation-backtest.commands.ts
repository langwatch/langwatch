import { defineCommand } from "@langwatch/eventing";

import {
  EVALUATION_BACKTEST_AGGREGATE_TYPE,
  EVALUATION_BACKTEST_EVENT_TYPES,
  EVALUATION_BACKTEST_EVENT_VERSION,
  evaluationBacktestFinishedDataSchema,
  evaluationBacktestPageJudgedDataSchema,
  evaluationBacktestStartedDataSchema,
  evaluationBacktestStopRequestedDataSchema,
} from "./evaluation-backtest.events.ts";

function backtestKey({
  tenantId,
  backtestId,
  phase,
}: {
  tenantId: PropertyKey;
  backtestId: string;
  phase: string;
}): string {
  return `${String(tenantId)}:evaluation_backtest:${backtestId}:${phase}`;
}

export const StartEvaluationBacktestCommand = defineCommand({
  commandType: "lw.evaluation.backtest.start",
  eventType: EVALUATION_BACKTEST_EVENT_TYPES.STARTED,
  eventVersion: EVALUATION_BACKTEST_EVENT_VERSION,
  aggregateType: EVALUATION_BACKTEST_AGGREGATE_TYPE,
  schema: evaluationBacktestStartedDataSchema,
  aggregateId: (data) => data.backtestId,
  idempotencyKey: (data) => backtestKey({ ...data, phase: "started" }),
  makeJobId: (data) => backtestKey({ ...data, phase: "started" }),
  spanAttributes: (data) => ({
    "payload.total": data.total,
    "payload.source": data.definition.source.kind,
  }),
});

/** Keyed by the page, so a page judged twice is one event and is counted once. */
export const RecordEvaluationBacktestPageCommand = defineCommand({
  commandType: "lw.evaluation.backtest.record_page",
  eventType: EVALUATION_BACKTEST_EVENT_TYPES.PAGE_JUDGED,
  eventVersion: EVALUATION_BACKTEST_EVENT_VERSION,
  aggregateType: EVALUATION_BACKTEST_AGGREGATE_TYPE,
  schema: evaluationBacktestPageJudgedDataSchema,
  aggregateId: (data) => data.backtestId,
  idempotencyKey: (data) => backtestKey({ ...data, phase: `page-${data.page}` }),
  makeJobId: (data) => backtestKey({ ...data, phase: `page-${data.page}` }),
  spanAttributes: (data) => ({ "payload.page": data.page, "payload.rows": data.rows.length }),
});

export const RequestEvaluationBacktestStopCommand = defineCommand({
  commandType: "lw.evaluation.backtest.request_stop",
  eventType: EVALUATION_BACKTEST_EVENT_TYPES.STOP_REQUESTED,
  eventVersion: EVALUATION_BACKTEST_EVENT_VERSION,
  aggregateType: EVALUATION_BACKTEST_AGGREGATE_TYPE,
  schema: evaluationBacktestStopRequestedDataSchema,
  aggregateId: (data) => data.backtestId,
  idempotencyKey: (data) => backtestKey({ ...data, phase: "stop" }),
  makeJobId: (data) => backtestKey({ ...data, phase: "stop" }),
});

/** Not keyed by the outcome: a run ends once, and the first ending stands. */
export const RecordEvaluationBacktestFinishedCommand = defineCommand({
  commandType: "lw.evaluation.backtest.record_finished",
  eventType: EVALUATION_BACKTEST_EVENT_TYPES.FINISHED,
  eventVersion: EVALUATION_BACKTEST_EVENT_VERSION,
  aggregateType: EVALUATION_BACKTEST_AGGREGATE_TYPE,
  schema: evaluationBacktestFinishedDataSchema,
  aggregateId: (data) => data.backtestId,
  idempotencyKey: (data) => backtestKey({ ...data, phase: "finished" }),
  makeJobId: (data) => backtestKey({ ...data, phase: "finished" }),
  spanAttributes: (data) => ({ "payload.outcome": data.outcome }),
});
